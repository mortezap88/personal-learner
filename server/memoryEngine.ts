import type { Response } from 'express';
import {
  IDLE_COMPRESSION_MS,
  MAX_WEB_IMAGES,
  MAX_WEB_SOURCES,
  applyReinterpretationCommit,
  extractUrlsFromText,
  getNextRetryDelayMs,
  getTavilySearchConfigForPlan,
  normalizeChatModelId,
  normalizeFontScale,
  normalizeOperatingRules,
  normalizeSteeringPreset,
  normalizeTags,
  sanitizeImageAttachments,
  shouldAutoCompressOnIdle,
} from '../shared/memoryLogic.ts';
import type {
  AppSettings,
  AppStatePayload,
  ChatImageAttachment,
  ChatMessage,
  CompressionStatus,
  MemoryItem,
  MemoryStore,
  WebResearchTrace,
} from '../shared/types.ts';
import {
  filterRelevantWebImages,
  generateChatReply,
  planWebSearchQueries,
  runPreAnswerPipeline,
  runSemanticReinterpretation,
} from './gemini.ts';
import { executeTavilyWebResearch } from './tavily.ts';
import { loadStore, saveStore } from './store.ts';

class MemoryEngine {
  private store!: MemoryStore;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private sseClients = new Set<Response>();

  private compression: CompressionStatus = {
    is_compressing: false,
    retrying: false,
    retry_attempt: 0,
    last_error: null,
    next_retry_at: null,
  };

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        this.store = await loadStore();
        this.initialized = true;

