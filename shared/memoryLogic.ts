import type {
  AdvisoryRigor,
  AssistantModelLabel,
  ChatImageAttachment,
  ChatImageMimeType,
  ChatMessage,
  ChatModelId,
  DecisionChoiceTrace,
  DeliverableFormat,
  DomainFocus,
  MemoryItem,
  MemoryStore,
  PreAnswerDecisionPlan,
  ReinterpretationOperation,
  ReinterpretationSession,
  ResponseStance,
  ResponseStyle,
  RetrievalCapacity,
  RetrievalMode,
  RetrievedMemoryMatch,
  SteeringPreset,
  ThinkingLevel,
  WebImageItem,
  WebResearchDepth,
  WebResearchStatus,
  WebResearchTrace,
  WebSourceItem,
} from './types.ts';

export const IDLE_COMPRESSION_MS = 3_600_000; // 1 hour
export const ACTIVITY_HEARTBEAT_INTERVAL_MS = 15_000; // 15 seconds
export const STT_VOICE_RMS_THRESHOLD = 0.0025; // Sensitive gate so soft speech counts as active
export const STT_MAX_RECONNECT_ATTEMPTS = 5;
export const STT_ALLOWED_LANGUAGE_CODES = ['fa-IR', 'en-US'] as const;
export const RETRY_BACKOFF_MS = [5_000, 15_000, 30_000, 60_000, 120_000] as const;
export const STRICT_THRESHOLD = 0.70;
export const CREATIVE_THRESHOLD = 0.45;
export const FULL_PROFILE_THRESHOLD = 0.70;
export const REFINEMENT_PASS_THRESHOLD = 0.62;
export const WEB_IMAGES_THRESHOLD = 0.55;
export const WEB_IMAGE_RELEVANCE_THRESHOLD = 0.60;
export const MAX_WEB_IMAGES = 6;
export const MAX_WEB_IMAGE_CANDIDATES = 24;
export const MAX_WEB_SOURCES = 12;
export const MAX_WEB_QUERIES = 5;
export const MAX_EXTRACT_URLS = 3;
export const MAX_WEB_RAW_EXCERPT_LEN = 1800;
export const MAX_DIRECT_EXTRACT_LEN = 12_000;
export const MAX_OPERATING_RULES_LEN = 1200;
export const DECISION_BATCH_LIMIT = 1_000;
export const MIN_FONT_SCALE = 80;
export const MAX_FONT_SCALE = 150;
export const DEFAULT_FONT_SCALE = 100;
export const FONT_SCALE_STEP = 10;
export const MAX_IMAGE_ATTACHMENTS = 4;
export const MAX_SINGLE_IMAGE_BASE64_LEN = 550_000;
export const MAX_TOTAL_ATTACHMENTS_BASE64_LEN = 650_000;
export const ALLOWED_IMAGE_MIME_TYPES: readonly ChatImageMimeType[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

const DISALLOWED_SCRIPT_REGEX =
  /[\u0370-\u03FF\u0400-\u052F\u0530-\u058F\u0590-\u05FF\u0900-\u0E7F\u10A0-\u137F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\u00A1\u00BF]/;
const DISALLOWED_SCRIPT_GLOBAL_REGEX = new RegExp(DISALLOWED_SCRIPT_REGEX.source, 'g');

/**
 * Strips any foreign-script hallucinated tokens (e.g., Cyrillic/Russian, CJK, Devanagari, etc.)
 * while keeping Persian and English words, numbers, and punctuation intact.
 */
export function sanitizeSttTranscriptText(raw: string): string {
  if (!raw) return '';
  const keptLines = raw.split(/\r?\n/).map((line) => {
    const tokens = line
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .filter((token) => !DISALLOWED_SCRIPT_REGEX.test(token))
      .map((token) => token.replace(DISALLOWED_SCRIPT_GLOBAL_REGEX, ''))
      .filter(Boolean);
    return tokens.join(' ');
  });
  return keptLines.filter(Boolean).join('\n').trim();
}

export function detectReplyLanguage(unprocessedChat: ChatMessage[]): 'Persian' | 'English' {
  const userTurns = unprocessedChat.filter((m) => m.role === 'user');
  for (let i = userTurns.length - 1; i >= 0; i -= 1) {
    const text = userTurns[i].text.trim();
    if (!text) continue;

    // Respect explicit requests to switch language on the latest turn
    if (i === userTurns.length - 1) {
      if (/\b(in persian|in farsi|speak persian|speak farsi|به فارسی|فارسی بگو|فارسی بنویس)\b/i.test(text)) {
        return 'Persian';
      }
      if (/\b(in english|speak english|انگلیسی بگو|انگلیسی بنویس|به انگلیسی)\b/i.test(text)) {
        return 'English';
      }
    }

    const persianChars = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
    const latinChars = (text.match(/[A-Za-z]/g) ?? []).length;
    if (persianChars > 0) {
      return 'Persian';
    }
    if (latinChars > 0) {
      return 'English';
    }
  }
  return 'English';
}

export function getSttReconnectDelayMs(attemptIndex: number): number | null {
  if (attemptIndex < 0 || attemptIndex >= STT_MAX_RECONNECT_ATTEMPTS) {
    return null;
  }
  return Math.min(3_000, 400 * Math.pow(2, attemptIndex));
}

export function createInitialStore(nowIso: string = new Date().toISOString()): MemoryStore {
  return {
    next_memory_id: 1,
    memories: [],
    next_session_id: 1,
    sessions: [],
    unprocessed_chat: [],
    last_activity_at: nowIso,
    settings: {
      retrieval_capacity: 100,
      mode: 'strict',
      selected_model: 'gemini-3.5-flash-lite',
      steering_preset: 'auto',
      operating_rules: '',
      font_scale: DEFAULT_FONT_SCALE,
      hide_user_messages: false,
      hide_thoughts: false,
    },
  };
}

export function normalizeChatModelId(raw: unknown): ChatModelId {
  if (raw === 'gemini-helium' || raw === 'helium') {
    return 'gemini-helium';
  }
  return 'gemini-3.5-flash-lite';
}

export function getModelDisplayLabel(modelId: ChatModelId): AssistantModelLabel {
  return modelId === 'gemini-helium' ? 'Gemini Helium' : 'Gemini 3.5 Flash-Lite';
}

export function normalizeSteeringPreset(raw: unknown): SteeringPreset {
  if (
    raw === 'workshop_study' ||
    raw === 'strict_critic' ||
    raw === 'concise_executive' ||
    raw === 'supportive'
  ) {
    return raw;
  }
  return 'auto';
}

export function normalizeOperatingRules(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, MAX_OPERATING_RULES_LEN);
}

export function normalizeFontScale(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_FONT_SCALE;
  const clamped = Math.max(MIN_FONT_SCALE, Math.min(MAX_FONT_SCALE, Math.round(num)));
  return clamped;
}

export function sanitizeImageAttachments(raw: unknown): ChatImageAttachment[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set<string>(ALLOWED_IMAGE_MIME_TYPES);
  const result: ChatImageAttachment[] = [];
  let totalBytes = 0;

  for (let i = 0; i < raw.length && result.length < MAX_IMAGE_ATTACHMENTS; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<ChatImageAttachment>;
    const mime = typeof obj.mime_type === 'string' ? obj.mime_type.trim().toLowerCase() : '';
    if (!allowed.has(mime)) continue;
    if (typeof obj.data !== 'string') continue;

    // Strip optional data URL prefix if passed accidentally
    const rawData = obj.data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').replace(/\s+/g, '');
    if (!rawData || !/^[A-Za-z0-9+/=]+$/.test(rawData)) continue;
    if (rawData.length > MAX_SINGLE_IMAGE_BASE64_LEN) continue;
    if (totalBytes + rawData.length > MAX_TOTAL_ATTACHMENTS_BASE64_LEN) continue;

    const id =
      typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(obj.id)
        ? obj.id
        : `img_${Date.now()}_${i}`;
    const name =
      typeof obj.name === 'string' && obj.name.trim().length > 0
        ? obj.name.trim().slice(0, 120)
        : undefined;

    totalBytes += rawData.length;
    result.push({
      id,
      mime_type: mime as ChatImageMimeType,
      data: rawData,
      ...(name ? { name } : {}),
    });
  }
  return result;
}

