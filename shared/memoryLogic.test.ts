import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STT_ALLOWED_LANGUAGE_CODES,
  STT_MAX_RECONNECT_ATTEMPTS,
  STT_VOICE_RMS_THRESHOLD,
  applyReinterpretationCommit,
  buildDecisionInput,
  buildDecisionQuestionBatches,
  buildMemoryRoutingSummary,
  buildPreAnswerDecisionInput,
  buildPreAnswerDecisionQuestions,
  buildThinkingDecisionInput,
  buildThinkingDecisionQuestion,
  createInitialStore,
  decodeThinkingSummaryWithPlan,
  detectReplyLanguage,
  encodeThinkingSummaryWithPlan,
  extractUrlsFromText,
  filterAndRankMemories,
  formatMessageTextForModel,
  getModelDisplayLabel,
  getNextRetryDelayMs,
  getSttReconnectDelayMs,
  getTavilySearchConfigForPlan,
  isLikelyJunkWebImage,
  isSafeExternalUrl,
  mergeTranscriptUtterance,
  normalizeChatModelId,
  normalizeFontScale,
  normalizeOperatingRules,
  normalizeSteeringPreset,
  resolvePreAnswerDecisionPlan,
  resolveThinkingLevelFromDecision,
  sanitizeImageAttachments,
  sanitizeSttTranscriptText,
  sanitizeWebImages,
  sanitizeWebResearchTrace,
  sanitizeWebSources,
  selectRelevantWebImages,
  shouldAutoCompressOnIdle,
  shouldRunRefinementPass,
  shouldRunTavilyWebResearch,
  shouldSendActivityHeartbeat,
  validateReinterpretationOps,
} from './memoryLogic';
import type { ChatMessage, MemoryItem } from './types';

test('buildDecisionInput includes up to 6 recent turns and marks final user message', () => {
  const chat: ChatMessage[] = Array.from({ length: 8 }, (_, idx) => ({
    id: `m${idx}`,
    role: idx % 2 === 0 ? 'user' : 'assistant',
    text: `Turn ${idx}`,
    timestamp: '2026-12-16T00:00:00.000Z',
  }));
  chat.push({
    id: 'm_last',
    role: 'user',
    text: 'Latest question?',
    timestamp: '2026-12-16T00:01:00.000Z',
  });

  const input = buildDecisionInput(chat);
  assert.ok(!input.includes('Turn 0'));
  assert.ok(!input.includes('Turn 2'));
  assert.ok(input.includes('Turn 3'));
  assert.ok(input.includes('CURRENT USER MESSAGE:\nLatest question?'));
});

test('buildDecisionQuestionBatches splits >1000 questions and omits tags from Decision 2 instructions', () => {
  const memories: MemoryItem[] = Array.from({ length: 1005 }, (_, i) => ({
    id: i + 1,
    text: `Memory sentence ${i + 1}`,
    tags: ['secret_tag_should_not_appear'],
  }));

  const batches = buildDecisionQuestionBatches(memories);
  assert.equal(batches.length, 2);
  assert.equal(Object.keys(batches[0]).length, 1000);
  assert.equal(Object.keys(batches[1]).length, 6);
  assert.ok(batches[0].__full_profile_check__);
  assert.ok(batches[0].mem_1);
  assert.equal(batches[0].mem_1.instructions.includes('secret_tag_should_not_appear'), false);
});

test('filterAndRankMemories respects strict 70%, creative 45%, full profile, and capacity cap without clamping', () => {
  const memories: MemoryItem[] = [
    { id: 1, text: 'Exact match', tags: ['a'] },
    { id: 2, text: 'Creative match', tags: ['b'] },
    { id: 3, text: 'Unrelated', tags: ['c'] },
  ];
  const answers = {
    __full_profile_check__: { type: 'noul', noul: 0.1 },
    mem_1: { type: 'noul', noul: 1.0 },
    mem_2: { type: 'noul', noul: 0.45 },
    mem_3: { type: 'noul', noul: 0.2 },
  };

  const strict = filterAndRankMemories(memories, answers, 'strict', 100);
  assert.equal(strict.fullProfileTriggered, false);
  assert.equal(strict.retrieved.length, 1);
  assert.equal(strict.retrieved[0].id, 1);
  assert.equal(strict.retrieved[0].score, 1.0);

  const creative = filterAndRankMemories(memories, answers, 'creative', 100);
  assert.equal(creative.retrieved.length, 2);
  assert.deepEqual(
    creative.retrieved.map((r) => r.id),
    [1, 2],
  );

  const fullProfileAnswers = {
    ...answers,
    __full_profile_check__: { type: 'noul', noul: 0.72 },
  };
  const full = filterAndRankMemories(memories, fullProfileAnswers, 'strict', 100);
  assert.equal(full.fullProfileTriggered, true);
  assert.equal(full.fullProfileScore, 0.72);
  assert.equal(full.retrieved.length, 3);
  assert.deepEqual(
    full.retrieved.map((r) => r.id),
    [1, 2, 3],
  );
});

