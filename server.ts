import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { attachLiveTranscribeWebSocket } from './server/liveTranscribe.ts';
import { memoryEngine } from './server/memoryEngine.ts';
import {
  filterRelevantWebImages,
  generateChatReply,
  planWebSearchQueries,
  runPreAnswerPipeline,
  runSemanticReinterpretation,
} from './server/gemini.ts';
import { executeTavilyWebResearch } from './server/tavily.ts';
import {
  MAX_WEB_IMAGES,
  MAX_WEB_SOURCES,
  extractUrlsFromText,
  getTavilySearchConfigForPlan,
  normalizeChatModelId,
  normalizeOperatingRules,
  normalizeSteeringPreset,
  sanitizeImageAttachments,
} from './shared/memoryLogic.ts';
import type {
  ChatMessage,
  MemoryItem,
  WebResearchTrace,
} from './shared/types.ts';

function resolveListenAddress(): { port: number; host: string } {
  const args = process.argv.slice(2);
  let port: number | null = null;
  let host: string | null = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--port' && args[i + 1]) {
      const parsed = Number.parseInt(args[i + 1], 10);
      if (Number.isInteger(parsed) && parsed > 0) port = parsed;
      i += 1;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number.parseInt(arg.slice('--port='.length), 10);
      if (Number.isInteger(parsed) && parsed > 0) port = parsed;
    } else if (arg === '--host' && args[i + 1]) {
      host = args[i + 1];
      i += 1;
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    }
  }

  if (port === null) {
    const isProd = process.env.NODE_ENV === 'production';
    const envPort = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : NaN;
    port = isProd && Number.isInteger(envPort) && envPort > 0 ? envPort : 3000;
  }

  return { port, host: host || '0.0.0.0' };
}

async function startServer() {
  const { port: PORT, host: HOST } = resolveListenAddress();

  memoryEngine.init().catch((err) => {
    console.error('Background memoryEngine.init error:', err);
  });

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/state', async (_req, res) => {
    try {
      await memoryEngine.init();
      res.json(memoryEngine.getState());
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load state';
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/events', async (req, res) => {
    await memoryEngine.init();
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    memoryEngine.subscribeSse(res);

    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepAlive);
    });
  });

function normalizeMemoriesInput(raw: unknown): MemoryItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m): m is MemoryItem => Boolean(m && typeof m === 'object' && typeof (m as MemoryItem).text === 'string'))
    .map((m) => ({
      id: Number(m.id),
      text: String(m.text),
      tags: Array.isArray(m.tags) ? m.tags.map(String) : [],
    }))
    .filter((m) => Number.isInteger(m.id) && m.id >= 1 && m.text.trim().length > 0);
}