export function formatMessageTextForModel(msg: Pick<ChatMessage, 'text' | 'attachments'>): string {
  const cleanText = msg.text.trim();
  const count = msg.attachments?.length ?? 0;
  if (count === 0) return cleanText;
  const note = count === 1 ? '[1 image attached]' : `[${count} images attached]`;
  return cleanText ? `${cleanText}\n${note}` : note;
}

function isBlockedPrivateHostname(hostnameRaw: string): boolean {
  const hostname = hostnameRaw.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) return true;
  if (
    hostname === 'localhost' ||
    hostname === 'localhost.localdomain' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === '::1' ||
    hostname === '0.0.0.0' ||
    hostname.startsWith('fc') ||
    hostname.startsWith('fd') ||
    hostname.startsWith('fe80:')
  ) {
    return true;
  }
  const ipv4Match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export function isSafeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    if (isBlockedPrivateHostname(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

const INVISIBLE_BIDI_REGEX = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const RAW_URL_EXTRACT_REGEX =
  /https?:\/\/[^\s<>"'`()[\]{}\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u200B-\u200F\u202A-\u202E\u2066-\u2069]+/gi;
const TRAILING_URL_PUNCT_REGEX = /[.,;:!?،؟)\]}]+$/;

/**
 * Extracts deduplicated, SSRF-safe external http(s) URLs from user message text,
 * ignoring adjacent Persian/Arabic text and invisible BiDi/zero-width characters.
 */
export function extractUrlsFromText(
  text: string,
  maxUrls: number = MAX_EXTRACT_URLS,
): string[] {
  if (!text || maxUrls <= 0) return [];
  const cleanedText = text.replace(INVISIBLE_BIDI_REGEX, ' ');
  const matches = cleanedText.match(RAW_URL_EXTRACT_REGEX);
  if (!matches) return [];

  const seen = new Set<string>();
  const safeUrls: string[] = [];
  for (const rawMatch of matches) {
    if (safeUrls.length >= maxUrls) break;
    const trimmed = rawMatch.replace(TRAILING_URL_PUNCT_REGEX, '');
    const safeUrl = isSafeExternalUrl(trimmed);
    if (!safeUrl) continue;
    const key = safeUrl.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    safeUrls.push(safeUrl);
  }
  return safeUrls;
}

export function extractDomainLabel(urlStr: string): string {
  try {
    const hostname = new URL(urlStr).hostname.replace(/^www\./i, '');
    return hostname.slice(0, 80);
  } catch {
    return '';
  }
}

export function sanitizeWebSources(raw: unknown): WebSourceItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: WebSourceItem[] = [];
  for (const item of raw) {
    if (result.length >= MAX_WEB_SOURCES) break;
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<WebSourceItem>;
    const safeUrl = isSafeExternalUrl(obj.url);
    if (!safeUrl) continue;
    const key = safeUrl.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const title =
      typeof obj.title === 'string' && obj.title.trim().length > 0
        ? obj.title.trim().slice(0, 220)
        : extractDomainLabel(safeUrl) || 'Web source';
    const domain =
      typeof obj.domain === 'string' && obj.domain.trim().length > 0
        ? obj.domain.trim().slice(0, 80)
        : extractDomainLabel(safeUrl);
    const snippet =
      typeof obj.snippet === 'string' ? obj.snippet.trim().slice(0, 600) : '';
    const rawExcerpt =
      typeof obj.raw_excerpt === 'string' && obj.raw_excerpt.trim().length > 0
        ? obj.raw_excerpt.trim().slice(0, MAX_WEB_RAW_EXCERPT_LEN)
        : undefined;
    const score =
      typeof obj.score === 'number' && Number.isFinite(obj.score)
        ? Math.max(0, Math.min(1, obj.score))
        : 0;

    result.push({
      title,
      url: safeUrl,
      domain,
      snippet,
      ...(rawExcerpt ? { raw_excerpt: rawExcerpt } : {}),
      score,
    });
  }
  return result;
}

export function sanitizeWebImages(raw: unknown): WebImageItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: WebImageItem[] = [];
  for (const item of raw) {
    if (result.length >= MAX_WEB_IMAGES) break;
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<WebImageItem>;
    const safeUrl = isSafeExternalUrl(obj.url);
    if (!safeUrl) continue;
    const key = safeUrl.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const description =
      typeof obj.description === 'string' && obj.description.trim().length > 0
        ? obj.description.trim().slice(0, 260)
        : undefined;
    const safeSource = isSafeExternalUrl(obj.source_url);

    result.push({
      url: safeUrl,
      ...(description ? { description } : {}),
      ...(safeSource ? { source_url: safeSource } : {}),
    });
  }
  return result;
}