test('validateReinterpretationOps rejects unknown ids and empty text', () => {
  const existing: MemoryItem[] = [{ id: 1, text: 'Existing memory', tags: ['tag'] }];

  assert.throws(() => {
    validateReinterpretationOps([{ op: 'remove', id: 99 }], existing);
  }, /unknown memory id 99/);

  assert.throws(() => {
    validateReinterpretationOps([{ op: 'add', text: '   ', tags: [] }], existing);
  }, /text must be non-empty/);

  const valid = validateReinterpretationOps(
    [
      { op: 'replace', id: 1, text: 'Updated memory', tags: ['  Alpha ', 'alpha', 'Beta'] },
      { op: 'add', text: 'Brand new memory', tags: ['Gamma'] },
    ],
    existing,
  );
  assert.equal(valid.length, 2);
  assert.deepEqual(valid[0].tags, ['alpha', 'beta']);
});

test('applyReinterpretationCommit applies mechanical diff by ID and preserves mid-flight messages', () => {
  const initial = createInitialStore('2026-12-16T00:00:00.000Z');
  initial.next_memory_id = 4;
  initial.memories = [
    { id: 1, text: 'Old fact one', tags: ['one'] },
    { id: 2, text: 'Keep fact two', tags: ['two'] },
    { id: 3, text: 'Obsolete fact three', tags: ['three'] },
  ];
  initial.unprocessed_chat = [
    { id: 'u1', role: 'user', text: 'msg 1', timestamp: '2026-12-16T00:01:00.000Z' },
    { id: 'a1', role: 'assistant', text: 'reply 1', timestamp: '2026-12-16T00:01:05.000Z' },
    { id: 'u2', role: 'user', text: 'mid-flight message', timestamp: '2026-12-16T00:02:00.000Z' },
  ];

  const ops = validateReinterpretationOps(
    [
      { op: 'replace', id: 1, text: 'Refined fact one', tags: ['one', 'updated'] },
      { op: 'remove', id: 3 },
      { op: 'add', text: 'New insight four', tags: ['four'] },
    ],
    initial.memories,
  );

  const { nextStore, session } = applyReinterpretationCommit(
    initial,
    ops,
    2,
    '2026-12-16T00:02:10.000Z',
  );

  assert.equal(nextStore.next_memory_id, 5);
  assert.deepEqual(
    nextStore.memories.map((m) => m.id),
    [1, 2, 4],
  );
  assert.equal(nextStore.memories[0].text, 'Refined fact one');
  assert.equal(nextStore.unprocessed_chat.length, 1);
  assert.equal(nextStore.unprocessed_chat[0].text, 'mid-flight message');

  assert.ok(session);
  assert.equal(session.session_id, 1);
  assert.deepEqual(session.added, [{ id: 4, text: 'New insight four' }]);
  assert.deepEqual(session.changed, [
    { id: 1, old_text: 'Old fact one', new_text: 'Refined fact one' },
  ]);
  assert.deepEqual(session.removed, [{ id: 3, text: 'Obsolete fact three' }]);
});

test('applyReinterpretationCommit skips session creation when ops is empty but trims snapshot', () => {
  const initial = createInitialStore('2026-12-16T00:00:00.000Z');
  initial.unprocessed_chat = [
    { id: 'u1', role: 'user', text: 'hi', timestamp: '2026-12-16T00:01:00.000Z' },
  ];
  const { nextStore, session } = applyReinterpretationCommit(initial, [], 1);
  assert.equal(session, null);
  assert.equal(nextStore.sessions.length, 0);
  assert.equal(nextStore.unprocessed_chat.length, 0);
});

test('retry backoff, 1-hour idle compression, and activity heartbeat checks behave deterministically', () => {
  assert.equal(getNextRetryDelayMs(0), 5_000);
  assert.equal(getNextRetryDelayMs(1), 15_000);
  assert.equal(getNextRetryDelayMs(2), 30_000);
  assert.equal(getNextRetryDelayMs(3), 60_000);
  assert.equal(getNextRetryDelayMs(4), 120_000);
  assert.equal(getNextRetryDelayMs(10), 120_000);

  const store = createInitialStore('2026-12-16T00:00:00.000Z');
  assert.equal(shouldAutoCompressOnIdle(store, Date.parse('2026-12-16T02:00:00.000Z')), false);
  store.unprocessed_chat.push({
    id: 'u1',
    role: 'user',
    text: 'hello',
    timestamp: '2026-12-16T00:00:00.000Z',
  });
  assert.equal(shouldAutoCompressOnIdle(store, Date.parse('2026-12-16T00:59:59.000Z')), false);
  assert.equal(shouldAutoCompressOnIdle(store, Date.parse('2026-12-16T01:00:00.000Z')), true);

  assert.equal(shouldSendActivityHeartbeat(0, 10_000), true);
  assert.equal(shouldSendActivityHeartbeat(10_000, 20_000), false);
  assert.equal(shouldSendActivityHeartbeat(10_000, 25_000), true);
});