function normalizeChatInput(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is ChatMessage => Boolean(c && typeof c === 'object'))
    .map((c) => {
      const attachments = sanitizeImageAttachments(c.attachments);
      return {
        id: String(c.id || `msg_${Date.now()}`),
        role: (c.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
        text: typeof c.text === 'string' ? c.text : '',
        timestamp: String(c.timestamp || new Date().toISOString()),
        ...(attachments.length > 0 ? { attachments } : {}),
      };
    })
    .filter((c) => c.text.trim().length > 0 || (c.attachments && c.attachments.length > 0));
}

  app.post('/api/chat', async (req, res) => {
    try {
      if (Array.isArray(req.body?.unprocessed_chat)) {
        const unprocessedChat = normalizeChatInput(req.body.unprocessed_chat);
        if (unprocessedChat.length === 0) {
          res.status(400).json({ error: 'Chat message list cannot be empty' });
          return;
        }
        const memories = normalizeMemoriesInput(req.body.memories);
        const selectedModel = normalizeChatModelId(req.body.selected_model);
        const steeringPreset = normalizeSteeringPreset(req.body.steering_preset);
        const operatingRules = normalizeOperatingRules(req.body.operating_rules);

        const {
          retrieved,
          fullProfileTriggered,
          memoryLatencyMs,
          decisionPlan: baseDecisionPlan,
        } = await runPreAnswerPipeline(memories, unprocessedChat, {
          steeringPreset,
          operatingRules,
        });

        // Stage C: Automatic Tavily Web Research, Direct URL Reading (/extract), & Image Scraping
        const tavilyConfig = getTavilySearchConfigForPlan(baseDecisionPlan);
        const latestUserText =
          [...unprocessedChat].reverse().find((m) => m.role === 'user')?.text ?? '';
        const directUrls = extractUrlsFromText(latestUserText);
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
                unprocessedChat,
                tavilyConfig.queryCount,
                tavilyConfig.includeImages,
              )
            : { queries: [], imageQuery: undefined };
          webResearch = await executeTavilyWebResearch(
            effectiveConfig,
            planned.queries,
            planned.imageQuery,
            {
              userRequestText: latestUserText,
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
          unprocessedChat,
          retrieved,
          baseDecisionPlan.thinking_level.value,
          selectedModel,
          baseDecisionPlan,
          operatingRules,
          webResearch,
        );
        const effectivePlan = finalDecisionPlan ?? baseDecisionPlan;

        const assistantMessage: ChatMessage = {
          id: `msg_${Date.now()}_a`,
          role: 'assistant',
          text: replyText,
          timestamp: new Date().toISOString(),
          metadata: {
            retrieved_memories: retrieved,
            decision_latency_ms: Math.max(0, Math.round(memoryLatencyMs)),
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
        res.json({ assistantMessage });
        return;
      }

      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      const attachments = sanitizeImageAttachments(req.body?.attachments);
      if (!text.trim() && attachments.length === 0) {
        res.status(400).json({ error: 'Message text or image attachment is required' });
        return;
      }
      const result = await memoryEngine.sendMessage(text, attachments);
      res.json(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to generate reply';
      const status = msg.includes('GEMINI_API_KEY') ? 500 : 502;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/compress', async (req, res) => {
    try {
      if (Array.isArray(req.body?.snapshot_chat)) {
        const snapshotChat = normalizeChatInput(req.body.snapshot_chat);
        if (snapshotChat.length === 0) {
          res.json({ operations: [] });
          return;
        }
        const memories = normalizeMemoriesInput(req.body.memories);
        const operations = await runSemanticReinterpretation(memories, snapshotChat);
        res.json({ operations });
        return;
      }

      const state = await memoryEngine.triggerCompression('manual');
      res.json(state);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to run compression';
      const status = msg.includes('GEMINI_API_KEY') ? 500 : 502;
      res.status(status).json({ error: msg });
    }
  });

  app.patch('/api/settings', async (req, res) => {
    try {
      const state = await memoryEngine.updateSettings(req.body ?? {});
      res.json(state);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update settings';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/activity', async (req, res) => {
    try {
      const rawSource = req.body?.source;
      const source =
        rawSource === 'typing' || rawSource === 'stt' ? rawSource : 'presence';
      const result = await memoryEngine.recordActivity(source);
      res.json({ ok: true, ...result });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to record activity';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/memories', async (req, res) => {
    try {
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      const tags = Array.isArray(req.body?.tags) ? req.body.tags : [];
      const state = await memoryEngine.addMemory(text, tags);
      res.json(state);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to add memory';
      res.status(400).json({ error: msg });
    }
  });

  app.patch('/api/memories/:id', async (req, res) => {
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (!Number.isInteger(id) || id < 1) {
        res.status(400).json({ error: 'Invalid memory ID' });
        return;
      }
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      const tags = Array.isArray(req.body?.tags) ? req.body.tags : [];
      const state = await memoryEngine.updateMemory(id, text, tags);
      res.json(state);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update memory';
      const status = msg.includes('not found') ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.delete('/api/memories/:id', async (req, res) => {
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (!Number.isInteger(id) || id < 1) {
        res.status(400).json({ error: 'Invalid memory ID' });
        return;
      }
      const state = await memoryEngine.deleteMemory(id);
      res.json(state);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete memory';
      const status = msg.includes('not found') ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  });

  const httpServer = http.createServer(app);
  attachLiveTranscribeWebSocket(httpServer);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vitePromise = createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
      },
      appType: 'spa',
    });
    vitePromise.catch((err) => {
      console.error('Vite middleware initialization failed:', err);
    });
    app.use((req, res, next) => {
      vitePromise
        .then((vite) => {
          vite.middlewares(req, res, next);
        })
        .catch(next);
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, HOST, () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