        if (shouldAutoCompressOnIdle(this.store, Date.now())) {
          void this.triggerCompression('startup-idle');
        } else {
          this.scheduleIdleTimer();
        }
      } catch (err) {
        this.initPromise = null;
        throw err;
      }
    })();

    return this.initPromise;
  }

  getState(): AppStatePayload {
    return {
      store: this.store,
      compression: { ...this.compression },
    };
  }

  subscribeSse(res: Response): void {
    this.sseClients.add(res);
    res.write(`data: ${JSON.stringify(this.getState())}\n\n`);
    res.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  private broadcast(): void {
    const payload = `data: ${JSON.stringify(this.getState())}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private cancelRetryLoop(): void {
    this.clearRetryTimer();
    this.compression.retrying = false;
    this.compression.retry_attempt = 0;
    this.compression.last_error = null;
    this.compression.next_retry_at = null;
  }

  private scheduleIdleTimer(): void {
    this.clearIdleTimer();
    if (this.store.unprocessed_chat.length === 0) {
      return;
    }
    const lastMs = Date.parse(this.store.last_activity_at);
    const elapsed = Number.isNaN(lastMs) ? 0 : Math.max(0, Date.now() - lastMs);
    const remaining = Math.max(0, IDLE_COMPRESSION_MS - elapsed);

    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.store.unprocessed_chat.length > 0 && !this.compression.is_compressing) {
        void this.triggerCompression('idle-timeout');
      }
    }, remaining);
  }

  private scheduleRetry(): void {
    this.clearRetryTimer();
    const delayMs = getNextRetryDelayMs(this.compression.retry_attempt);
    this.compression.retrying = true;
    this.compression.next_retry_at = new Date(Date.now() + delayMs).toISOString();
    this.compression.retry_attempt += 1;

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.store.unprocessed_chat.length > 0 && !this.compression.is_compressing) {
        void this.triggerCompression('auto-retry');
      }
    }, delayMs);
  }

  async sendMessage(
    rawText: string,
    rawAttachments?: ChatImageAttachment[],
  ): Promise<{
    userMessage: ChatMessage;
    assistantMessage: ChatMessage;
    state: AppStatePayload;
  }> {
    await this.init();
    const text = rawText.trim();
    const attachments = sanitizeImageAttachments(rawAttachments);
    if (!text && attachments.length === 0) {
      throw new Error('Message text or image attachment is required');
    }

    // Cancel any pending failure-retry timer when the user sends a new message
    this.cancelRetryLoop();
    this.clearIdleTimer();

    const nowIso = new Date().toISOString();
    const userMessage: ChatMessage = {
      id: `msg_${Date.now()}_u`,
      role: 'user',
      text,
      timestamp: nowIso,
      ...(attachments.length > 0 ? { attachments } : {}),
    };

    this.store.unprocessed_chat.push(userMessage);
    this.store.last_activity_at = nowIso;
    await saveStore(this.store);
    this.broadcast();
    this.scheduleIdleTimer();

    // Pipeline 1: Automatic Two-Stage Decision 2 Pre-Answer Plan + Memory Scoring + Reply (+ optional Refinement)
    const { selected_model, steering_preset, operating_rules } = this.store.settings;
    const activeModel = normalizeChatModelId(selected_model);
    const activePreset = normalizeSteeringPreset(steering_preset);
    const activeRules = normalizeOperatingRules(operating_rules);

    const {
      retrieved,
      fullProfileTriggered,
      memoryLatencyMs,
      decisionPlan: baseDecisionPlan,
    } = await runPreAnswerPipeline(this.store.memories, this.store.unprocessed_chat, {
      steeringPreset: activePreset,
      operatingRules: activeRules,
    });

    // Stage C: Automatic Tavily Web Research, Direct URL Reading (/extract), & Image Scraping
    const tavilyConfig = getTavilySearchConfigForPlan(baseDecisionPlan);
    const directUrls = extractUrlsFromText(text);
    let webResearch: WebResearchTrace | undefined;
    if (tavilyConfig || directUrls.length > 0) {
      const effectiveConfig = tavilyConfig ?? {
        depth: 'thorough_advanced' as const,
        searchDepth: 'advanced' as const,
        queryCount: 1 as const,
        maxResultsPerQuery: 5,
        includeRawContent: true,
        includeImages: Boolean(baseDecisionPlan.needs_web_images),
        maxSources: MAX_WEB_SOURCES,
        maxImages: MAX_WEB_IMAGES,
      };
      const planned = tavilyConfig
        ? await planWebSearchQueries(
            this.store.unprocessed_chat,
            tavilyConfig.queryCount,
            tavilyConfig.includeImages,
          )
        : { queries: [], imageQuery: undefined };
      webResearch = await executeTavilyWebResearch(
        effectiveConfig,
        planned.queries,
        planned.imageQuery,
        {
          userRequestText: text,
          filterImages: filterRelevantWebImages,
          directUrls,
        },
      );
    }

    const {
      text: replyText,
      modelUsed,
      thinkingSummary,
      decisionPlan: finalDecisionPlan,
    } = await generateChatReply(
      this.store.unprocessed_chat,
      retrieved,
      baseDecisionPlan.thinking_level.value,
      activeModel,
      baseDecisionPlan,
      activeRules,
      webResearch,
    );
    const effectivePlan = finalDecisionPlan ?? baseDecisionPlan;

    const replyIso = new Date().toISOString();
    const assistantMessage: ChatMessage = {
      id: `msg_${Date.now()}_a`,
      role: 'assistant',
      text: replyText,
      timestamp: replyIso,
      metadata: {
        retrieved_memories: retrieved,
        decision_latency_ms: memoryLatencyMs,
        mode: effectivePlan.retrieval_mode.value,
        retrieval_capacity: effectivePlan.retrieval_capacity.value,
        model_used: modelUsed,
        full_profile_triggered: fullProfileTriggered,
        thinking_level: effectivePlan.thinking_level.value,
        thinking_summary: thinkingSummary,
        thinking_decision_latency_ms: effectivePlan.decision_latency_ms,
        decision_plan: effectivePlan,
        ...(webResearch ? { web_research: webResearch } : {}),
      },
    };

    this.store.unprocessed_chat.push(assistantMessage);
    this.store.last_activity_at = replyIso;
    await saveStore(this.store);
    this.scheduleIdleTimer();
    this.broadcast();

    return {
      userMessage,
      assistantMessage,
      state: this.getState(),
    };
  }

  async triggerCompression(source: 'manual' | 'idle-timeout' | 'startup-idle' | 'auto-retry'): Promise<AppStatePayload> {
    await this.init();
    if (this.compression.is_compressing) {
      return this.getState();
    }
    if (this.store.unprocessed_chat.length === 0) {
      return this.getState();
    }

    if (source === 'manual') {
      this.clearRetryTimer();
    }
    this.clearIdleTimer();

    this.compression.is_compressing = true;
    this.compression.last_error = null;
    this.compression.next_retry_at = null;
    this.broadcast();

    const snapshotCount = this.store.unprocessed_chat.length;
    const snapshotChat = this.store.unprocessed_chat.slice(0, snapshotCount);
    const memoriesSnapshot = this.store.memories.map((m) => ({ ...m, tags: [...m.tags] }));

    try {
      const ops = await runSemanticReinterpretation(memoriesSnapshot, snapshotChat);

      // Atomic commit sequence: validate -> apply -> persist FIRST -> then trim unprocessed_chat
      const { nextStore } = applyReinterpretationCommit(
        this.store,
        ops,
        snapshotCount,
        new Date().toISOString(),
      );

      // Persist memories & sessions first before confirming cleared chat
      await saveStore(nextStore);
      this.store = nextStore;

      this.compression.is_compressing = false;
      this.cancelRetryLoop();
      this.scheduleIdleTimer();
      this.broadcast();
      return this.getState();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Semantic reinterpretation failed';
      console.info(`[memory] Reinterpretation (${source}) deferred for retry: ${msg.split('\n')[0]}`);
      this.compression.is_compressing = false;
      this.compression.last_error = msg;
      // Never modify memories or unprocessed_chat on failure; schedule continuous backoff retry
      this.scheduleRetry();
      this.broadcast();
      return this.getState();
    }
  }

  async recordActivity(
    _source: 'typing' | 'stt' | 'presence' = 'presence',
  ): Promise<{ last_activity_at: string }> {
    await this.init();
    const nowIso = new Date().toISOString();
    this.store.last_activity_at = nowIso;
    this.scheduleIdleTimer();
    await saveStore(this.store);
    return { last_activity_at: nowIso };
  }

  async updateSettings(patch: Partial<AppSettings>): Promise<AppStatePayload> {
    await this.init();
    if (patch.mode === 'strict' || patch.mode === 'creative') {
      this.store.settings.mode = patch.mode;
    }
    if (
      patch.retrieval_capacity === 100 ||
      patch.retrieval_capacity === 300 ||
      patch.retrieval_capacity === 500
    ) {
      this.store.settings.retrieval_capacity = patch.retrieval_capacity;
    }
    if (patch.selected_model !== undefined) {
      this.store.settings.selected_model = normalizeChatModelId(patch.selected_model);
    }
    if (patch.steering_preset !== undefined) {
      this.store.settings.steering_preset = normalizeSteeringPreset(patch.steering_preset);
    }
    if (patch.operating_rules !== undefined) {
      this.store.settings.operating_rules = normalizeOperatingRules(patch.operating_rules);
    }
    if (patch.font_scale !== undefined) {
      this.store.settings.font_scale = normalizeFontScale(patch.font_scale);
    }
    if (typeof patch.hide_user_messages === 'boolean') {
      this.store.settings.hide_user_messages = patch.hide_user_messages;
    }
    if (typeof patch.hide_thoughts === 'boolean') {
      this.store.settings.hide_thoughts = patch.hide_thoughts;
    }
    await saveStore(this.store);
    this.broadcast();
    return this.getState();
  }

  async updateMemory(id: number, text: string, tags: string[]): Promise<AppStatePayload> {
    await this.init();
    const cleanedText = text.trim();
    if (!cleanedText) {
      throw new Error('Memory text cannot be empty');
    }
    const idx = this.store.memories.findIndex((m) => m.id === id);
    if (idx === -1) {
      throw new Error(`Memory #${id} not found`);
    }
    const updated: MemoryItem = {
      id,
      text: cleanedText,
      tags: normalizeTags(tags),
    };
    this.store.memories[idx] = updated;
    await saveStore(this.store);
    this.broadcast();
    return this.getState();
  }

  async addMemory(text: string, tags: string[]): Promise<AppStatePayload> {
    await this.init();
    const cleanedText = text.trim();
    if (!cleanedText) {
      throw new Error('Memory text cannot be empty');
    }
    const newId = Math.max(1, this.store.next_memory_id);
    this.store.next_memory_id = newId + 1;
    this.store.memories.push({
      id: newId,
      text: cleanedText,
      tags: normalizeTags(tags),
    });
    await saveStore(this.store);
    this.broadcast();
    return this.getState();
  }

  async deleteMemory(id: number): Promise<AppStatePayload> {
    await this.init();
    const idx = this.store.memories.findIndex((m) => m.id === id);
    if (idx === -1) {
      throw new Error(`Memory #${id} not found`);
    }
    this.store.memories.splice(idx, 1);
    await saveStore(this.store);
    this.broadcast();
    return this.getState();
  }
}

export const memoryEngine = new MemoryEngine();