test('mergeTranscriptUtterance prevents repeated sentences and handles cumulative updates', () => {
  const s1 = 'خب این اولین آزمایش منه و اینکه قرار بود که یه مقداری با هم صحبت بکنیم.';
  const s2 = 'این شروع این گفتگوی ما میشه از این به بعد؟';

  // First final utterance
  const r1 = mergeTranscriptUtterance('', '', s1);
  assert.equal(r1.nextCommitted, s1);

  // Exact duplicate final emission for s1 -> must NOT repeat
  const r2 = mergeTranscriptUtterance(r1.nextCommitted, r1.nextLastUtterance, s1);
  assert.equal(r2.nextCommitted, s1);

  // Next distinct utterance s2 -> appended cleanly once
  const r3 = mergeTranscriptUtterance(r2.nextCommitted, r2.nextLastUtterance, s2);
  assert.equal(r3.nextCommitted, `${s1} ${s2}`);

  // Cumulative extension replaces partial utterance instead of duplicating
  const c1 = mergeTranscriptUtterance('', '', 'Hello this is');
  const c2 = mergeTranscriptUtterance(c1.nextCommitted, c1.nextLastUtterance, 'Hello this is a test.');
  assert.equal(c2.nextCommitted, 'Hello this is a test.');

  // Partial boundary word overlap merges smoothly
  const o1 = mergeTranscriptUtterance('We are testing live voice dictation today.', 'We are testing live voice dictation today.', 'live voice dictation today. Can you hear me?');
  assert.equal(o1.nextCommitted, 'We are testing live voice dictation today. Can you hear me?');

  // Regression: SMART mode adds internal period in Persian sentence
  const p1 = 'خب احساس می‌کنم که یک مشکلی از توی حافظه اسم من مرتضائه و ۲۵ سالمه.';
  const p2 = 'خب احساس می‌کنم که یک مشکلی از توی حافظه. اسم من مرتضائه و ۲۵ سالمه.';
  const pr1 = mergeTranscriptUtterance('', '', p1);
  const pr2 = mergeTranscriptUtterance(pr1.nextCommitted, pr1.nextLastUtterance, p2);
  assert.equal(pr2.nextCommitted, p2);

  // Regression: SMART mode adds ZWNJ across multi-sentence prefix
  const z1 = mergeTranscriptUtterance(
    '',
    '',
    'یه عکسی هم همینجا واست میفرستم.',
  );
  const z2 = mergeTranscriptUtterance(
    z1.nextCommitted,
    z1.nextLastUtterance,
    'یه عکسی هم همینجا واست می‌فرستم.',
  );
  assert.equal(z2.nextCommitted, 'یه عکسی هم همینجا واست می‌فرستم.');

  const m1 = mergeTranscriptUtterance(
    '',
    '',
    'خب مشخصه که افتادی روی فال بک خودت. طبیعیه. شارژ لپ‌تاپم روی ۱۶ درصده.',
  );
  const m2 = mergeTranscriptUtterance(
    m1.nextCommitted,
    m1.nextLastUtterance,
    'خب مشخصه که افتادی روی فال‌بک خودت. طبیعیه. شارژ لپ‌تاپم روی ۱۶ درصده. و خب یه مقدار در مورد خودم صحبت می‌کنم.',
  );
  assert.equal(
    m2.nextCommitted,
    'خب مشخصه که افتادی روی فال‌بک خودت. طبیعیه. شارژ لپ‌تاپم روی ۱۶ درصده. و خب یه مقدار در مورد خودم صحبت می‌کنم.',
  );
});


test('buildThinkingDecisionInput includes full active context window and resolves thinking levels', () => {
  const chat: ChatMessage[] = Array.from({ length: 10 }, (_, idx) => ({
    id: `m${idx}`,
    role: idx % 2 === 0 ? 'user' : 'assistant',
    text: `History turn ${idx}`,
    timestamp: '2026-12-16T00:00:00.000Z',
  }));
  chat.push({
    id: 'm_last',
    role: 'user',
    text: 'Analyze the tradeoffs in depth.',
    timestamp: '2026-12-16T00:02:00.000Z',
  });

  const input = buildThinkingDecisionInput(chat);
  assert.ok(input.includes('History turn 0'));
  assert.ok(input.includes('History turn 9'));
  assert.ok(input.includes('CURRENT USER MESSAGE:\nAnalyze the tradeoffs in depth.'));

  const q = buildThinkingDecisionQuestion();
  assert.equal(q.type, 'choice');
  assert.deepEqual(Object.keys(q.criteria).sort(), ['high', 'low', 'medium', 'minimal']);

  assert.equal(resolveThinkingLevelFromDecision({ type: 'choice', choice: 'minimal' }), 'minimal');
  assert.equal(resolveThinkingLevelFromDecision({ type: 'choice', choice: 'high' }), 'high');
  assert.equal(resolveThinkingLevelFromDecision({ type: 'choice', choice: 'invalid' }), 'low');
  assert.equal(resolveThinkingLevelFromDecision(undefined), 'low');
});