const JUNK_IMAGE_EXT_REGEX = /\.(svg|ico|cur|bmp)(?:[?#]|$)/i;
const JUNK_IMAGE_URL_ALWAYS_REGEX =
  /(?:\/favicon|apple-touch-icon|\/sprite|gravatar\.com|\/pixel\b|\/spacer|\/loader|\/spinner|\/placeholder|default-share|twitter-card|\/ads\/|doubleclick|\b1x1\b|\b16x16\b|\b24x24\b|\b32x32\b|\b48x48\b|\b64x64\b|[?&](?:w|width|h|height)=(?:[1-9]|[1-5]\d|6[0-4])(?:&|$))/i;
const JUNK_IMAGE_URL_IDENTITY_REGEX =
  /(?:\/logo(?:s)?[._/-]|[_-]logo[._/-]|\/brand\/|\/avatar(?:s)?\/|\/headshot(?:s)?\/|\/og-image|og_image|\/social-share)/i;
const JUNK_IMAGE_DESC_REGEX =
  /\b(logo|favicon|brand mark|app icon|site icon|avatar|headshot|watermark|loading spinner|placeholder)\b/i;
const EXPLICIT_IDENTITY_QUERY_REGEX =
  /\b(logo|logos|icon|icons|favicon|avatar|emblem|brand|badge|vector|svg|founder|ceo|author|portrait|headshot|who is|person|people|face)\b/i;

/**
 * Drops obvious non-subject web images (site logos, favicons, SVGs, author avatars,
 * tracking pixels, tiny thumbnails) unless the query itself explicitly asks for them.
 */
export function isLikelyJunkWebImage(
  url: string,
  description: string | undefined,
  targetQuery: string,
): boolean {
  if (!url) return true;
  if (JUNK_IMAGE_URL_ALWAYS_REGEX.test(url)) return true;

  const wantsIdentityAsset = EXPLICIT_IDENTITY_QUERY_REGEX.test(targetQuery || '');
  if (!wantsIdentityAsset) {
    if (JUNK_IMAGE_EXT_REGEX.test(url)) return true;
    if (JUNK_IMAGE_URL_IDENTITY_REGEX.test(url)) return true;
    if (description && JUNK_IMAGE_DESC_REGEX.test(description)) return true;
  }
  return false;
}

export interface ScoredWebImageCandidate {
  item: WebImageItem;
  relevanceScore: number;
  fromImageQuery?: boolean;
}

export function selectRelevantWebImages(
  candidates: ScoredWebImageCandidate[],
  threshold: number = WEB_IMAGE_RELEVANCE_THRESHOLD,
  maxImages: number = MAX_WEB_IMAGES,
): WebImageItem[] {
  const passed = candidates
    .filter((c) => Number.isFinite(c.relevanceScore) && c.relevanceScore >= threshold)
    .sort((a, b) => {
      const diff = b.relevanceScore - a.relevanceScore;
      if (Math.abs(diff) > 0.03) return diff;
      const aBonus = (a.fromImageQuery ? 2 : 0) + (a.item.description ? 1 : 0);
      const bBonus = (b.fromImageQuery ? 2 : 0) + (b.item.description ? 1 : 0);
      return bBonus - aBonus;
    });

  return sanitizeWebImages(passed.map((c) => c.item)).slice(0, maxImages);
}

function resolveWebResearchStatus(raw: unknown): WebResearchStatus {
  if (raw === 'completed' || raw === 'not_configured' || raw === 'error') {
    return raw;
  }
  return 'skipped';
}

export function resolveWebResearchDepth(raw: unknown): WebResearchDepth {
  if (
    raw === 'quick_check' ||
    raw === 'thorough_advanced' ||
    raw === 'deep_investigation'
  ) {
    return raw;
  }
  return 'none';
}

export function sanitizeWebResearchTrace(raw: unknown): WebResearchTrace | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Partial<WebResearchTrace>;
  const queries = Array.isArray(obj.queries)
    ? obj.queries
        .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
        .map((q) => q.trim().slice(0, 260))
        .slice(0, MAX_WEB_QUERIES)
    : [];
  const imageQuery =
    typeof obj.image_query === 'string' && obj.image_query.trim().length > 0
      ? obj.image_query.trim().slice(0, 260)
      : undefined;
  const error =
    typeof obj.error === 'string' && obj.error.trim().length > 0
      ? obj.error.trim().slice(0, 480)
      : undefined;

  return {
    status: resolveWebResearchStatus(obj.status),
    depth: resolveWebResearchDepth(obj.depth),
    needs_images: Boolean(obj.needs_images),
    queries,
    ...(imageQuery ? { image_query: imageQuery } : {}),
    sources: sanitizeWebSources(obj.sources),
    images: sanitizeWebImages(obj.images),
    latency_ms:
      typeof obj.latency_ms === 'number' && Number.isFinite(obj.latency_ms)
        ? Math.max(0, Math.round(obj.latency_ms))
        : 0,
    ...(error ? { error } : {}),
  };
}

export function getThresholdForMode(mode: RetrievalMode): number {
  return mode === 'strict' ? STRICT_THRESHOLD : CREATIVE_THRESHOLD;
}

export function getNextRetryDelayMs(attemptIndex: number): number {
  const clampedIndex = Math.max(0, Math.min(attemptIndex, RETRY_BACKOFF_MS.length - 1));
  return RETRY_BACKOFF_MS[clampedIndex];
}

export function shouldAutoCompressOnIdle(store: MemoryStore, nowMs: number = Date.now()): boolean {
  if (store.unprocessed_chat.length === 0) {
    return false;
  }
  const lastMs = Date.parse(store.last_activity_at);
  if (Number.isNaN(lastMs)) {
    return false;
  }
  return nowMs - lastMs >= IDLE_COMPRESSION_MS;
}

export function shouldSendActivityHeartbeat(
  lastSentMs: number,
  nowMs: number = Date.now(),
  minIntervalMs: number = ACTIVITY_HEARTBEAT_INTERVAL_MS,
): boolean {
  if (!Number.isFinite(lastSentMs) || lastSentMs <= 0) {
    return true;
  }
  return nowMs - lastSentMs >= minIntervalMs;
}

/**
 * Builds the shared `input` string for `gemini-decision-2` using up to the last
 * 6 turns of `unprocessed_chat` and clearly marking the final user message.
 */
export function buildDecisionInput(unprocessedChat: ChatMessage[]): string {
  const recent = unprocessedChat.slice(-6);
  if (recent.length === 0) {
    return '';
  }
  const priorTurns = recent.slice(0, -1);
  const currentTurn = recent[recent.length - 1];

  const lines: string[] = [];
  if (priorTurns.length > 0) {
    lines.push('RECENT CONVERSATION CONTEXT:');
    for (const turn of priorTurns) {
      const speaker = turn.role === 'user' ? 'User' : 'Assistant';
      lines.push(`${speaker}: ${formatMessageTextForModel(turn)}`);
    }
    lines.push('');
  }
  lines.push(`CURRENT USER MESSAGE:\n${formatMessageTextForModel(currentTurn)}`);
  return lines.join('\n');
}

/**
 * Builds the full active-context `input` string for `gemini-decision-2`
 * to classify required reasoning depth (`minimal` | `low` | `medium` | `high`)
 * using the ENTIRE unprocessed chat history plus the final user message.
 */
export function buildThinkingDecisionInput(unprocessedChat: ChatMessage[]): string {
  if (unprocessedChat.length === 0) {
    return '';
  }
  const priorTurns = unprocessedChat.slice(0, -1);
  const currentTurn = unprocessedChat[unprocessedChat.length - 1];

  const lines: string[] = [];
  if (priorTurns.length > 0) {
    lines.push('ACTIVE CHAT HISTORY:');
    for (const turn of priorTurns) {
      const speaker = turn.role === 'user' ? 'User' : 'Assistant';
      lines.push(`${speaker}: ${formatMessageTextForModel(turn)}`);
    }
    lines.push('');
  }
  lines.push(`CURRENT USER MESSAGE:\n${formatMessageTextForModel(currentTurn)}`);
  return lines.join('\n');
}

export interface MemoryRoutingSummary {
  totalMemories: number;
  strictCount: number;
  creativeCount: number;
  fullProfileScore: number;
  topCandidates: RetrievedMemoryMatch[];
}

function extractNoulProbability(answer: RawDecisionNoulAnswer | undefined): number {
  const raw = answer?.noul;
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
}

export function buildMemoryRoutingSummary(
  memories: MemoryItem[],
  rawAnswers: Record<string, RawDecisionNoulAnswer | undefined>,
): MemoryRoutingSummary {
  const fullScore = extractNoulProbability(rawAnswers.__full_profile_check__);
  const scored: RetrievedMemoryMatch[] = [];
  let strictCount = 0;
  let creativeCount = 0;

  for (const mem of memories) {
    const score = extractNoulProbability(rawAnswers[`mem_${mem.id}`]);
    if (score >= STRICT_THRESHOLD) strictCount += 1;
    if (score >= CREATIVE_THRESHOLD) creativeCount += 1;
    if (score >= 0.3) {
      scored.push({ id: mem.id, text: mem.text, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.id - b.id);
  return {
    totalMemories: memories.length,
    strictCount,
    creativeCount,
    fullProfileScore: fullScore,
    topCandidates: scored.slice(0, 8),
  };
}

/**
 * Builds the memory-aware Stage B `input` string for `gemini-decision-2`
 * combining the full active conversation history, Stage A memory match summary,
 * and active user steering preferences.
 */
export function buildPreAnswerDecisionInput(
  unprocessedChat: ChatMessage[],
  memorySummary?: MemoryRoutingSummary,
  operatingRules?: string,
  steeringPreset: SteeringPreset = 'auto',
): string {
  const base = buildThinkingDecisionInput(unprocessedChat);
  if (!base) return '';

  const sections: string[] = [base];

  if (memorySummary) {
    const lines = [
      '',
      'MATCHED MEMORY SNAPSHOT FOR ROUTING:',
      `- Total saved memories: ${memorySummary.totalMemories}`,
      `- Strong matches (>=70%): ${memorySummary.strictCount}`,
      `- Associative matches (>=45%): ${memorySummary.creativeCount}`,
      `- Full-profile intent score: ${Math.round(memorySummary.fullProfileScore * 100)}%`,
    ];
    if (memorySummary.topCandidates.length > 0) {
      lines.push('- Top candidate matches:');
      for (const c of memorySummary.topCandidates) {
        lines.push(`  • [${Math.round(c.score * 100)}%] ${c.text}`);
      }
    } else {
      lines.push('- Top candidate matches: (none above 30%)');
    }
    sections.push(lines.join('\n'));
  }

  const cleanRules = normalizeOperatingRules(operatingRules);
  if (steeringPreset !== 'auto' || cleanRules.length > 0) {
    const lines = ['', 'USER STEERING PREFERENCES:'];
    if (steeringPreset !== 'auto') {
      lines.push(`- Active steering preset: ${steeringPreset}`);
    }
    if (cleanRules) {
      lines.push(`- Operating rules:\n${cleanRules}`);
    }
    sections.push(lines.join('\n'));
  }

  return sections.join('\n');
}

export interface DecisionChoiceSpec<K extends string = string> {
  type: 'choice';
  instructions: string;
  criteria: Record<K, string>;
}

export function buildThinkingDecisionQuestion(): DecisionChoiceSpec<ThinkingLevel> {
  return {
    type: 'choice',
    instructions:
      'Based on the full active conversation history, memory match evidence, and current user message, what thinking depth should Gemini 3.5 Flash-Lite use to give the best answer?',
    criteria: {
      minimal:
        'Trivial greeting, quick acknowledgment, simple recall with clear memory match, or short casual turn needing virtually no reasoning.',
      low:
        'Straightforward question, simple lookup, or light conversational follow-up.',
      medium:
        'Moderate multi-factor request, practical mobile hardware/soldering/diagnostic explanation, or structured personal/business brainstorming.',
      high:
        'Complex board-level fault isolation, multi-rail short-circuit/IC schematic reasoning, technical root-cause analysis, or deep strategic trade-off analysis.',
    },
  };
}

export function resolveThinkingLevelFromDecision(
  answer: { type?: string; choice?: string } | undefined,
): ThinkingLevel {
  const c = answer?.choice;
  if (c === 'minimal' || c === 'low' || c === 'medium' || c === 'high') {
    return c;
  }
  return 'low';
}

export type PreAnswerDecisionQuestionMap = {
  retrieval_mode: DecisionChoiceSpec<RetrievalMode>;
  retrieval_capacity: DecisionChoiceSpec<'cap_100' | 'cap_300' | 'cap_500'>;
  thinking_level: DecisionChoiceTrace['value'] extends never
    ? never
    : DecisionChoiceSpec<ThinkingLevel>;
  response_style: DecisionChoiceSpec<ResponseStyle>;
  response_stance: DecisionChoiceSpec<ResponseStance>;
  deliverable_format: DecisionChoiceSpec<DeliverableFormat>;
  advisory_rigor: DecisionChoiceSpec<AdvisoryRigor>;
  domain_focus: DecisionChoiceSpec<DomainFocus>;
  web_research_depth: DecisionChoiceSpec<WebResearchDepth>;
  needs_web_images: DecisionQuestionSpec;
  needs_refinement_pass: DecisionQuestionSpec;
};

export function buildPreAnswerDecisionQuestions(): PreAnswerDecisionQuestionMap {
  return {
    retrieval_mode: {
      type: 'choice',
      instructions:
        'Considering the message and matched memory snapshot, which memory retrieval threshold mode fits this turn best?',
      criteria: {
        strict:
          'Specific technical question, factual lookup, or focused task where only tightly matching memories (70%+) should enter context—or when memory should stay clean and non-distracting.',
        creative:
          'Open-ended brainstorming, personal reflection, strategy discussion, or associative recall where looser memories (45%+) add helpful context (especially when >=70% count is low).',
      },
    },
    retrieval_capacity: {
      type: 'choice',
      instructions:
        'How many top saved memories (retrieval capacity) could meaningfully inform the answer to this message?',
      criteria: {
        cap_100:
          'Focused question, isolated technical repair topic, greeting, or narrow lookup where up to 100 top memories is plenty.',
        cap_300:
          'Multi-topic discussion, ongoing project planning, or personalized advice benefiting from up to 300 memories.',
        cap_500:
          'Comprehensive life/project synthesis, deep pattern review, or full-profile overview needing up to 500 memories.',
      },
    },
    thinking_level: buildThinkingDecisionQuestion(),
    response_style: {
      type: 'choice',
      instructions:
        'What response length and structure will serve the user best on this turn?',
      criteria: {
        concise:
          'Brief, direct 1-4 sentence answer for quick questions, greetings, or single-fact checks.',
        balanced:
          'Clear, natural conversational reply with moderate detail and smooth prose.',
        structured:
          'Organized breakdown with clear numbered steps, diagnostic checks, comparisons, or scannable sections.',
      },
    },
    response_stance: {
      type: 'choice',
      instructions:
        'Considering the conversation and matched memory snapshot (including any missing details or conflicts), what conversational stance should the assistant take?',
      criteria: {
        direct_answer:
          'Intent and context are clear enough to give a strong, complete answer directly without stalling.',
        clarify_first:
          'Critical diagnostic measurements, board/model details, or user intent are missing/ambiguous; give initial direction and ask 1-3 sharp clarifying questions.',
        proactive_partner:
          'Exploratory, strategic, or study turn where the assistant should answer thoroughly and proactively highlight a blind spot, safety check, or next test.',
      },
    },
    deliverable_format: {
      type: 'choice',
      instructions:
        'What concrete deliverable shape makes the reply most useful and refined for this specific message?',
      criteria: {
        direct_explanation:
          'Conceptual explanation, clear factual answer, or natural conversational response.',
        step_by_step_procedure:
          'Hands-on numbered bench/execution procedure (e.g., component replacement, soldering/rework temperature/flux prep, battery/screen safety steps, or exact task workflow).',
        diagnostic_tree:
          'Systematic root-cause isolation tree (most likely faults ranked first -> exact measurements/tests to distinguish them -> what reading confirms each cause).',
        tradeoff_comparison:
          'Comparing options, tools, or strategies side-by-side with clear pros, cons, risks, and a crisp recommendation.',
        action_plan:
          'Prioritized roadmap or study/business execution checklist with clear next milestones.',
      },
    },
    advisory_rigor: {
      type: 'choice',
      instructions:
        'What tone and level of analytical rigor fits this turn best?',
      criteria: {
        supportive:
          'Warm, empathetic, thoughtful conversational tone suited for personal chat or emotional reflection.',
        objective_mentor:
          'Crisp, technically accurate senior engineer/mentor tone — zero fluff, practical, patient, and precise.',
        strict_critic:
          'Direct, stress-testing reviewer — skips pleasantries, challenges weak assumptions, and flags hardware hazards or strategic flaws immediately.',
      },
    },
    domain_focus: {
      type: 'choice',
      instructions:
        'What primary subject domain does this turn belong to?',
      criteria: {
        hardware_engineering:
          'Mobile phone repair, micro-soldering, ICs, PMIC/charging/display/battery faults, short circuits, schematics, multimeter/power-supply diagnostics, or electronics study.',
        business_execution:
          'Launching or running the mobile repair shop, finances, time allocation, operations, or career milestones.',
        personal_mindset:
          'Personal psychology, self-regulation, habits, motivation, relaxation vs tension, or life reflection.',
        general:
          'Everyday chat, greetings, or general topics outside the categories above.',
      },
    },
    web_research_depth: {
      type: 'choice',
      instructions:
        'Does answering the current user message require up-to-date live web search via Tavily, and if so how thoroughly must the internet be researched? IMPORTANT: When web research is needed, prefer thorough_advanced or deep_investigation — a superficial quick_check is ONLY acceptable for extremely simple single-fact lookups.',
      criteria: {
        none:
          'No live internet search needed: evergreen technical fundamentals, casual chat, personal memory recall, pure opinion/reflection, math/logic, or analyzing an already attached image.',
        quick_check:
          'ONLY for an extremely simple, single current fact (e.g., current release number, one quick date, basic price ballpark, or a simple status check). Never choose this for complex, technical, or multi-source topics.',
        thorough_advanced:
          'Default choice whenever current web info is needed for anything beyond a trivial fact: up-to-date specifications, news, product/tool comparisons, troubleshooting/repair bulletins, pricing, documentation, or verifying recent claims across multiple authoritative sources.',
        deep_investigation:
          'Complex, multi-angle, or high-stakes research question requiring extended multi-query investigation, full-page extraction, and cross-checking many independent sources before synthesizing an answer.',
      },
    },
    needs_web_images: {
      type: 'noul',
      instructions:
        'Would scraping and displaying real reference images from the web via Tavily meaningfully help answer the current user message compared to text alone?',
      criteria: {
        true_description:
          'The user asks to see photos, pictures, diagrams, schematics, board layouts, pinouts, IC locations, product designs, charts, places, visual examples, or how something looks/is wired.',
        false_description:
          'Purely textual Q&A, greetings, conceptual reasoning, planning, news summaries, or conversations where text alone is completely sufficient.',
      },
    },
    needs_refinement_pass: {
      type: 'noul',
      instructions:
        'Does this turn carry high accuracy, safety, or technical-refinement stakes where a fast post-draft verification pass will noticeably improve quality?',
      criteria: {
        true_description:
          'Complex technical/board-level diagnostics, soldering/short-circuit procedures, Persian technical terminology precision, deep multi-step analysis, or critical business trade-offs.',
        false_description:
          'Casual chat, greetings, simple recall, or straightforward short answers where a single fast generation is already optimal.',
      },
    },
  };
}

export interface RawDecisionChoiceAnswer {
  type?: string;
  choice?: string;
  confidence?: number;
  probabilities?: Record<string, number>;
}

function sanitizeProbabilities(
  raw: Record<string, number> | undefined,
  keyMap?: Record<string, string>,
): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const cleaned: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const mappedKey = keyMap?.[k] ?? k;
    cleaned[mappedKey] = Math.max(0, Math.min(1, v));
  }
  return cleaned;
}

function extractChoiceTrace<T extends string | number>(
  answer: RawDecisionChoiceAnswer | undefined,
  resolveValue: (choice: string | undefined) => T,
  keyMap?: Record<string, string>,
): DecisionChoiceTrace<T> {
  const value = resolveValue(answer?.choice);
  const probabilities = sanitizeProbabilities(answer?.probabilities, keyMap);
  const rawConf = answer?.confidence;
  const fallbackConf = probabilities[String(value)] ?? 0;
  const confidence =
    typeof rawConf === 'number' && Number.isFinite(rawConf)
      ? Math.max(0, Math.min(1, rawConf))
      : fallbackConf;
  return {
    value,
    confidence,
    probabilities,
  };
}

function resolveDeliverableFormat(c: string | undefined): DeliverableFormat {
  if (
    c === 'step_by_step_procedure' ||
    c === 'diagnostic_tree' ||
    c === 'tradeoff_comparison' ||
    c === 'action_plan'
  ) {
    return c;
  }
  return 'direct_explanation';
}

function resolveAdvisoryRigor(c: string | undefined): AdvisoryRigor {
  if (c === 'supportive' || c === 'strict_critic') {
    return c;
  }
  return 'objective_mentor';
}

function resolveDomainFocus(c: string | undefined): DomainFocus {
  if (
    c === 'hardware_engineering' ||
    c === 'business_execution' ||
    c === 'personal_mindset'
  ) {
    return c;
  }
  return 'general';
}

export function resolvePreAnswerDecisionPlan(
  answers: Record<string, (RawDecisionChoiceAnswer & RawDecisionNoulAnswer) | undefined> | undefined,
  latencyMs: number,
  fullProfileScore?: number,
  options?: {
    steeringPreset?: SteeringPreset;
    hasCustomRules?: boolean;
    memoryAwareRouting?: boolean;
  },
): PreAnswerDecisionPlan {
  const safeAnswers = answers ?? {};
  const preset = options?.steeringPreset ?? 'auto';

  const retrieval_mode = extractChoiceTrace<RetrievalMode>(safeAnswers.retrieval_mode, (c) =>
    c === 'creative' ? 'creative' : 'strict',
  );
  const retrieval_capacity = extractChoiceTrace<RetrievalCapacity>(
    safeAnswers.retrieval_capacity,
    (c) => (c === 'cap_500' ? 500 : c === 'cap_300' ? 300 : 100),
    { cap_100: '100', cap_300: '300', cap_500: '500' },
  );
  const thinking_level = extractChoiceTrace<ThinkingLevel>(safeAnswers.thinking_level, (c) =>
    c === 'minimal' || c === 'low' || c === 'medium' || c === 'high' ? c : 'low',
  );
  const response_style = extractChoiceTrace<ResponseStyle>(safeAnswers.response_style, (c) =>
    c === 'concise' || c === 'structured' ? c : 'balanced',
  );
  const response_stance = extractChoiceTrace<ResponseStance>(safeAnswers.response_stance, (c) =>
    c === 'clarify_first' || c === 'proactive_partner' ? c : 'direct_answer',
  );
  const deliverable_format = extractChoiceTrace<DeliverableFormat>(
    safeAnswers.deliverable_format,
    resolveDeliverableFormat,
  );
  const advisory_rigor = extractChoiceTrace<AdvisoryRigor>(
    safeAnswers.advisory_rigor,
    resolveAdvisoryRigor,
  );
  const domain_focus = extractChoiceTrace<DomainFocus>(
    safeAnswers.domain_focus,
    resolveDomainFocus,
  );

  // Apply explicit user steering preset overrides when not in 'auto'
  if (preset === 'strict_critic') {
    advisory_rigor.value = 'strict_critic';
  } else if (preset === 'supportive') {
    advisory_rigor.value = 'supportive';
  } else if (preset === 'concise_executive') {
    response_style.value = 'concise';
    advisory_rigor.value = 'objective_mentor';
  } else if (preset === 'workshop_study') {
    domain_focus.value = 'hardware_engineering';
    advisory_rigor.value = 'objective_mentor';
    if (thinking_level.value === 'minimal') {
      thinking_level.value = 'low';
    }
  }

  const web_research_depth = safeAnswers.web_research_depth
    ? extractChoiceTrace<WebResearchDepth>(
        safeAnswers.web_research_depth,
        resolveWebResearchDepth,
      )
    : undefined;

  let webResearchUpgraded = false;
  if (web_research_depth && web_research_depth.value === 'quick_check') {
    const deeperProb =
      (web_research_depth.probabilities.thorough_advanced ?? 0) +
      (web_research_depth.probabilities.deep_investigation ?? 0);
    const nonTrivialThinking =
      thinking_level.value === 'medium' || thinking_level.value === 'high';
    if (
      nonTrivialThinking ||
      (web_research_depth.confidence < 0.65 && deeperProb >= 0.25)
    ) {
      web_research_depth.value = 'thorough_advanced';
      webResearchUpgraded = true;
    }
  }

  const needsWebImagesScore = safeAnswers.needs_web_images
    ? extractNoulProbability(safeAnswers.needs_web_images)
    : undefined;
  const needsWebImages =
    typeof needsWebImagesScore === 'number'
      ? needsWebImagesScore >= WEB_IMAGES_THRESHOLD
      : undefined;

  const refinementScore = safeAnswers.needs_refinement_pass
    ? extractNoulProbability(safeAnswers.needs_refinement_pass)
    : undefined;

  return {
    retrieval_mode,
    retrieval_capacity,
    thinking_level,
    response_style,
    response_stance,
    deliverable_format,
    advisory_rigor,
    domain_focus,
    ...(web_research_depth ? { web_research_depth } : {}),
    ...(webResearchUpgraded ? { web_research_upgraded: true } : {}),
    ...(typeof needsWebImagesScore === 'number'
      ? { needs_web_images_score: needsWebImagesScore, needs_web_images: needsWebImages }
      : {}),
    ...(typeof fullProfileScore === 'number' && Number.isFinite(fullProfileScore)
      ? { full_profile_score: fullProfileScore }
      : {}),
    ...(typeof refinementScore === 'number' ? { refinement_score: refinementScore } : {}),
    ...(preset !== 'auto' ? { steering_preset_applied: preset } : {}),
    ...(options?.hasCustomRules ? { has_custom_rules: true } : {}),
    ...(options?.memoryAwareRouting ? { memory_aware_routing: true } : {}),
    decision_latency_ms: Math.max(0, Math.round(latencyMs)),
  };
}

export function shouldRunTavilyWebResearch(plan: PreAnswerDecisionPlan): boolean {
  const depth = plan.web_research_depth?.value ?? 'none';
  if (depth !== 'none') return true;
  if (plan.needs_web_images === true) return true;
  return false;
}

export interface TavilyExecutionConfig {
  depth: WebResearchDepth;
  searchDepth: 'basic' | 'advanced';
  queryCount: 1 | 2 | 3;
  maxResultsPerQuery: number;
  includeRawContent: boolean;
  includeImages: boolean;
  maxSources: number;
  maxImages: number;
}

export function getTavilySearchConfigForPlan(
  plan: PreAnswerDecisionPlan,
): TavilyExecutionConfig | null {
  if (!shouldRunTavilyWebResearch(plan)) {
    return null;
  }
  const depth = plan.web_research_depth?.value ?? 'none';
  const includeImages = Boolean(plan.needs_web_images);

  if (depth === 'deep_investigation') {
    return {
      depth,
      searchDepth: 'advanced',
      queryCount: 3,
      maxResultsPerQuery: 10,
      includeRawContent: true,
      includeImages,
      maxSources: MAX_WEB_SOURCES,
      maxImages: MAX_WEB_IMAGES,
    };
  }
  if (depth === 'thorough_advanced') {
    return {
      depth,
      searchDepth: 'advanced',
      queryCount: 2,
      maxResultsPerQuery: 8,
      includeRawContent: true,
      includeImages,
      maxSources: 10,
      maxImages: MAX_WEB_IMAGES,
    };
  }
  if (depth === 'quick_check') {
    return {
      depth,
      searchDepth: 'basic',
      queryCount: 1,
      maxResultsPerQuery: 5,
      includeRawContent: false,
      includeImages,
      maxSources: 5,
      maxImages: MAX_WEB_IMAGES,
    };
  }
  // Images-only path when web_research_depth === 'none' but needs_web_images === true
  return {
    depth: 'none',
    searchDepth: 'advanced',
    queryCount: 1,
    maxResultsPerQuery: 5,
    includeRawContent: false,
    includeImages: true,
    maxSources: 5,
    maxImages: MAX_WEB_IMAGES,
  };
}

export function shouldRunRefinementPass(plan: PreAnswerDecisionPlan): boolean {
  const score = plan.refinement_score ?? 0;
  if (score >= REFINEMENT_PASS_THRESHOLD) return true;
  if (plan.thinking_level.value === 'high' && score >= 0.45) return true;
  if (
    (plan.deliverable_format?.value === 'diagnostic_tree' ||
      plan.deliverable_format?.value === 'step_by_step_procedure') &&
    plan.thinking_level.value !== 'minimal' &&
    score >= 0.5
  ) {
    return true;
  }
  return false;
}

const PLAN_MARKER_START = '<!--MNEMOS_PLAN:';
const PLAN_MARKER_END = '-->';

export function encodeThinkingSummaryWithPlan(
  thinkingSummary: string | undefined,
  decisionPlan: PreAnswerDecisionPlan | undefined,
): string {
  const cleanSummary = (thinkingSummary ?? '').trim().slice(0, 9500);
  if (!decisionPlan) {
    return cleanSummary;
  }
  const serializedPlan = JSON.stringify(decisionPlan);
  return cleanSummary
    ? `${cleanSummary}\n\n${PLAN_MARKER_START}${serializedPlan}${PLAN_MARKER_END}`
    : `${PLAN_MARKER_START}${serializedPlan}${PLAN_MARKER_END}`;
}

export function decodeThinkingSummaryWithPlan(rawThinkingSummary: unknown): {
  thinkingSummary: string;
  decisionPlan?: PreAnswerDecisionPlan;
} {
  if (typeof rawThinkingSummary !== 'string' || !rawThinkingSummary) {
    return { thinkingSummary: '' };
  }
  const startIdx = rawThinkingSummary.lastIndexOf(PLAN_MARKER_START);
  if (startIdx === -1) {
    return { thinkingSummary: rawThinkingSummary };
  }
  const jsonStart = startIdx + PLAN_MARKER_START.length;
  const endIdx = rawThinkingSummary.indexOf(PLAN_MARKER_END, jsonStart);
  if (endIdx === -1) {
    return { thinkingSummary: rawThinkingSummary };
  }
  const jsonSlice = rawThinkingSummary.slice(jsonStart, endIdx);
  const visibleSummary = rawThinkingSummary.slice(0, startIdx).trim();
  try {
    const parsed = JSON.parse(jsonSlice) as PreAnswerDecisionPlan;
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.retrieval_mode &&
      parsed.retrieval_capacity &&
      parsed.thinking_level
    ) {
      return {
        thinkingSummary: visibleSummary,
        decisionPlan: parsed,
      };
    }
  } catch {
    // Ignore malformed marker
  }
  return { thinkingSummary: visibleSummary };
}

export interface DecisionQuestionSpec {
  type: 'noul';
  instructions: string;
  criteria?: {
    true_description: string;
    false_description: string;
  };
}

export type DecisionQuestionMap = Record<string, DecisionQuestionSpec>;

/**
 * Splits Decision 2 questions into batches of <= 1,000 questions.
 * Batch 0 always contains `__full_profile_check__` plus up to 999 memory checks.
 * Evaluates ONLY `m.text` (never `m.tags`) to preserve pure sentence-level scoring.
 */
export function buildDecisionQuestionBatches(
  memories: MemoryItem[],
  maxPerBatch: number = DECISION_BATCH_LIMIT,
): DecisionQuestionMap[] {
  const limit = Math.max(2, Math.min(maxPerBatch, DECISION_BATCH_LIMIT));
  const fullProfileQuestion: DecisionQuestionSpec = {
    type: 'noul',
    instructions:
      'Is the current user message asking for a general summary, profile, or broad overview of everything the assistant remembers or knows about the user?',
    criteria: {
      true_description:
        'The user asks broadly what the assistant knows or remembers about them (e.g., "what do you know about me?", "summarize everything you remember").',
      false_description:
        'The user asks a specific question (even personal, like "what is my name?" or "what am I learning?"), makes a request, or chats without asking for a full profile summary.',
    },
  };

  if (memories.length === 0) {
    return [];
  }

  const batches: DecisionQuestionMap[] = [];
  let currentBatch: DecisionQuestionMap = {
    __full_profile_check__: fullProfileQuestion,
  };
  let currentCount = 1;

  for (const mem of memories) {
    if (currentCount >= limit) {
      batches.push(currentBatch);
      currentBatch = {};
      currentCount = 0;
    }
    currentBatch[`mem_${mem.id}`] = {
      type: 'noul',
      instructions: `Would knowing this saved memory help the assistant give a more relevant, accurate, or personalized answer to the current user message? Saved memory: "${mem.text}"`,
      criteria: {
        true_description:
          'The memory relates to the message topic, OR the message is an open-ended request (like "ask me something", "let\'s chat", "surprise me") where this user detail enables a personalized question or response.',
        false_description:
          'The user is asking about a specific subject or task unrelated to this memory.',
      },
    };
    currentCount += 1;
  }

  if (currentCount > 0) {
    batches.push(currentBatch);
  }

  return batches;
}

export interface RawDecisionNoulAnswer {
  type?: string;
  noul?: number;
}

export function filterAndRankMemories(
  memories: MemoryItem[],
  answers: Record<string, RawDecisionNoulAnswer | undefined>,
  mode: RetrievalMode,
  capacity: RetrievalCapacity,
): { retrieved: RetrievedMemoryMatch[]; fullProfileTriggered: boolean; fullProfileScore: number } {
  const rawFullProfile = answers.__full_profile_check__?.noul;
  const fullProfileScore =
    typeof rawFullProfile === 'number' && Number.isFinite(rawFullProfile) ? rawFullProfile : 0;
  const fullProfileTriggered = fullProfileScore >= FULL_PROFILE_THRESHOLD;
  const threshold = getThresholdForMode(mode);

  const scored: RetrievedMemoryMatch[] = memories.map((m) => {
    const rawScore = answers[`mem_${m.id}`]?.noul;
    const score = typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : 0;
    return {
      id: m.id,
      text: m.text,
      score,
    };
  });

  const filtered = fullProfileTriggered
    ? scored
    : scored.filter((item) => item.score >= threshold);

  filtered.sort((a, b) => b.score - a.score || a.id - b.id);

  return {
    retrieved: filtered.slice(0, capacity),
    fullProfileTriggered,
    fullProfileScore,
  };
}

export function normalizeTags(rawTags: unknown): string[] {
  if (!Array.isArray(rawTags)) {
    return [];
  }
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const tag of rawTags) {
    if (typeof tag !== 'string') continue;
    const norm = tag.trim().toLowerCase();
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    cleaned.push(norm);
  }
  return cleaned;
}

