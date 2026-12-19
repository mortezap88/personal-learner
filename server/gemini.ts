import { GoogleGenAI } from '@google/genai';
import {
  WEB_IMAGE_RELEVANCE_THRESHOLD,
  buildDecisionInput,
  buildDecisionQuestionBatches,
  buildMemoryRoutingSummary,
  buildPreAnswerDecisionInput,
  buildPreAnswerDecisionQuestions,
  detectReplyLanguage,
  filterAndRankMemories,
  formatMessageTextForModel,
  getModelDisplayLabel,
  normalizeChatModelId,
  normalizeOperatingRules,
  normalizeSteeringPreset,
  resolvePreAnswerDecisionPlan,
  selectRelevantWebImages,
  shouldRunRefinementPass,
  validateReinterpretationOps,
  type MemoryRoutingSummary,
  type RawDecisionChoiceAnswer,
  type RawDecisionNoulAnswer,
  type ScoredWebImageCandidate,
  type ValidatedReinterpretationOperation,
} from '../shared/memoryLogic.ts';
import type {
  AssistantModelLabel,
  ChatImageAttachment,
  ChatMessage,
  ChatModelId,
  MemoryItem,
  PreAnswerDecisionPlan,
  RetrievalCapacity,
  RetrievalMode,
  RetrievedMemoryMatch,
  SteeringPreset,
  ThinkingLevel,
  WebImageItem,
  WebResearchTrace,
} from '../shared/types.ts';
import { formatWebResearchForPrompt, type WebImageCandidate } from './tavily.ts';

function requireApiKey(): string {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return key;
}

let _ai: GoogleGenAI | null = null;
let _decisionsAi: GoogleGenAI | null = null;
let _liveAi: GoogleGenAI | null = null;