test('normalizeChatModelId supports gemini-3.5-flash-lite and gemini-helium with display labels', () => {
  assert.equal(normalizeChatModelId(undefined), 'gemini-3.5-flash-lite');
  assert.equal(normalizeChatModelId('gemini-helium'), 'gemini-helium');
  assert.equal(normalizeChatModelId('helium'), 'gemini-helium');
  assert.equal(normalizeChatModelId('z-ai/glm-5.3:free'), 'gemini-3.5-flash-lite');
  assert.equal(normalizeChatModelId('unknown-model'), 'gemini-3.5-flash-lite');
  assert.equal(getModelDisplayLabel('gemini-3.5-flash-lite'), 'Gemini 3.5 Flash-Lite');
  assert.equal(getModelDisplayLabel('gemini-helium'), 'Gemini Helium');
});

test('buildPreAnswerDecisionQuestions and resolvePreAnswerDecisionPlan support auto mode, 100/300/500 capacity, style, and stance', () => {
  const questions = buildPreAnswerDecisionQuestions();
  assert.deepEqual(Object.keys(questions.retrieval_capacity.criteria), [
    'cap_100',
    'cap_300',
    'cap_500',
  ]);
  assert.deepEqual(Object.keys(questions.retrieval_mode.criteria), ['strict', 'creative']);
  assert.deepEqual(Object.keys(questions.response_style.criteria), [
    'concise',
    'balanced',
    'structured',
  ]);
  assert.deepEqual(Object.keys(questions.response_stance.criteria), [
    'direct_answer',
    'clarify_first',
    'proactive_partner',
  ]);

  const plan = resolvePreAnswerDecisionPlan(
    {
      retrieval_mode: {
        type: 'choice',
        choice: 'creative',
        confidence: 0.84,
        probabilities: { strict: 0.16, creative: 0.84 },
      },
      retrieval_capacity: {
        type: 'choice',
        choice: 'cap_500',
        confidence: 0.67,
        probabilities: { cap_100: 0.11, cap_300: 0.22, cap_500: 0.67 },
      },
      thinking_level: {
        type: 'choice',
        choice: 'high',
        confidence: 0.79,
        probabilities: { minimal: 0.02, low: 0.06, medium: 0.13, high: 0.79 },
      },
      response_style: {
        type: 'choice',
        choice: 'structured',
        confidence: 0.75,
        probabilities: { concise: 0.05, balanced: 0.2, structured: 0.75 },
      },
      response_stance: {
        type: 'choice',
        choice: 'proactive_partner',
        confidence: 0.81,
        probabilities: { direct_answer: 0.14, clarify_first: 0.05, proactive_partner: 0.81 },
      },
    },
    118,
    0.24,
  );

  assert.equal(plan.retrieval_mode.value, 'creative');
  assert.equal(plan.retrieval_mode.confidence, 0.84);
  assert.equal(plan.retrieval_capacity.value, 500);
  assert.deepEqual(plan.retrieval_capacity.probabilities, {
    '100': 0.11,
    '300': 0.22,
    '500': 0.67,
  });
  assert.equal(plan.thinking_level.value, 'high');
  assert.equal(plan.response_style.value, 'structured');
  assert.equal(plan.response_stance.value, 'proactive_partner');
  assert.equal(plan.full_profile_score, 0.24);
  assert.equal(plan.decision_latency_ms, 118);

  const encoded = encodeThinkingSummaryWithPlan('Reasoned carefully about architecture.', plan);
  const decoded = decodeThinkingSummaryWithPlan(encoded);
  assert.equal(decoded.thinkingSummary, 'Reasoned carefully about architecture.');
  assert.deepEqual(decoded.decisionPlan, plan);
});

test('STT voice threshold and reconnect backoff schedule keep continuous recording resilient', () => {
  assert.ok(STT_VOICE_RMS_THRESHOLD > 0 && STT_VOICE_RMS_THRESHOLD <= 0.005);
  assert.equal(getSttReconnectDelayMs(0), 400);
  assert.equal(getSttReconnectDelayMs(1), 800);
  assert.equal(getSttReconnectDelayMs(2), 1600);
  assert.equal(getSttReconnectDelayMs(3), 3000);
  assert.equal(getSttReconnectDelayMs(4), 3000);
  assert.equal(getSttReconnectDelayMs(STT_MAX_RECONNECT_ATTEMPTS), null);
  assert.equal(getSttReconnectDelayMs(-1), null);
});

test('STT language config and transcript sanitizer allow only Persian and English', () => {
  assert.deepEqual([...STT_ALLOWED_LANGUAGE_CODES], ['fa-IR', 'en-US']);

  const mixedPersianEnglish = 'این پترن‌های Instagram واقعاً خوب کار می‌کنه! Testing 123.';
  assert.equal(sanitizeSttTranscriptText(mixedPersianEnglish), mixedPersianEnglish);

  const russianHallucination =
    'نمی‌دونم چی بگم. Мне Что-то робыть. انگار خوب نیست. интересно, а как нужно было бы с ним поганными';
  assert.equal(
    sanitizeSttTranscriptText(russianHallucination),
    'نمی‌دونم چی بگم. انگار خوب نیست.',
  );

  assert.equal(sanitizeSttTranscriptText('интересно, а как нужно было было'), '');
});