export interface ValidatedReinterpretationOperation {
  op: 'add' | 'replace' | 'remove';
  id?: number;
  text?: string;
  tags: string[];
}

/**
 * Strictly validates model-emitted operations before mutating persistent memory.
 * Throws an Error if any operation references a missing ID or has invalid/empty text.
 */
export function validateReinterpretationOps(
  rawOperations: unknown,
  existingMemories: MemoryItem[],
): ValidatedReinterpretationOperation[] {
  if (!Array.isArray(rawOperations)) {
    throw new Error('Invalid reinterpretation payload: operations must be an array');
  }

  const existingIds = new Set(existingMemories.map((m) => m.id));
  const touchedIds = new Set<number>();
  const validated: ValidatedReinterpretationOperation[] = [];

  for (const item of rawOperations) {
    if (!item || typeof item !== 'object') {
      throw new Error('Invalid reinterpretation operation: expected object');
    }
    const opObj = item as ReinterpretationOperation;
    if (opObj.op !== 'add' && opObj.op !== 'replace' && opObj.op !== 'remove') {
      throw new Error(`Unsupported reinterpretation op: ${String(opObj.op)}`);
    }

    if (opObj.op === 'add') {
      const text = typeof opObj.text === 'string' ? opObj.text.trim() : '';
      if (!text) {
        throw new Error('Invalid add operation: text must be non-empty');
      }
      validated.push({
        op: 'add',
        text,
        tags: normalizeTags(opObj.tags),
      });
    } else if (opObj.op === 'replace') {
      if (typeof opObj.id !== 'number' || !Number.isInteger(opObj.id) || !existingIds.has(opObj.id)) {
        throw new Error(`Invalid replace operation: unknown memory id ${String(opObj.id)}`);
      }
      if (touchedIds.has(opObj.id)) {
        throw new Error(`Duplicate operation targeting memory id ${opObj.id}`);
      }
      const text = typeof opObj.text === 'string' ? opObj.text.trim() : '';
      if (!text) {
        throw new Error(`Invalid replace operation for id ${opObj.id}: text must be non-empty`);
      }
      touchedIds.add(opObj.id);
      validated.push({
        op: 'replace',
        id: opObj.id,
        text,
        tags: normalizeTags(opObj.tags),
      });
    } else {
      if (typeof opObj.id !== 'number' || !Number.isInteger(opObj.id) || !existingIds.has(opObj.id)) {
        throw new Error(`Invalid remove operation: unknown memory id ${String(opObj.id)}`);
      }
      if (touchedIds.has(opObj.id)) {
        throw new Error(`Duplicate operation targeting memory id ${opObj.id}`);
      }
      touchedIds.add(opObj.id);
      validated.push({
        op: 'remove',
        id: opObj.id,
        tags: [],
      });
    }
  }

  return validated;
}