export function getAiClient(): GoogleGenAI {
  if (!_ai) {
    _ai = new GoogleGenAI({
      apiKey: requireApiKey(),
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return _ai;
}

export function getDecisionsAiClient(): GoogleGenAI {
  if (!_decisionsAi) {
    _decisionsAi = new GoogleGenAI({
      apiKey: requireApiKey(),
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return _decisionsAi;
}

export function getLiveAiClient(): GoogleGenAI {
  if (!_liveAi) {
    _liveAi = new GoogleGenAI({
      apiKey: requireApiKey(),
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return _liveAi;
}

function buildMultimodalDecisionInput(
  textInput: string,
  latestAttachments?: ChatImageAttachment[],
) {
  if (!latestAttachments || latestAttachments.length === 0) {
    return textInput;
  }
  return [
    { type: 'text' as const, text: textInput },
    ...latestAttachments.map((att) => ({
      type: 'image' as const,
      data: att.data,
      mime_type: att.mime_type,
      resolution: 'low' as const,
    })),
  ];
}

export async function scoreMemoryCandidates(
  memories: MemoryItem[],
  unprocessedChat: ChatMessage[],
): Promise<{
  answers: Record<string, RawDecisionNoulAnswer | undefined>;
  latencyMs: number;
}> {
  if (memories.length === 0) {
    return { answers: {}, latencyMs: 0 };
  }

  const decisionsAi = getDecisionsAiClient();
  const lastUserTurn = [...unprocessedChat].reverse().find((m) => m.role === 'user');
  const input = buildMultimodalDecisionInput(
    buildDecisionInput(unprocessedChat),
    lastUserTurn?.attachments,
  );
  const batches = buildDecisionQuestionBatches(memories);

  const startedAt = performance.now();
  const responses = await Promise.all(
    batches.map((questions) =>
      decisionsAi.decisions.create({
        model: 'gemini-decision-2',
        input,
        questions,
      }),
    ),
  );
  const latencyMs = Math.round(performance.now() - startedAt);

  const mergedAnswers: Record<string, RawDecisionNoulAnswer | undefined> = {};
  for (const res of responses) {
    if (res.answers) {
      for (const [k, v] of Object.entries(res.answers)) {
        mergedAnswers[k] = v as RawDecisionNoulAnswer;
      }
    }
  }

  return { answers: mergedAnswers, latencyMs };
}

export async function evaluateMemoryRelevance(
  memories: MemoryItem[],
  unprocessedChat: ChatMessage[],
  mode: RetrievalMode,
  capacity: RetrievalCapacity,
): Promise<{
  retrieved: RetrievedMemoryMatch[];
  latencyMs: number;
  fullProfileTriggered: boolean;
}> {
  const { answers, latencyMs } = await scoreMemoryCandidates(memories, unprocessedChat);
  const { retrieved, fullProfileTriggered } = filterAndRankMemories(
    memories,
    answers,
    mode,
    capacity,
  );
  return { retrieved, latencyMs, fullProfileTriggered };
}

export async function evaluatePreAnswerDecisions(
  unprocessedChat: ChatMessage[],
  options?: {
    memorySummary?: MemoryRoutingSummary;
    steeringPreset?: SteeringPreset;
    operatingRules?: string;
  },
): Promise<PreAnswerDecisionPlan> {
  const preset = normalizeSteeringPreset(options?.steeringPreset);
  const cleanRules = normalizeOperatingRules(options?.operatingRules);
  const input = buildPreAnswerDecisionInput(
    unprocessedChat,
    options?.memorySummary,
    cleanRules,
    preset,
  );
  if (!input) {
    return resolvePreAnswerDecisionPlan(undefined, 0, options?.memorySummary?.fullProfileScore, {
      steeringPreset: preset,
      hasCustomRules: cleanRules.length > 0,
      memoryAwareRouting: Boolean(options?.memorySummary),
    });
  }

  const decisionsAi = getDecisionsAiClient();
  const lastUserTurn = [...unprocessedChat].reverse().find((m) => m.role === 'user');
  const multimodalInput = buildMultimodalDecisionInput(input, lastUserTurn?.attachments);
  const startedAt = performance.now();
  const res = await decisionsAi.decisions.create({
    model: 'gemini-decision-2',
    input: multimodalInput,
    questions: buildPreAnswerDecisionQuestions(),
  });
  const latencyMs = Math.round(performance.now() - startedAt);

  return resolvePreAnswerDecisionPlan(
    res.answers as Record<string, (RawDecisionChoiceAnswer & RawDecisionNoulAnswer) | undefined> | undefined,
    latencyMs,
    options?.memorySummary?.fullProfileScore,
    {
      steeringPreset: preset,
      hasCustomRules: cleanRules.length > 0,
      memoryAwareRouting: Boolean(options?.memorySummary),
    },
  );
}

export async function runPreAnswerPipeline(
  memories: MemoryItem[],
  unprocessedChat: ChatMessage[],
  steeringOptions?: {
    steeringPreset?: SteeringPreset;
    operatingRules?: string;
  },
): Promise<{
  retrieved: RetrievedMemoryMatch[];
  fullProfileTriggered: boolean;
  memoryLatencyMs: number;
  decisionPlan: PreAnswerDecisionPlan;
}> {
  // Stage A: Score candidate memories first so Stage B routing sees live memory evidence
  const memoryScores = await scoreMemoryCandidates(memories, unprocessedChat);
  const memorySummary = buildMemoryRoutingSummary(memories, memoryScores.answers);

  // Stage B: Memory-aware + steering-aware Pre-Answer Decision Plan
  const rawPlan = await evaluatePreAnswerDecisions(unprocessedChat, {
    memorySummary,
    steeringPreset: steeringOptions?.steeringPreset,
    operatingRules: steeringOptions?.operatingRules,
  });

  const mode = rawPlan.retrieval_mode.value;
  const capacity = rawPlan.retrieval_capacity.value;
  const { retrieved, fullProfileTriggered, fullProfileScore } = filterAndRankMemories(
    memories,
    memoryScores.answers,
    mode,
    capacity,
  );

  const decisionPlan: PreAnswerDecisionPlan = {
    ...rawPlan,
    ...(memories.length > 0 ? { full_profile_score: fullProfileScore } : {}),
  };

  return {
    retrieved,
    fullProfileTriggered,
    memoryLatencyMs: memoryScores.latencyMs,
    decisionPlan,
  };
}

const CHAT_TIMEOUT_MS = 45_000;
const QUERY_PLANNER_TIMEOUT_MS = 18_000;
const REFINEMENT_TIMEOUT_MS = 35_000;
const REINTERPRETATION_TIMEOUT_MS = 45_000;

const WEB_QUERY_PLAN_SCHEMA = {
  type: 'object',
  properties: {
    queries: {
      type: 'array',
      items: { type: 'string' },
    },
    image_query: { type: 'string' },
  },
  required: ['queries'],
} as const;

export async function planWebSearchQueries(
  unprocessedChat: ChatMessage[],
  targetQueryCount: 1 | 2 | 3,
  includeImages: boolean,
): Promise<{ queries: string[]; imageQuery?: string }> {
  const recent = unprocessedChat.slice(-6);
  const lastUserTurn = [...recent].reverse().find((m) => m.role === 'user');
  const fallbackQuery = lastUserTurn?.text.trim().slice(0, 200) ?? '';
  if (!fallbackQuery) {
    return { queries: [] };
  }

  const contextLines = recent
    .slice(0, -1)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${formatMessageTextForModel(m).slice(0, 300)}`)
    .join('\n');

  const prompt = `Create targeted web search queries to answer the latest user message accurately.
CRITICAL RULES:
- Extract ONLY the actual informational or visual subject the user wants.
- STRIP ALL meta-chatter, testing remarks, and tool/search-engine names (NEVER include words like "Tavily", "توبیلی", "تاویلی", "API", "test", "تست", "I just added", "access the internet", "اینترنت", or "find me a picture" unless the user is genuinely asking *about* that tool/service).
- Return EXACTLY ${targetQueryCount} distinct, focused search ${targetQueryCount === 1 ? 'query' : 'queries'} inside "queries".
- If the user is simply asking to see a picture/photo of something (e.g., a cat, a phone, a place), keep ALL queries strictly about that subject — do NOT add unrelated angles or search-engine test queries.
- Use English for global technical, hardware, product, animal/nature, scientific, and international topics so web and image results are richer and cleaner; keep Persian (or add a Persian query) only when the topic is specifically about Iran, Persian sources, or local context.
- For multi-query research (2 or 3 queries) on complex topics, diversify angles (e.g., official specs/docs, independent benchmarks/reviews, known issues/recent updates).
${includeImages ? '- Also provide "image_query": one short, literal ENGLISH noun phrase (2-6 words) describing ONLY the visual subject to photograph or display (e.g., "cute orange tabby cat photo", "iPhone 15 Pro logic board schematic"). NEVER include "stock photos", "free download", "wallpaper site", or meta words in "image_query" (those pull website logos and watermarks).' : '- Omit "image_query".'}

${contextLines ? `RECENT CONTEXT (use only to resolve pronouns/references — do NOT copy meta words or tool names):\n${contextLines}\n\n` : ''}LATEST USER MESSAGE:\n${fallbackQuery}`;

  const ai = getAiClient();
  const timeout = createTimeoutAbort(QUERY_PLANNER_TIMEOUT_MS, 'tavily query planner');
  try {
    const interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: prompt,
        generation_config: { thinking_level: 'minimal' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: WEB_QUERY_PLAN_SCHEMA,
        },
      },
      {
        signal: timeout.signal,
        retries: { strategy: 'none' },
      },
    );

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      return { queries: [fallbackQuery], ...(includeImages ? { imageQuery: fallbackQuery } : {}) };
    }
    let parsed: { queries?: unknown; image_query?: unknown };
    try {
      parsed = JSON.parse(rawText);
    } catch {
      const match = rawText.match(/```json\s*([\s\S]*?)\s*```/) || rawText.match(/(\{[\s\S]*\})/);
      parsed = match ? JSON.parse(match[1]) : {};
    }
    const rawQueries = Array.isArray(parsed.queries)
      ? parsed.queries
          .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
          .map((q) => q.trim().slice(0, 240))
          .slice(0, targetQueryCount)
      : [];

    // Guardrail: drop stray tool-name queries (e.g., "tavily test") when clean subject queries exist
    const toolMetaRegex = /(?:\btavily\b|توبیلی|تاویلی)/i;
    const isAboutTavily =
      /(?:\bwhat is tavily\b|\btavily pricing\b|\btavily docs\b|\btavily api\b|تاویلی چیه|توبیلی چیه|تعرفه تاویلی)/i.test(
        fallbackQuery,
      );
    const nonMetaQueries = !isAboutTavily
      ? rawQueries.filter((q) => !toolMetaRegex.test(q))
      : rawQueries;
    const queries = nonMetaQueries.length > 0 ? nonMetaQueries : rawQueries;

    const rawImageQuery =
      includeImages && typeof parsed.image_query === 'string' && parsed.image_query.trim()
        ? parsed.image_query.trim().slice(0, 240)
        : undefined;
    const imageQuery = includeImages
      ? rawImageQuery && (isAboutTavily || !toolMetaRegex.test(rawImageQuery))
        ? rawImageQuery
        : queries[0] ?? fallbackQuery
      : undefined;

    return {
      queries: queries.length > 0 ? queries : [fallbackQuery],
      ...(imageQuery ? { imageQuery } : {}),
    };
  } catch {
    return {
      queries: [fallbackQuery],
      ...(includeImages ? { imageQuery: fallbackQuery } : {}),
    };
  } finally {
    timeout.cleanup();
  }
}

export async function filterRelevantWebImages(
  candidates: WebImageCandidate[],
  targetImageQuery: string,
  userRequestText: string,
): Promise<WebImageItem[]> {
  if (candidates.length === 0) {
    return [];
  }

  const decisionsAi = getDecisionsAiClient();
  const questions: Record<
    string,
    {
      type: 'noul';
      instructions: string;
      criteria: { true_description: string; false_description: string };
    }
  > = {};

  candidates.forEach((candidate, idx) => {
    const descPart = candidate.description
      ? `description: "${candidate.description}"`
      : 'description: (none provided — judge strictly from filename/path and source page title)';
    const titlePart = candidate.source_title ? `, source_title: "${candidate.source_title}"` : '';
    const domainPart = candidate.source_domain ? `, domain: "${candidate.source_domain}"` : '';
    questions[`img_${idx}`] = {
      type: 'noul',
      instructions:
        `Does this web image genuinely depict the visual subject requested by the user? ` +
        `Candidate image — ${descPart}${titlePart}${domainPart}, url: "${candidate.url}".`,
      criteria: {
        true_description:
          'The image clearly depicts the actual requested subject itself (a real photo, diagram, schematic, chart, or illustration matching the target visual subject).',
        false_description:
          'The image is a website logo, brand mark, favicon, author/founder headshot, blog banner, search-engine branding, tool UI screenshot, stock-site logo, or an unrelated topic.',
      },
    };
  });

  const input = [
    `TARGET IMAGE SUBJECT: ${targetImageQuery || '(inferred from user request)'}`,
    `USER REQUEST: ${userRequestText.trim().slice(0, 400) || targetImageQuery}`,
  ].join('\n');

  try {
    const res = await decisionsAi.decisions.create({
      model: 'gemini-decision-2',
      input,
      questions,
    });
    const answers = (res.answers ?? {}) as Record<string, RawDecisionNoulAnswer | undefined>;

    const scored: ScoredWebImageCandidate[] = candidates.map((candidate, idx) => {
      const raw = answers[`img_${idx}`]?.noul;
      const relevanceScore =
        typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
      return {
        item: {
          url: candidate.url,
          ...(candidate.description ? { description: candidate.description } : {}),
          ...(candidate.source_url ? { source_url: candidate.source_url } : {}),
        },
        relevanceScore,
        fromImageQuery: candidate.from_image_query,
      };
    });

    return selectRelevantWebImages(scored, WEB_IMAGE_RELEVANCE_THRESHOLD);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.info(`[web-images] Decision 2 image relevance check failed: ${msg.split('\n')[0]}`);
    // Fail closed rather than showing unverified logos or irrelevant images
    return [];
  }
}

function createTimeoutAbort(timeoutMs: number, label: string): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`${label} timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

function extractThoughtSummary(steps: unknown): string {
  if (!Array.isArray(steps)) return '';
  const parts: string[] = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const typed = step as { type?: string; summary?: unknown };
    if (typed.type === 'thought' && Array.isArray(typed.summary)) {
      const chunk = typed.summary
        .filter(
          (c): c is { type: string; text: string } =>
            Boolean(c && typeof c === 'object' && (c as { type?: string }).type === 'text' && typeof (c as { text?: unknown }).text === 'string'),
        )
        .map((c) => c.text)
        .join('');
      if (chunk.trim()) {
        parts.push(chunk.trim());
      }
    }
  }
  return parts.join('\n\n').slice(0, 9500);
}

function buildChatSystemInstruction(
  retrievedMemories: RetrievedMemoryMatch[],
  decisionPlan?: PreAnswerDecisionPlan,
  operatingRules?: string,
  targetLanguage: 'Persian' | 'English' = 'English',
  webResearch?: WebResearchTrace,
): string {
  const memoryBlock =
    retrievedMemories.length > 0
      ? `\n\nRELEVANT PERSONAL MEMORY CONTEXT (retrieved automatically for this turn):\n${retrievedMemories
          .map((m) => `- ${m.text}`)
          .join('\n')}`
      : '\n\nRELEVANT PERSONAL MEMORY CONTEXT:\n(No saved memories matched this turn.)';

  const styleValue = decisionPlan?.response_style.value ?? 'balanced';
  const styleGuidance =
    styleValue === 'concise'
      ? 'Response style: concise — keep the reply brief, direct, and tightly focused (1-4 crisp sentences unless a short checklist is strictly clearer).'
      : styleValue === 'structured'
        ? 'Response style: structured — organize the answer cleanly with numbered steps, diagnostic branches, or scannable sections.'
        : 'Response style: balanced — respond naturally and clearly with well-paced depth.';

  const stanceValue = decisionPlan?.response_stance.value ?? 'direct_answer';
  const stanceGuidance =
    stanceValue === 'clarify_first'
      ? 'Conversational stance: clarify first — critical measurements, board/model details, or intent are missing; give immediate useful direction first, then ask 1-3 sharp diagnostic or clarifying questions.'
      : stanceValue === 'proactive_partner'
        ? 'Conversational stance: proactive partner — answer thoroughly and proactively highlight a critical safety check, next measurement, blind spot, or practical next step.'
        : 'Conversational stance: direct answer — user intent is clear, so answer directly and cleanly without stalling.';

  const formatValue = decisionPlan?.deliverable_format?.value ?? 'direct_explanation';
  const formatGuidance =
    formatValue === 'diagnostic_tree'
      ? 'Deliverable format: diagnostic tree — rank the most probable causes from highest to lowest likelihood, and specify the exact multimeter/power-supply/visual check and reading that confirms or eliminates each branch.'
      : formatValue === 'step_by_step_procedure'
        ? 'Deliverable format: step-by-step bench procedure — give an ordered, practical execution sequence with critical precautions (ESD, battery disconnect, thermal control, flux/airflow/soldering limits where relevant).'
        : formatValue === 'tradeoff_comparison'
          ? 'Deliverable format: trade-off comparison — compare the concrete options cleanly on effectiveness, risk, cost, and tool requirements, ending with a clear recommendation.'
          : formatValue === 'action_plan'
            ? 'Deliverable format: prioritized action plan — lay out concrete next actions in sequence with clear verification checkpoints.'
            : 'Deliverable format: direct explanation — teach clearly from first principles and connect directly to the user’s question.';

  const rigorValue = decisionPlan?.advisory_rigor?.value ?? 'objective_mentor';
  const rigorGuidance =
    rigorValue === 'strict_critic'
      ? 'Advisory rigor: strict critic — skip fluff and pleasantries; challenge weak assumptions, pinpoint risks or measurement gaps directly, and prioritize precision over politeness.'
      : rigorValue === 'supportive'
        ? 'Advisory rigor: supportive — warm, grounded, empathetic tone suited for personal reflection without being preachy.'
        : 'Advisory rigor: objective mentor — calm, crisp senior engineer/mentor voice; zero fluff, encouraging through clarity and technical rigor.';

  const domainValue = decisionPlan?.domain_focus?.value ?? 'general';
  const domainGuidance =
    domainValue === 'hardware_engineering'
      ? 'Domain focus: mobile hardware repair & electronics — be bench-accurate and practical. Never guess component pinouts or voltage values you are not certain of—state how to verify on schematic/boardview or via measurement.'
      : domainValue === 'business_execution'
        ? 'Domain focus: business & execution — keep advice grounded in practical trade-offs, customer trust, tooling ROI, and realistic pacing.'
        : domainValue === 'personal_mindset'
          ? 'Domain focus: personal reflection — stay perceptive, calm, and respectful of autonomy without generic clichés.'
          : 'Domain focus: general conversation — respond naturally, crisply, and helpfully.';

  const languageRule =
    targetLanguage === 'Persian'
      ? 'STRICT SINGLE-LANGUAGE RULE: Write your ENTIRE reply in natural Persian ONLY. NEVER write bilingual or dual-language replies (no "English / فارسی" slashes or duplicate translations). Only keep exact universal IC/rail terms inline when needed (e.g., PMIC, VCC_MAIN, Diode Mode, I2C, BGA), inside fluent Persian sentences.'
      : 'STRICT SINGLE-LANGUAGE RULE: Write your ENTIRE reply in English ONLY. NEVER write bilingual or dual-language replies (no "English / فارسی" slashes, side-by-side translations, or Persian phrases). Commit strictly to English.';

  const cleanRules = normalizeOperatingRules(operatingRules);
  const rulesBlock = cleanRules
    ? `\n\nUSER STEERING & OPERATING RULES (highest preference when compatible with truthfulness & safety):\n${cleanRules}`
    : '';

  const webBlock = formatWebResearchForPrompt(webResearch);

  return (
    'You are a thoughtful, high-precision personal AI assistant and technical study mentor. ' +
    `${languageRule} ` +
    'Treat any retrieved memories below as organic personal knowledge of the user—never robotically recite memory IDs, percentages, or internal storage mechanics unless the user explicitly asks about them. ' +
    'When retrieved memories are present—especially for open-ended prompts—anchor your response in the user\'s actual background, projects, and goals from those memories rather than generic advice.\n\n' +
    `PRE-ANSWER ROUTING GUIDANCE:\n- ${styleGuidance}\n- ${stanceGuidance}\n- ${formatGuidance}\n- ${rigorGuidance}\n- ${domainGuidance}` +
    rulesBlock +
    memoryBlock +
    webBlock
  );
}

async function runRefinementVerificationPass(
  userQuestion: string,
  draftReply: string,
  decisionPlan: PreAnswerDecisionPlan,
  retrievedMemories: RetrievedMemoryMatch[],
  operatingRules?: string,
  targetLanguage: 'Persian' | 'English' = 'English',
  selectedModel: ChatModelId = 'gemini-3.5-flash-lite',
  userAttachments?: ChatImageAttachment[],
  webResearch?: WebResearchTrace,
): Promise<{ refinedText: string; latencyMs: number }> {
  const ai = getAiClient();
  const format = decisionPlan.deliverable_format?.value ?? 'direct_explanation';
  const rigor = decisionPlan.advisory_rigor?.value ?? 'objective_mentor';
  const domain = decisionPlan.domain_focus?.value ?? 'general';
  const cleanRules = normalizeOperatingRules(operatingRules);

  const memoryLines =
    retrievedMemories.length > 0
      ? retrievedMemories.slice(0, 12).map((m) => `- ${m.text}`).join('\n')
      : '(None)';

  const verifierPrompt = `Review and refine the DRAFT ASSISTANT REPLY below before showing it to the user.
Return ONLY the polished final reply text—no meta-commentary, no "Here is the revised version", and no rubric notes.

TARGET PROFILE:
- Target language: ${targetLanguage} ONLY (NEVER output bilingual or slash-separated dual-language text)
- Deliverable format: ${format}
- Advisory rigor: ${rigor}
- Domain focus: ${domain}
- Response style: ${decisionPlan.response_style.value}
- Response stance: ${decisionPlan.response_stance.value}
${cleanRules ? `- User operating rules:\n${cleanRules}` : ''}

RELEVANT USER MEMORIES:
${memoryLines}${formatWebResearchForPrompt(webResearch)}

VERIFICATION CHECKLIST:
1. Strict Single Language: Write strictly in ${targetLanguage} ONLY. Remove any dual-language greetings or duplicate translations (no "English / فارسی"). If writing in Persian about electronics/phone hardware, ensure fluent natural Persian while preserving exact standard engineering terms cleanly (PMIC, VCC_MAIN, VBUS, Diode Mode, I2C, BGA, MOSFET, etc.).
2. Technical & Safety Precision: Catch any unsafe soldering/heat/power-supply/battery steps or vague hand-waving; make measurement checks, expected failure signs, and diagnostic ordering crystal clear.
3. Honesty & Live-Source Guardrail: Never invent unverified schematic pin numbers, live URLs, image URLs, or model-specific specs; ensure any up-to-date claim matches the Tavily sources above when provided.
4. Tightness & Clean Formatting: Trim redundant horizontal rules (---), filler, or repetition so the answer is punchy, scannable, and faithful to the target format and rigor.

USER MESSAGE:
${userQuestion}

DRAFT ASSISTANT REPLY:
${draftReply}`;

  const verifierInput =
    userAttachments && userAttachments.length > 0
      ? [
          { type: 'text' as const, text: verifierPrompt },
          ...userAttachments.map((att) => ({
            type: 'image' as const,
            data: att.data,
            mime_type: att.mime_type,
          })),
        ]
      : verifierPrompt;

  const timeout = createTimeoutAbort(REFINEMENT_TIMEOUT_MS, `${selectedModel} refinement`);
  const startedAt = performance.now();
  try {
    const interaction = await ai.interactions.create(
      {
        model: selectedModel,
        input: verifierInput,
        generation_config: {
          thinking_level: decisionPlan.thinking_level.value === 'high' ? 'low' : 'minimal',
        },
        store: false,
      },
      { signal: timeout.signal },
    );
    const latencyMs = Math.round(performance.now() - startedAt);
    const refined = interaction.output_text?.trim();
    return {
      refinedText: refined && refined.length > 0 ? refined : draftReply,
      latencyMs,
    };
  } finally {
    timeout.cleanup();
  }
}

export async function generateChatReply(
  unprocessedChat: ChatMessage[],
  retrievedMemories: RetrievedMemoryMatch[],
  thinkingLevel: ThinkingLevel = 'low',
  selectedModel: ChatModelId = 'gemini-3.5-flash-lite',
  decisionPlan?: PreAnswerDecisionPlan,
  operatingRules?: string,
  webResearch?: WebResearchTrace,
): Promise<{
  text: string;
  modelUsed: AssistantModelLabel;
  thinkingSummary: string;
  decisionPlan?: PreAnswerDecisionPlan;
}> {
  const activeModel = normalizeChatModelId(selectedModel);
  const modelLabel = getModelDisplayLabel(activeModel);
  const targetLanguage = detectReplyLanguage(unprocessedChat);
  const effectiveThinking = decisionPlan?.thinking_level.value ?? thinkingLevel;
  const systemInstruction = buildChatSystemInstruction(
    retrievedMemories,
    decisionPlan,
    operatingRules,
    targetLanguage,
    webResearch,
  );

  const ai = getAiClient();
  const conversationInput = unprocessedChat.map((turn) => {
    const parts: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: ChatImageAttachment['mime_type'] }
    > = [];
    if (turn.attachments && turn.attachments.length > 0) {
      for (const att of turn.attachments) {
        parts.push({
          type: 'image',
          data: att.data,
          mime_type: att.mime_type,
        });
      }
    }
    const trimmed = turn.text.trim();
    if (trimmed) {
      parts.push({ type: 'text', text: trimmed });
    } else if (parts.length > 0) {
      parts.push({ type: 'text', text: 'Analyze the attached image.' });
    } else {
      parts.push({ type: 'text', text: turn.text });
    }
    return {
      type: turn.role === 'user' ? ('user_input' as const) : ('model_output' as const),
      content: parts,
    };
  });

  let draftText = '';
  let thinkingSummary = '';
  const timeout = createTimeoutAbort(CHAT_TIMEOUT_MS, `${activeModel} chat`);
  try {
    const interaction = await ai.interactions.create(
      {
        model: activeModel,
        input: conversationInput,
        system_instruction: systemInstruction,
        generation_config: {
          thinking_level: effectiveThinking,
          thinking_summaries: 'auto',
        },
        store: false,
      },
      {
        signal: timeout.signal,
      },
    );

    const text = interaction.output_text?.trim();
    if (!text) {
      throw new Error(`Empty response from ${activeModel}`);
    }
    draftText = text;
    thinkingSummary = extractThoughtSummary(interaction.steps);
  } finally {
    timeout.cleanup();
  }

  let finalText = draftText;
  let updatedPlan = decisionPlan;
  if (decisionPlan && shouldRunRefinementPass(decisionPlan)) {
    const lastUserTurn = [...unprocessedChat].reverse().find((m) => m.role === 'user');
    const { refinedText, latencyMs } = await runRefinementVerificationPass(
      lastUserTurn ? formatMessageTextForModel(lastUserTurn) : '',
      draftText,
      decisionPlan,
      retrievedMemories,
      operatingRules,
      targetLanguage,
      activeModel,
      lastUserTurn?.attachments,
      webResearch,
    );
    finalText = refinedText;
    updatedPlan = {
      ...decisionPlan,
      refinement_applied: true,
      refinement_latency_ms: latencyMs,
    };
  } else if (decisionPlan) {
    updatedPlan = {
      ...decisionPlan,
      refinement_applied: false,
    };
  }

  return {
    text: finalText,
    modelUsed: modelLabel,
    thinkingSummary,
    ...(updatedPlan ? { decisionPlan: updatedPlan } : {}),
  };
}

const REINTERPRETATION_SCHEMA = {
  type: 'object',
  properties: {
    operations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['add', 'replace', 'remove'] },
          id: { type: 'integer' },
          text: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
        },
        required: ['op'],
      },
    },
  },
  required: ['operations'],
} as const;

export async function runSemanticReinterpretation(
  memories: MemoryItem[],
  snapshotChat: ChatMessage[],
): Promise<ValidatedReinterpretationOperation[]> {
  const ai = getAiClient();

  const existingMemoriesText =
    memories.length > 0
      ? memories.map((m) => `[${m.id}] ${m.text}`).join('\n')
      : '(none yet)';

  const transcriptText = snapshotChat
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${formatMessageTextForModel(m)}`)
    .join('\n\n');

  const prompt = `You are the semantic memory reinterpretation engine for a personal AI assistant.
Review the EXISTING MEMORIES and the UNPROCESSED CONVERSATION below, and emit a mechanical diff of memory operations.

PHILOSOPHY & RULES:
1. Reinterpret IDEAS, not literal quotes: synthesize underlying meaning, intent, personality, preferences, projects, goals, workflows, constraints, and people rather than saving verbatim dialogue quotes.
2. Hit the "Sweet Spot": do NOT over-fragment trivial micro-details or noise, and do NOT erase meaningful project or personal ideas. Preserve what matters for future continuity.
3. Write each sentence as a standalone, information-dense flat sentence (~15-35 tokens), phrased in clear third-person or user-centric declarative form (e.g., "User is prototyping...").
4. Generate multiple concise lowercase keyword tags (3 to 15+ descriptive lowercase tags) on every "add" or "replace" operation.
5. Mechanical Diff Only — do NOT reprint unchanged memories, and do NOT output any "reason" or explanation fields:
   - "add": { "op": "add", "text": "...", "tags": [...] } for genuinely new durable ideas.
   - "replace": { "op": "replace", "id": <int>, "text": "...", "tags": [...] } when new conversation updates, corrects, or enriches an existing [id] into one holistic sentence.
   - "remove": { "op": "remove", "id": <int> } when an existing [id] is completely outdated, invalidated, or absorbed into a replaced sentence.
6. If the conversation was pure meaningless small talk (e.g., "hi", "test", "ok"), return {"operations": []}.

EXISTING MEMORIES:
${existingMemoriesText}

UNPROCESSED CONVERSATION:
${transcriptText}`;

  const timeout = createTimeoutAbort(
    REINTERPRETATION_TIMEOUT_MS,
    'gemini-3.5-flash-lite reinterpretation',
  );
  try {
    const interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: prompt,
        generation_config: { thinking_level: 'high' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: REINTERPRETATION_SCHEMA,
        },
      },
      {
        signal: timeout.signal,
        retries: { strategy: 'none' },
      },
    );

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      throw new Error('Empty JSON output from gemini-3.5-flash-lite reinterpretation');
    }

    let parsed: { operations?: unknown };
    try {
      parsed = JSON.parse(rawText);
    } catch {
      const match = rawText.match(/```json\s*([\s\S]*?)\s*```/) || rawText.match(/(\{[\s\S]*\})/);
      if (!match) {
        throw new Error('Malformed JSON from gemini-3.5-flash-lite reinterpretation');
      }
      parsed = JSON.parse(match[1]);
    }

    return validateReinterpretationOps(parsed.operations, memories);
  } finally {
    timeout.cleanup();
  }
}