test('two-stage memory routing summary, steering input, rich dimensions, and refinement gate work deterministically', () => {
  const memories: MemoryItem[] = [
    { id: 1, text: 'User is studying phone hardware repair in Persian.', tags: ['hardware'] },
    { id: 2, text: 'User prefers concise direct feedback.', tags: ['style'] },
    { id: 3, text: 'User likes tea in the morning.', tags: ['personal'] },
  ];
  const rawAnswers = {
    __full_profile_check__: { type: 'noul', noul: 0.12 },
    mem_1: { type: 'noul', noul: 0.88 },
    mem_2: { type: 'noul', noul: 0.51 },
    mem_3: { type: 'noul', noul: 0.1 },
  };

  const summary = buildMemoryRoutingSummary(memories, rawAnswers);
  assert.equal(summary.totalMemories, 3);
  assert.equal(summary.strictCount, 1);
  assert.equal(summary.creativeCount, 2);
  assert.equal(summary.fullProfileScore, 0.12);
  assert.deepEqual(
    summary.topCandidates.map((c) => c.id),
    [1, 2],
  );

  const stageBInput = buildPreAnswerDecisionInput(
    [
      {
        id: 'u1',
        role: 'user',
        text: 'چطور اتصال کوتاه روی خط VCC_MAIN رو با منبع تغذیه پیدا کنم؟',
        timestamp: '2026-12-17T00:00:00.000Z',
      },
    ],
    summary,
    'Always include exact Diode Mode safety checks.',
    'workshop_study',
  );
  assert.ok(stageBInput.includes('MATCHED MEMORY SNAPSHOT FOR ROUTING:'));
  assert.ok(stageBInput.includes('Strong matches (>=70%): 1'));
  assert.ok(stageBInput.includes('Active steering preset: workshop_study'));
  assert.ok(stageBInput.includes('Always include exact Diode Mode safety checks.'));

  const questions = buildPreAnswerDecisionQuestions();
  assert.deepEqual(Object.keys(questions.deliverable_format.criteria), [
    'direct_explanation',
    'step_by_step_procedure',
    'diagnostic_tree',
    'tradeoff_comparison',
    'action_plan',
  ]);
  assert.deepEqual(Object.keys(questions.advisory_rigor.criteria), [
    'supportive',
    'objective_mentor',
    'strict_critic',
  ]);
  assert.deepEqual(Object.keys(questions.domain_focus.criteria), [
    'hardware_engineering',
    'business_execution',
    'personal_mindset',
    'general',
  ]);
  assert.equal(questions.needs_refinement_pass.type, 'noul');

  const hardwarePlan = resolvePreAnswerDecisionPlan(
    {
      retrieval_mode: { type: 'choice', choice: 'strict', confidence: 0.9 },
      retrieval_capacity: { type: 'choice', choice: 'cap_100', confidence: 0.85 },
      thinking_level: { type: 'choice', choice: 'minimal', confidence: 0.6 },
      response_style: { type: 'choice', choice: 'structured', confidence: 0.8 },
      response_stance: { type: 'choice', choice: 'proactive_partner', confidence: 0.77 },
      deliverable_format: { type: 'choice', choice: 'diagnostic_tree', confidence: 0.91 },
      advisory_rigor: { type: 'choice', choice: 'supportive', confidence: 0.52 },
      domain_focus: { type: 'choice', choice: 'general', confidence: 0.55 },
      needs_refinement_pass: { type: 'noul', noul: 0.74 },
    },
    140,
    0.12,
    { steeringPreset: 'workshop_study', hasCustomRules: true, memoryAwareRouting: true },
  );

  // workshop_study preset elevates minimal -> low, forces hardware_engineering + objective_mentor
  assert.equal(hardwarePlan.domain_focus?.value, 'hardware_engineering');
  assert.equal(hardwarePlan.advisory_rigor?.value, 'objective_mentor');
  assert.equal(hardwarePlan.thinking_level.value, 'low');
  assert.equal(hardwarePlan.deliverable_format?.value, 'diagnostic_tree');
  assert.equal(hardwarePlan.steering_preset_applied, 'workshop_study');
  assert.equal(hardwarePlan.has_custom_rules, true);
  assert.equal(hardwarePlan.memory_aware_routing, true);
  assert.equal(shouldRunRefinementPass(hardwarePlan), true);

  const casualPlan = resolvePreAnswerDecisionPlan(
    {
      retrieval_mode: { type: 'choice', choice: 'creative', confidence: 0.7 },
      retrieval_capacity: { type: 'choice', choice: 'cap_100', confidence: 0.9 },
      thinking_level: { type: 'choice', choice: 'minimal', confidence: 0.95 },
      response_style: { type: 'choice', choice: 'concise', confidence: 0.92 },
      response_stance: { type: 'choice', choice: 'direct_answer', confidence: 0.9 },
      deliverable_format: { type: 'choice', choice: 'direct_explanation', confidence: 0.88 },
      advisory_rigor: { type: 'choice', choice: 'supportive', confidence: 0.81 },
      domain_focus: { type: 'choice', choice: 'general', confidence: 0.91 },
      needs_refinement_pass: { type: 'noul', noul: 0.15 },
    },
    95,
  );
  assert.equal(shouldRunRefinementPass(casualPlan), false);

  assert.equal(normalizeSteeringPreset('strict_critic'), 'strict_critic');
  assert.equal(normalizeSteeringPreset('invalid'), 'auto');
  assert.equal(normalizeOperatingRules('  keep concise  '), 'keep concise');

  const longSummary = 'R'.repeat(14_000);
  const encoded = encodeThinkingSummaryWithPlan(longSummary, hardwarePlan);
  assert.ok(encoded.length < 15_500);
  const decoded = decodeThinkingSummaryWithPlan(encoded);
  assert.equal(decoded.thinkingSummary.length, 9500);
  assert.equal(decoded.decisionPlan?.deliverable_format?.value, 'diagnostic_tree');
});