/**
 * Applies validated operations atomically on a cloned store and removes ONLY the
 * first `snapshotCount` messages from `unprocessed_chat` so mid-flight messages
 * sent during API execution are preserved.
 */
export function applyReinterpretationCommit(
  store: MemoryStore,
  ops: ValidatedReinterpretationOperation[],
  snapshotCount: number,
  timestamp: string = new Date().toISOString(),
): { nextStore: MemoryStore; session: ReinterpretationSession | null } {
  const memoryMap = new Map<number, MemoryItem>();
  for (const mem of store.memories) {
    memoryMap.set(mem.id, { id: mem.id, text: mem.text, tags: [...mem.tags] });
  }

  const added: ReinterpretationSession['added'] = [];
  const changed: ReinterpretationSession['changed'] = [];
  const removed: ReinterpretationSession['removed'] = [];

  // Capture old_text before modifying and apply replace/remove by exact id
  for (const op of ops) {
    if (op.op === 'replace' && op.id !== undefined && op.text !== undefined) {
      const target = memoryMap.get(op.id);
      if (!target) {
        throw new Error(`Missing memory id ${op.id} during replace`);
      }
      changed.push({
        id: op.id,
        old_text: target.text,
        new_text: op.text,
      });
      memoryMap.set(op.id, {
        id: op.id,
        text: op.text,
        tags: op.tags,
      });
    } else if (op.op === 'remove' && op.id !== undefined) {
      const target = memoryMap.get(op.id);
      if (!target) {
        throw new Error(`Missing memory id ${op.id} during remove`);
      }
      removed.push({
        id: op.id,
        text: target.text,
      });
      memoryMap.delete(op.id);
    }
  }

  // Append add items with monotonically increasing next_memory_id
  let nextMemoryId = store.next_memory_id;
  for (const op of ops) {
    if (op.op === 'add' && op.text !== undefined) {
      const newId = nextMemoryId++;
      memoryMap.set(newId, {
        id: newId,
        text: op.text,
        tags: op.tags,
      });
      added.push({
        id: newId,
        text: op.text,
      });
    }
  }

  const nextMemories = Array.from(memoryMap.values()).sort((a, b) => a.id - b.id);

  let nextSessionId = store.next_session_id;
  let newSession: ReinterpretationSession | null = null;
  const nextSessions = [...store.sessions];

  if (ops.length > 0) {
    newSession = {
      session_id: nextSessionId++,
      timestamp,
      added,
      changed,
      removed,
    };
    nextSessions.push(newSession);
  }

  const safeSnapshot = Math.max(0, Math.min(snapshotCount, store.unprocessed_chat.length));
  const remainingChat = store.unprocessed_chat.slice(safeSnapshot);

  const nextStore: MemoryStore = {
    next_memory_id: nextMemoryId,
    memories: nextMemories,
    next_session_id: nextSessionId,
    sessions: nextSessions,
    unprocessed_chat: remainingChat,
    last_activity_at: store.last_activity_at,
    settings: { ...store.settings },
  };

  return { nextStore, session: newSession };
}