test('detectReplyLanguage selects strictly Persian or English based on user turn', () => {
  assert.equal(
    detectReplyLanguage([{ id: '1', role: 'user', text: 'hi there', timestamp: '2026-12-17T00:00:00Z' }]),
    'English',
  );
  assert.equal(
    detectReplyLanguage([{ id: '1', role: 'user', text: 'سلام خوبی؟', timestamp: '2026-12-17T00:00:00Z' }]),
    'Persian',
  );
  assert.equal(
    detectReplyLanguage([
      { id: '1', role: 'user', text: 'خط VCC_MAIN شورت شده', timestamp: '2026-12-17T00:00:00Z' },
    ]),
    'Persian',
  );
  assert.equal(
    detectReplyLanguage([
      { id: '1', role: 'user', text: 'سلام', timestamp: '2026-12-17T00:00:00Z' },
      { id: '2', role: 'user', text: 'Please answer in English', timestamp: '2026-12-17T00:01:00Z' },
    ]),
    'English',
  );
  assert.equal(
    detectReplyLanguage([
      { id: '1', role: 'user', text: 'hi', timestamp: '2026-12-17T00:00:00Z' },
      { id: '2', role: 'user', text: 'answer in Persian please', timestamp: '2026-12-17T00:01:00Z' },
    ]),
    'Persian',
  );
});

test('normalizeFontScale clamps percentages safely and defaults to 100', () => {
  assert.equal(normalizeFontScale(undefined), 100);
  assert.equal(normalizeFontScale('bad'), 100);
  assert.equal(normalizeFontScale(50), 80);
  assert.equal(normalizeFontScale(114.6), 115);
  assert.equal(normalizeFontScale(220), 150);
  assert.equal(normalizeFontScale(120), 120);
});

test('sanitizeImageAttachments and formatMessageTextForModel handle valid/invalid payloads', () => {
  const validBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const cleaned = sanitizeImageAttachments([
    { id: 'a1', mime_type: 'image/png', data: `data:image/png;base64,${validBase64}`, name: 'board.png' },
    { id: 'bad1', mime_type: 'image/svg+xml', data: 'abc' },
    { id: 'bad2', mime_type: 'image/jpeg', data: 'not valid base64!!' },
  ]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].mime_type, 'image/png');
  assert.equal(cleaned[0].data, validBase64);
  assert.equal(cleaned[0].name, 'board.png');

  assert.equal(
    formatMessageTextForModel({ text: 'Check this short', attachments: cleaned }),
    'Check this short\n[1 image attached]',
  );
  assert.equal(
    formatMessageTextForModel({ text: '', attachments: [cleaned[0], { ...cleaned[0], id: 'a2' }] }),
    '[2 images attached]',
  );
});

test('web_research_depth and needs_web_images decisions enforce rigor upgrade and Tavily execution config', () => {
  const questions = buildPreAnswerDecisionQuestions();
  assert.deepEqual(Object.keys(questions.web_research_depth.criteria), [
    'none',
    'quick_check',
    'thorough_advanced',
    'deep_investigation',
  ]);
  assert.equal(questions.needs_web_images.type, 'noul');

  // Simple high-confidence quick_check with low thinking stays quick_check
  const quickPlan = resolvePreAnswerDecisionPlan(
    {
      thinking_level: { type: 'choice', choice: 'low', confidence: 0.9 },
      web_research_depth: {
        type: 'choice',
        choice: 'quick_check',
        confidence: 0.88,
        probabilities: { none: 0.05, quick_check: 0.88, thorough_advanced: 0.06, deep_investigation: 0.01 },
      },
      needs_web_images: { type: 'noul', noul: 0.12 },
    },
    80,
  );
  assert.equal(quickPlan.web_research_depth?.value, 'quick_check');
  assert.equal(quickPlan.web_research_upgraded, undefined);
  assert.equal(quickPlan.needs_web_images, false);
  const quickCfg = getTavilySearchConfigForPlan(quickPlan);
  assert.equal(quickCfg?.searchDepth, 'basic');
  assert.equal(quickCfg?.queryCount, 1);
  assert.equal(quickCfg?.includeRawContent, false);
  assert.equal(quickCfg?.includeImages, false);

  // Non-trivial question where model timidly picked quick_check upgrades to thorough_advanced
  const upgradedPlan = resolvePreAnswerDecisionPlan(
    {
      thinking_level: { type: 'choice', choice: 'medium', confidence: 0.8 },
      web_research_depth: {
        type: 'choice',
        choice: 'quick_check',
        confidence: 0.72,
        probabilities: { none: 0.05, quick_check: 0.72, thorough_advanced: 0.2, deep_investigation: 0.03 },
      },
      needs_web_images: { type: 'noul', noul: 0.78 },
    },
    95,
  );
  assert.equal(upgradedPlan.web_research_depth?.value, 'thorough_advanced');
  assert.equal(upgradedPlan.web_research_upgraded, true);
  assert.equal(upgradedPlan.needs_web_images, true);
  const thoroughCfg = getTavilySearchConfigForPlan(upgradedPlan);
  assert.equal(thoroughCfg?.searchDepth, 'advanced');
  assert.equal(thoroughCfg?.queryCount, 2);
  assert.equal(thoroughCfg?.includeRawContent, true);
  assert.equal(thoroughCfg?.includeImages, true);

  // Low-confidence quick_check with meaningful deeper probability also upgrades
  const lowConfUpgraded = resolvePreAnswerDecisionPlan(
    {
      thinking_level: { type: 'choice', choice: 'low', confidence: 0.7 },
      web_research_depth: {
        type: 'choice',
        choice: 'quick_check',
        confidence: 0.52,
        probabilities: { none: 0.08, quick_check: 0.52, thorough_advanced: 0.3, deep_investigation: 0.1 },
      },
    },
    90,
  );
  assert.equal(lowConfUpgraded.web_research_depth?.value, 'thorough_advanced');
  assert.equal(lowConfUpgraded.web_research_upgraded, true);

  // Deep investigation uses 3 advanced queries with raw extraction
  const deepPlan = resolvePreAnswerDecisionPlan(
    {
      thinking_level: { type: 'choice', choice: 'high', confidence: 0.9 },
      web_research_depth: { type: 'choice', choice: 'deep_investigation', confidence: 0.85 },
      needs_web_images: { type: 'noul', noul: 0.62 },
    },
    110,
  );
  const deepCfg = getTavilySearchConfigForPlan(deepPlan);
  assert.equal(deepCfg?.searchDepth, 'advanced');
  assert.equal(deepCfg?.queryCount, 3);
  assert.equal(deepCfg?.includeRawContent, true);
  assert.equal(deepCfg?.includeImages, true);

  // Offline images-only still triggers Tavily specifically for images
  const imagesOnlyPlan = resolvePreAnswerDecisionPlan(
    {
      web_research_depth: { type: 'choice', choice: 'none', confidence: 0.88 },
      needs_web_images: { type: 'noul', noul: 0.9 },
    },
    70,
  );
  assert.equal(shouldRunTavilyWebResearch(imagesOnlyPlan), true);
  const imgCfg = getTavilySearchConfigForPlan(imagesOnlyPlan);
  assert.equal(imgCfg?.depth, 'none');
  assert.equal(imgCfg?.includeImages, true);

  // Offline text-only skips Tavily completely
  const offlinePlan = resolvePreAnswerDecisionPlan(
    {
      web_research_depth: { type: 'choice', choice: 'none', confidence: 0.95 },
      needs_web_images: { type: 'noul', noul: 0.05 },
    },
    65,
  );
  assert.equal(shouldRunTavilyWebResearch(offlinePlan), false);
  assert.equal(getTavilySearchConfigForPlan(offlinePlan), null);

  // Encode/decode keeps new web decision fields intact
  const encoded = encodeThinkingSummaryWithPlan('Verified sources.', upgradedPlan);
  const decoded = decodeThinkingSummaryWithPlan(encoded);
  assert.equal(decoded.decisionPlan?.web_research_depth?.value, 'thorough_advanced');
  assert.equal(decoded.decisionPlan?.web_research_upgraded, true);
  assert.equal(decoded.decisionPlan?.needs_web_images, true);
});