function stripPunctuationAndZwnj(text: string): string {
  return text
    .replace(/[\u200c\u200d\u200e\u200f\ufeff]/g, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[.,!?;:،؛؟«»"'`()[\]{}\-–—…/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function canonicalCompact(text: string): string {
  return stripPunctuationAndZwnj(text).replace(/\s+/g, '');
}

function lcsWordRatio(aWords: string[], bWords: string[]): number {
  if (aWords.length === 0 || bWords.length === 0) return 0;
  const m = aWords.length;
  const n = bWords.length;
  const dp = new Uint16Array((m + 1) * (n + 1));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (aWords[i - 1] === bWords[j - 1]) {
        dp[i * (n + 1) + j] = dp[(i - 1) * (n + 1) + (j - 1)] + 1;
      } else {
        const up = dp[(i - 1) * (n + 1) + j];
        const left = dp[i * (n + 1) + (j - 1)];
        dp[i * (n + 1) + j] = up > left ? up : left;
      }
    }
  }
  const lcs = dp[m * (n + 1) + n];
  return lcs / Math.min(m, n);
}

/**
 * Merges a finalized live-transcription segment into the committed input buffer
 * while preventing duplicate re-emissions, SMART-mode punctuation/ZWNJ revisions,
 * cumulative extensions, and multi-sentence boundary overlaps.
 */