test('isSafeExternalUrl and Tavily payload sanitizers block unsafe schemes and private hosts', () => {
  assert.equal(isSafeExternalUrl('https://example.com/photo.jpg'), 'https://example.com/photo.jpg');
  assert.equal(isSafeExternalUrl('javascript:alert(1)'), null);
  assert.equal(isSafeExternalUrl('data:image/png;base64,abc'), null);
  assert.equal(isSafeExternalUrl('http://localhost:3000/secret'), null);
  assert.equal(isSafeExternalUrl('http://127.0.0.1/admin'), null);
  assert.equal(isSafeExternalUrl('http://169.254.169.254/latest/meta-data/'), null);
  assert.equal(isSafeExternalUrl('http://192.168.1.1/config'), null);
  assert.equal(isSafeExternalUrl('https://user:pass@example.com/a'), null);

  const sources = sanitizeWebSources([
    { title: 'Valid', url: 'https://www.apple.com/iphone', snippet: 'Specs', score: 0.92 },
    { title: 'Dup', url: 'https://www.apple.com/iphone', snippet: 'Dup', score: 0.5 },
    { title: 'Bad', url: 'javascript:void(0)', snippet: 'Evil', score: 1 },
  ]);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].domain, 'apple.com');

  const images = sanitizeWebImages([
    { url: 'https://cdn.example.com/a.png', description: 'Board diagram', source_url: 'https://example.com/guide' },
    { url: 'http://10.0.0.5/internal.png', description: 'Blocked' },
  ]);
  assert.equal(images.length, 1);
  assert.equal(images[0].description, 'Board diagram');

  const trace = sanitizeWebResearchTrace({
    status: 'completed',
    depth: 'thorough_advanced',
    needs_images: true,
    queries: ['iPhone 16 PMIC pinout', ''],
    sources,
    images,
    latency_ms: 412.7,
  });
  assert.equal(trace?.status, 'completed');
  assert.equal(trace?.latency_ms, 413);
  assert.equal(trace?.queries.length, 1);
});

test('isLikelyJunkWebImage and selectRelevantWebImages block logos, avatars, SVGs, and low-relevance images', () => {
  assert.equal(
    isLikelyJunkWebImage('https://huggingface.co/front/assets/logo.svg', "Hugging Face's logo", 'cute cat photo'),
    true,
  );
  assert.equal(
    isLikelyJunkWebImage('https://tavily.com/team/rotem.jpg', 'Author headshot', 'cute cat photo'),
    true,
  );
  assert.equal(
    isLikelyJunkWebImage('https://blog.tavily.com/og-image.png', 'Tavily Blog', 'cute cat photo'),
    true,
  );
  assert.equal(
    isLikelyJunkWebImage('https://site.com/favicon.ico', 'Cat site', 'cute cat photo'),
    true,
  );
  assert.equal(
    isLikelyJunkWebImage('https://cdn.example.com/icon.png?w=32&h=32', 'Cat', 'cute cat photo'),
    true,
  );
  assert.equal(
    isLikelyJunkWebImage('https://images.unsplash.com/photo-orange-tabby-cat.jpg', 'Orange tabby cat on windowsill', 'cute cat photo'),
    false,
  );
  // Explicit logo queries allow logo assets
  assert.equal(
    isLikelyJunkWebImage('https://cdn.example.com/apple-logo.svg', 'Apple logo', 'Apple company logo'),
    false,
  );

  const selected = selectRelevantWebImages([
    {
      item: { url: 'https://tavily.com/brand.png', description: 'Tavily' },
      relevanceScore: 0.02,
      fromImageQuery: false,
    },
    {
      item: { url: 'https://images.unsplash.com/cat-1.jpg', description: 'Orange tabby cat' },
      relevanceScore: 0.96,
      fromImageQuery: true,
    },
    {
      item: { url: 'https://commons.wikimedia.org/cat-2.jpg', description: 'British Shorthair cat' },
      relevanceScore: 0.94,
      fromImageQuery: false,
    },
    {
      item: { url: 'https://example.com/ambiguous.jpg', description: 'Cat meme maybe' },
      relevanceScore: 0.55,
      fromImageQuery: true,
    },
  ]);

  assert.equal(selected.length, 2);
  assert.equal(selected[0].url, 'https://images.unsplash.com/cat-1.jpg');
  assert.equal(selected[1].url, 'https://commons.wikimedia.org/cat-2.jpg');
});

test('extractUrlsFromText extracts deduplicated safe http(s) URLs and blocks private/unsafe links', () => {
  const mixed = [
    'اینو می‌تونی بخونی؟ https://www.theguardian.com/us-news/2026/dec/18/howard-lutnick-senate-testimony-analysis؟',
    'Duplicate: https://www.theguardian.com/us-news/2026/dec/18/howard-lutnick-senate-testimony-analysis.',
    'Blocked: http://127.0.0.1:3000/secret http://169.254.169.254/latest/meta-data/ javascript:alert(1)',
    'Second: https://example.com/article-two,',
    'Third: https://news.example.org/three)',
    'Fourth (over cap): https://overflow.example.net/four',
  ].join('\n');

  const urls = extractUrlsFromText(mixed);
  assert.deepEqual(urls, [
    'https://www.theguardian.com/us-news/2026/dec/18/howard-lutnick-senate-testimony-analysis',
    'https://example.com/article-two',
    'https://news.example.org/three',
  ]);
  assert.deepEqual(extractUrlsFromText('No links here at all'), []);

  // Invisible BiDi / zero-width chars and glued Persian text must never corrupt the URL
  assert.deepEqual(
    extractUrlsFromText(
      'https://www.theguardian.com/music/2026/dec/18/tinashe-popstar-guardian-no1-album-of-the-year-interview\u200f\u200cببخشید',
    ),
    [
      'https://www.theguardian.com/music/2026/dec/18/tinashe-popstar-guardian-no1-album-of-the-year-interview',
    ],
  );
});