export function mergeTranscriptUtterance(
  committed: string,
  lastUtterance: string,
  incomingRaw: string,
): { nextCommitted: string; nextLastUtterance: string } {
  const incoming = incomingRaw.trim();
  if (!incoming) {
    return { nextCommitted: committed, nextLastUtterance: lastUtterance };
  }

  const base = committed.trimEnd();
  if (!base) {
    return { nextCommitted: incoming, nextLastUtterance: incoming };
  }

  const compactIncoming = canonicalCompact(incoming);
  const compactBase = canonicalCompact(base);
  const compactLast = canonicalCompact(lastUtterance);

  // 1. Exact duplicate (ignoring punctuation, spaces, and Persian ZWNJ)
  if (
    compactIncoming &&
    (compactBase.endsWith(compactIncoming) || (compactLast && compactIncoming === compactLast))
  ) {
    if (lastUtterance && base.endsWith(lastUtterance) && compactIncoming === compactLast) {
      const prefix = base.slice(0, base.length - lastUtterance.length);
      return { nextCommitted: `${prefix}${incoming}`, nextLastUtterance: incoming };
    }
    // Check if incoming matches a multi-sentence suffix of base (e.g. ZWNJ/punctuation revision)
    const baseWordsRaw = base.split(/\s+/);
    for (let start = Math.max(0, baseWordsRaw.length - 80); start < baseWordsRaw.length; start++) {
      const suffix = baseWordsRaw.slice(start).join(' ');
      if (canonicalCompact(suffix) === compactIncoming) {
        const prefix = baseWordsRaw.slice(0, start).join(' ');
        const joined = prefix ? `${prefix} ${incoming}` : incoming;
        return { nextCommitted: joined, nextLastUtterance: incoming };
      }
    }
    return { nextCommitted: base, nextLastUtterance: lastUtterance || incoming };
  }

  // 2. Cumulative extension of the previous utterance (ignoring punctuation/ZWNJ changes)
  if (
    lastUtterance &&
    base.endsWith(lastUtterance) &&
    compactLast.length > 0 &&
    compactIncoming.startsWith(compactLast)
  ) {
    const prefix = base.slice(0, base.length - lastUtterance.length);
    return { nextCommitted: `${prefix}${incoming}`, nextLastUtterance: incoming };
  }

  // 3. Multi-word / multi-sentence suffix of `base` matches a prefix of `incoming`
  const baseWordsRaw = base.split(/\s+/);
  const incomingWordsRaw = incoming.split(/\s+/);
  const scanStart = Math.max(0, baseWordsRaw.length - 80);
  for (let start = scanStart; start < baseWordsRaw.length; start++) {
    const suffix = baseWordsRaw.slice(start).join(' ');
    const compactSuffix = canonicalCompact(suffix);
    if (compactSuffix.length < 10 || baseWordsRaw.length - start < 3) continue;

    if (compactIncoming.startsWith(compactSuffix)) {
      const prefix = baseWordsRaw.slice(0, start).join(' ');
      const joined = prefix ? `${prefix} ${incoming}` : incoming;
      return { nextCommitted: joined, nextLastUtterance: incoming };
    }
  }

  // 4. SMART-mode filler cleanup / minor word revision of lastUtterance (LCS >= 0.78 on >= 5 words)
  if (lastUtterance && base.endsWith(lastUtterance)) {
    const lastNormWords = stripPunctuationAndZwnj(lastUtterance).split(' ').filter(Boolean);
    const incNormWords = stripPunctuationAndZwnj(incoming).split(' ').filter(Boolean);
    if (lastNormWords.length >= 5 && incNormWords.length >= 5) {
      const prefixSlice = incNormWords.slice(0, Math.min(incNormWords.length, lastNormWords.length + 2));
      if (lcsWordRatio(lastNormWords, prefixSlice) >= 0.78) {
        const prefix = base.slice(0, base.length - lastUtterance.length);
        return { nextCommitted: `${prefix}${incoming}`, nextLastUtterance: incoming };
      }
    }
  }

  // 5. Partial overlap at word boundary (>= 3 words)
  const maxOverlap = Math.min(baseWordsRaw.length, incomingWordsRaw.length);
  for (let overlap = maxOverlap; overlap >= 3; overlap--) {
    const baseTail = canonicalCompact(baseWordsRaw.slice(-overlap).join(' '));
    const incHead = canonicalCompact(incomingWordsRaw.slice(0, overlap).join(' '));
    if (baseTail && baseTail === incHead) {
      const remainder = incomingWordsRaw.slice(overlap).join(' ');
      if (!remainder) {
        return { nextCommitted: base, nextLastUtterance: incoming };
      }
      return { nextCommitted: `${base} ${remainder}`, nextLastUtterance: incoming };
    }
  }

  // 6. Distinct new utterance
  const needsSpace = base.length > 0 && !/\s$/.test(base);
  return {
    nextCommitted: `${base}${needsSpace ? ' ' : ''}${incoming}`,
    nextLastUtterance: incoming,
  };
}

