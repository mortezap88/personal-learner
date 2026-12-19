import React, { useEffect, useRef, useState } from 'react';
import {
  Brain,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { isSafeExternalUrl } from '../../shared/memoryLogic';
import type {
  AdvisoryRigor,
  ChatImageAttachment,
  ChatMessage,
  DecisionChoiceTrace,
  DeliverableFormat,
  DomainFocus,
  PreAnswerDecisionPlan,
  ResponseStance,
  ResponseStyle,
  SteeringPreset,
  ThinkingLevel,
  WebImageItem,
  WebResearchDepth,
} from '../../shared/types';

interface ChatThreadProps {
  messages: ChatMessage[];
  isSending: boolean;
  memoryCount: number;
  memoryTagsById?: Record<number, string>;
  errorMessage: string | null;
  hideUserMessages?: boolean;
  hideThoughts?: boolean;
  onOpenMemory?: () => void;
}

const THINKING_LEVEL_CONFIG: Record<
  ThinkingLevel,
  { label: string; badgeClass: string }
> = {
  minimal: {
    label: 'Minimal',
    badgeClass: 'bg-slate-200/75 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  },
  low: {
    label: 'Low',
    badgeClass: 'bg-sky-100/85 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300',
  },
  medium: {
    label: 'Medium',
    badgeClass: 'bg-blue-100/85 text-blue-800 dark:bg-blue-950/70 dark:text-blue-300',
  },
  high: {
    label: 'High',
    badgeClass: 'bg-indigo-100/90 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300',
  },
};

const STYLE_LABELS: Record<ResponseStyle, string> = {
  concise: 'Concise',
  balanced: 'Balanced',
  structured: 'Structured',
};

const STANCE_LABELS: Record<ResponseStance, string> = {
  direct_answer: 'Direct Answer',
  clarify_first: 'Clarify First',
  proactive_partner: 'Proactive Partner',
};

const FORMAT_LABELS: Record<DeliverableFormat, string> = {
  direct_explanation: 'Direct Explanation',
  step_by_step_procedure: 'Step-by-Step Procedure',
  diagnostic_tree: 'Diagnostic Tree',
  tradeoff_comparison: 'Trade-off Comparison',
  action_plan: 'Action Plan',
};

const RIGOR_LABELS: Record<AdvisoryRigor, string> = {
  supportive: 'Supportive',
  objective_mentor: 'Objective Mentor',
  strict_critic: 'Strict Critic',
};

const DOMAIN_LABELS: Record<DomainFocus, string> = {
  hardware_engineering: 'Hardware Repair',
  business_execution: 'Business',
  personal_mindset: 'Personal',
  general: 'General',
};

const STEERING_PRESET_LABELS: Record<SteeringPreset, string> = {
  auto: 'Auto',
  workshop_study: 'Workshop Study',
  strict_critic: 'Strict Critic',
  concise_executive: 'Concise Executive',
  supportive: 'Supportive',
};

const WEB_DEPTH_LABELS: Record<WebResearchDepth, string> = {
  none: 'None (Offline)',
  quick_check: 'Quick Check',
  thorough_advanced: 'Thorough Research',
  deep_investigation: 'Deep Investigation',
};

const OPTION_DISPLAY_LABELS: Record<string, string> = {
  strict: 'Strict 70%+',
  creative: 'Creative 45%+',
  '100': 'Cap 100',
  '300': 'Cap 300',
  '500': 'Cap 500',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  concise: 'Concise',
  balanced: 'Balanced',
  structured: 'Structured',
  direct_answer: 'Direct',
  clarify_first: 'Clarify',
  proactive_partner: 'Proactive',
  direct_explanation: 'Explain',
  step_by_step_procedure: 'Procedure',
  diagnostic_tree: 'Diagnostic Tree',
  tradeoff_comparison: 'Trade-offs',
  action_plan: 'Action Plan',
  supportive: 'Supportive',
  objective_mentor: 'Mentor',
  strict_critic: 'Strict Critic',
  hardware_engineering: 'Hardware',
  business_execution: 'Business',
  personal_mindset: 'Personal',
  general: 'General',
  none: 'None',
  quick_check: 'Quick',
  thorough_advanced: 'Thorough',
  deep_investigation: 'Deep',
};

function formatConfidencePct(val: number): string {
  return `${Math.round(Math.max(0, Math.min(1, val)) * 100)}%`;
}

function buildProbabilityEntries(
  trace: DecisionChoiceTrace<string | number>,
  orderedKeys: string[],
): Array<{ key: string; label: string; pct: number; selected: boolean }> {
  const keys = orderedKeys.filter((k) => k in trace.probabilities);
  const extraKeys = Object.keys(trace.probabilities).filter((k) => !keys.includes(k));
  const allKeys = [...keys, ...extraKeys];
  if (allKeys.length === 0) {
    return [
      {
        key: String(trace.value),
        label: OPTION_DISPLAY_LABELS[String(trace.value)] ?? String(trace.value),
        pct: Math.round(trace.confidence * 100),
        selected: true,
      },
    ];
  }
  return allKeys.map((k) => ({
    key: k,
    label: OPTION_DISPLAY_LABELS[k] ?? k,
    pct: Math.round((trace.probabilities[k] ?? 0) * 100),
    selected: String(trace.value) === k,
  }));
}

interface DecisionRowSpec {
  id: string;
  label: string;
  rationale: string;
  selectedLabel: string;
  trace: DecisionChoiceTrace<string | number>;
  orderedKeys: string[];
}

const AssistantBanner: React.FC<{
  message: ChatMessage;
  memoryTagsById?: Record<number, string>;
  onOpenMemory?: () => void;
}> = ({ message, memoryTagsById = {}, onOpenMemory }) => {
  const meta = message.metadata;
  const [expanded, setExpanded] = useState(false);

  if (!meta) return null;

  const plan: PreAnswerDecisionPlan | undefined = meta.decision_plan;
  const thinkingLevel: ThinkingLevel = plan?.thinking_level.value ?? meta.thinking_level ?? 'low';
  const levelUi = THINKING_LEVEL_CONFIG[thinkingLevel];
  const modeValue = plan?.retrieval_mode.value ?? meta.mode;
  const modeShort = modeValue === 'strict' ? 'Strict 70%+' : 'Creative 45%+';
  const capacityValue = plan?.retrieval_capacity.value ?? meta.retrieval_capacity;
  const styleValue: ResponseStyle = plan?.response_style.value ?? 'balanced';
  const stanceValue: ResponseStance = plan?.response_stance.value ?? 'direct_answer';
  const count = meta.retrieved_memories.length;
  const hasThinkingSummary = Boolean(meta.thinking_summary && meta.thinking_summary.trim().length > 0);
  const routingLatency = plan?.decision_latency_ms ?? meta.thinking_decision_latency_ms;

  const decisionRows: DecisionRowSpec[] = plan
    ? [
        ...(plan.domain_focus
          ? [
              {
                id: 'domain_focus',
                label: 'Domain Focus',
                rationale: 'Subject area detected for terminology & technical depth',
                selectedLabel: DOMAIN_LABELS[plan.domain_focus.value],
                trace: plan.domain_focus,
                orderedKeys: [
                  'hardware_engineering',
                  'business_execution',
                  'personal_mindset',
                  'general',
                ],
              },
            ]
          : []),
        ...(plan.deliverable_format
          ? [
              {
                id: 'deliverable_format',
                label: 'Deliverable Format',
                rationale: 'Best answer structure for this prompt',
                selectedLabel: FORMAT_LABELS[plan.deliverable_format.value],
                trace: plan.deliverable_format,
                orderedKeys: [
                  'direct_explanation',
                  'step_by_step_procedure',
                  'diagnostic_tree',
                  'tradeoff_comparison',
                  'action_plan',
                ],
              },
            ]
          : []),
        ...(plan.advisory_rigor
          ? [
              {
                id: 'advisory_rigor',
                label: 'Advisory Rigor',
                rationale: 'Analytical tone & critique intensity',
                selectedLabel: RIGOR_LABELS[plan.advisory_rigor.value],
                trace: plan.advisory_rigor,
                orderedKeys: ['supportive', 'objective_mentor', 'strict_critic'],
              },
            ]
          : []),
        {
          id: 'retrieval_mode',
          label: 'Retrieval Mode',
          rationale: 'Similarity threshold gate before memory filtering',
          selectedLabel: modeValue === 'strict' ? 'Strict Mode (70%+)' : 'Creative Mode (45%+)',
          trace: plan.retrieval_mode,
          orderedKeys: ['strict', 'creative'],
        },
        {
          id: 'retrieval_capacity',
          label: 'Retrieval Capacity',
          rationale: 'Max top-ranked memories injected into context',
          selectedLabel: `${plan.retrieval_capacity.value} items`,
          trace: plan.retrieval_capacity,
          orderedKeys: ['100', '300', '500'],
        },
        {
          id: 'thinking_level',
          label: 'Thinking Depth',
          rationale: 'Reasoning budget allocated to the reply model',
          selectedLabel: `${THINKING_LEVEL_CONFIG[plan.thinking_level.value].label} Thinking`,
          trace: plan.thinking_level,
          orderedKeys: ['minimal', 'low', 'medium', 'high'],
        },
        {
          id: 'response_style',
          label: 'Response Style',
          rationale: 'Target length and formatting structure',
          selectedLabel: STYLE_LABELS[plan.response_style.value],
          trace: plan.response_style,
          orderedKeys: ['concise', 'balanced', 'structured'],
        },
        {
          id: 'response_stance',
          label: 'Response Stance',
          rationale: 'Direct answer vs clarify ambiguity vs proactive partner',
          selectedLabel: STANCE_LABELS[plan.response_stance.value],
          trace: plan.response_stance,
          orderedKeys: ['direct_answer', 'clarify_first', 'proactive_partner'],
        },
        ...(plan.web_research_depth
          ? [
              {
                id: 'web_research_depth',
                label: 'Web Research Depth',
                rationale: plan.web_research_upgraded
                  ? 'Live Tavily search depth (upgraded from Quick to Thorough for rigor)'
                  : 'Whether live Tavily search is needed and how deeply to verify',
                selectedLabel: WEB_DEPTH_LABELS[plan.web_research_depth.value],
                trace: plan.web_research_depth,
                orderedKeys: ['none', 'quick_check', 'thorough_advanced', 'deep_investigation'],
              },
            ]
          : []),
      ]
    : [];
  const webResearch = meta.web_research;

  if (!expanded) {
    return (
      <div data-testid="assistant-shelves" className="mb-1.5">
        <button
          type="button"
          data-testid="preanswer-banner-toggle"
          onClick={() => setExpanded(true)}
          aria-expanded={false}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-300 dark:hover:border-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-100"
        >
          <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0 dark:text-slate-500" aria-hidden="true" />
          <Brain className="h-3.5 w-3.5 text-blue-600 shrink-0 dark:text-blue-400" aria-hidden="true" />
          <span>Thoughts</span>
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="assistant-shelves"
      className="mb-3 overflow-hidden rounded-xl border border-slate-200 bg-slate-50/90 text-xs text-slate-600 dark:border-slate-800 dark:bg-[#111827] dark:text-slate-300"
    >
      {/* Expanded Header */}
      <div data-testid="preanswer-banner-header" className="px-3.5 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            data-testid="preanswer-banner-toggle"
            onClick={() => setExpanded(false)}
            aria-expanded={true}
            className="inline-flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 text-left font-medium text-slate-800 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-blue-600 dark:text-slate-200 dark:hover:text-white"
          >
            <span className="inline-flex items-center gap-1.5">
              <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0 dark:text-slate-500" aria-hidden="true" />
              <Brain className="h-3.5 w-3.5 text-blue-600 shrink-0 dark:text-blue-400" aria-hidden="true" />
              <span className="font-semibold text-slate-900 dark:text-slate-50">Thoughts & Pre-Decisions</span>
            </span>
            <span
              className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${levelUi.badgeClass}`}
            >
              {levelUi.label}
            </span>
            <span className="font-medium text-slate-700 dark:text-slate-200">{modeShort}</span>
            <span className="font-mono text-[11px] text-slate-600 tabular-nums dark:text-slate-400">
              Cap {capacityValue}
            </span>
            <span className="font-mono text-[11px] text-slate-600 tabular-nums dark:text-slate-400">
              {count} {count === 1 ? 'memory' : 'memories'}
            </span>
            <span className="text-slate-600 dark:text-slate-300">
              {STYLE_LABELS[styleValue]} · {STANCE_LABELS[stanceValue]}
            </span>
            {plan?.refinement_applied && (
              <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                Refined
              </span>
            )}
            {webResearch && webResearch.status === 'completed' && (
              <span className="rounded-md bg-cyan-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300">
                Web: {WEB_DEPTH_LABELS[webResearch.depth]}
                {webResearch.sources.length > 0 ? ` · ${webResearch.sources.length}` : ''}
                {webResearch.images.length > 0 ? ` · ${webResearch.images.length} img` : ''}
              </span>
            )}
            {webResearch && webResearch.status === 'not_configured' && (
              <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                Tavily Key Needed
              </span>
            )}
          </button>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
            {typeof routingLatency === 'number' && <span>Route: {routingLatency} ms</span>}
            <span>Score: {meta.decision_latency_ms} ms</span>
            {webResearch && webResearch.latency_ms > 0 && (
              <span>Web: {webResearch.latency_ms} ms</span>
            )}
            {typeof plan?.refinement_latency_ms === 'number' && (
              <span>Verify: {plan.refinement_latency_ms} ms</span>
            )}
            <span className="font-sans font-medium text-slate-700 dark:text-slate-200">{meta.model_used}</span>
          </div>
        </div>
      </div>

      {/* Expanded Rich Pre-Decisions, Retrieved Memories, & Model Thinking */}
      {expanded && (
        <div
          data-testid="preanswer-banner-details"
          className="divide-y divide-slate-200/85 border-t border-slate-200 bg-white/85 dark:divide-slate-800 dark:border-slate-800 dark:bg-[#0d1320]"
        >
          {/* 1. Decision Model Proof Matrix */}
          <div className="px-3.5 py-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                <SlidersHorizontal className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Automatic Pre-Answer Decisions (Decision 2 Proof)</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                {plan?.memory_aware_routing && (
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                    Two-Stage Memory-Aware
                  </span>
                )}
                {(plan?.steering_preset_applied || plan?.has_custom_rules) && (
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                    Steering:{' '}
                    {plan?.steering_preset_applied
                      ? STEERING_PRESET_LABELS[plan.steering_preset_applied]
                      : 'Custom Rules'}
                  </span>
                )}
                <span>
                  Zero-token routing{typeof routingLatency === 'number' ? ` · ${routingLatency} ms` : ''}
                </span>
              </div>
            </div>

            {decisionRows.length > 0 ? (
              <div className="space-y-2.5">
                {decisionRows.map((row) => {
                  const probs = buildProbabilityEntries(row.trace, row.orderedKeys);
                  const confPct = Math.round(row.trace.confidence * 100);
                  return (
                    <div
                      key={row.id}
                      className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-[#111827]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-800 dark:text-slate-100">{row.label}</span>
                          <span className="ml-2 text-[11px] text-slate-500 dark:text-slate-400">{row.rationale}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-semibold text-slate-900 dark:text-slate-50">{row.selectedLabel}</span>
                          <span className="font-mono text-[11px] font-semibold text-blue-700 tabular-nums dark:text-blue-400">
                            {formatConfidencePct(row.trace.confidence)} conf
                          </span>
                        </div>
                      </div>

                      {(() => {
                        const bucket = Math.min(100, Math.max(5, Math.round(confPct / 5) * 5));
                        const widthMap: Record<number, string> = {
                          5: 'w-[5%]',
                          10: 'w-[10%]',
                          15: 'w-[15%]',
                          20: 'w-[20%]',
                          25: 'w-[25%]',
                          30: 'w-[30%]',
                          35: 'w-[35%]',
                          40: 'w-[40%]',
                          45: 'w-[45%]',
                          50: 'w-[50%]',
                          55: 'w-[55%]',
                          60: 'w-[60%]',
                          65: 'w-[65%]',
                          70: 'w-[70%]',
                          75: 'w-[75%]',
                          80: 'w-[80%]',
                          85: 'w-[85%]',
                          90: 'w-[90%]',
                          95: 'w-[95%]',
                          100: 'w-full',
                        };
                        return (
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                            <div
                              className={`h-full rounded-full bg-blue-600 transition-all dark:bg-blue-500 ${
                                widthMap[bucket] ?? 'w-1/2'
                              }`}
                            />
                          </div>
                        );
                      })()}

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums">
                        {probs.map((entry) => (
                          <span
                            key={entry.key}
                            className={
                              entry.selected
                                ? 'font-semibold text-slate-900 dark:text-slate-100'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {entry.label}: {entry.pct}%
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })}

                {typeof plan?.full_profile_score === 'number' && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 px-3 py-1.5 text-[11px] dark:border-slate-800 dark:bg-[#111827]">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Full-Profile Overview Gate (Threshold 70%)
                    </span>
                    <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      P(full_profile) = {Math.round(plan.full_profile_score * 100)}% ·{' '}
                      <strong className={meta.full_profile_triggered ? 'text-blue-700 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'}>
                        {meta.full_profile_triggered ? 'Triggered (all up to cap)' : 'Not triggered'}
                      </strong>
                    </span>
                  </div>
                )}

                {typeof plan?.needs_web_images_score === 'number' && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 px-3 py-1.5 text-[11px] dark:border-slate-800 dark:bg-[#111827]">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Web Image Retrieval Gate (Threshold 55%)
                    </span>
                    <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      P(images) = {Math.round(plan.needs_web_images_score * 100)}% ·{' '}
                      <strong className={plan.needs_web_images ? 'text-cyan-700 dark:text-cyan-400' : 'text-slate-600 dark:text-slate-400'}>
                        {plan.needs_web_images ? 'Fetch via Tavily' : 'Text only'}
                      </strong>
                    </span>
                  </div>
                )}

                {typeof plan?.refinement_score === 'number' && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 px-3 py-1.5 text-[11px] dark:border-slate-800 dark:bg-[#111827]">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Verification & Refinement Gate (Threshold 62%)
                    </span>
                    <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      P(refine) = {Math.round(plan.refinement_score * 100)}% ·{' '}
                      <strong className={plan.refinement_applied ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-400'}>
                        {plan.refinement_applied
                          ? `Verified (${plan.refinement_latency_ms ?? 0} ms)`
                          : 'Single-pass (not needed)'}
                      </strong>
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Mode: {modeShort} · Capacity: {capacityValue} · Thinking: {levelUi.label}
              </p>
            )}
          </div>

          {/* 2. Retrieved Memory Evidence */}
          <div data-testid="retrieved-memory-footer" className="px-3.5 py-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                <Database className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                <span>Retrieved Memory ({count} matched)</span>
              </div>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                {modeShort} · Top {capacityValue} · {meta.decision_latency_ms} ms
              </span>
            </div>

            {count === 0 ? (
              <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                0 memories met the {modeValue === 'strict' ? '70%' : '45%'} threshold.
              </p>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap gap-1.5">
                  {meta.retrieved_memories.map((mem) => (
                    <button
                      key={mem.id}
                      type="button"
                      title={mem.text}
                      onClick={() => onOpenMemory?.()}
                      className="cursor-pointer rounded-full border border-[#dbeafe] bg-[#eff6ff] px-[9px] py-[3px] text-[11px] font-medium text-[#2563eb] transition-colors hover:bg-[#dbeafe] focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-blue-800/70 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/60"
                    >
                      {memoryTagsById[mem.id] ?? `Memory #${mem.id}`} · {Math.round(mem.score * 100)}%
                    </button>
                  ))}
                </div>
                <ul className="space-y-1.5">
                  {meta.retrieved_memories.map((mem) => {
                    const pct = Math.round(mem.score * 100);
                    return (
                      <li key={mem.id} className="flex items-baseline gap-2 leading-relaxed">
                        <span className="font-mono text-[11px] font-semibold text-blue-700 tabular-nums shrink-0 dark:text-blue-400">
                          {pct}%
                        </span>
                        <span className="text-slate-400 shrink-0 dark:text-slate-600" aria-hidden="true">
                          —
                        </span>
                        <span className="text-slate-700 dark:text-slate-300">&ldquo;{mem.text}&rdquo;</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>

          {/* 3. Tavily Web Research & Image Scraper Proof */}
          {webResearch && webResearch.status !== 'skipped' && (
            <div data-testid="web-research-shelf" className="px-3.5 py-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                  <Globe className="h-3.5 w-3.5 text-cyan-600 dark:text-cyan-400" aria-hidden="true" />
                  <span>
                    Tavily Web Research ({WEB_DEPTH_LABELS[webResearch.depth]})
                  </span>
                </div>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                  {webResearch.sources.length} sources · {webResearch.images.length} images
                  {webResearch.latency_ms > 0 ? ` · ${webResearch.latency_ms} ms` : ''}
                </span>
              </div>

              {webResearch.queries.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {webResearch.queries.map((q, idx) => (
                    <span
                      key={idx}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10.5px] text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300"
                    >
                      {q}
                    </span>
                  ))}
                  {webResearch.image_query && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-cyan-200 bg-cyan-50/70 px-2 py-0.5 font-mono text-[10.5px] text-cyan-800 dark:border-cyan-800/70 dark:bg-cyan-950/50 dark:text-cyan-300">
                      <ImageIcon className="h-2.5 w-2.5" aria-hidden="true" />
                      {webResearch.image_query}
                    </span>
                  )}
                </div>
              )}

              {webResearch.error && (
                <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  {webResearch.error}
                </p>
              )}

              {webResearch.sources.length > 0 && (
                <ul className="space-y-1.5">
                  {webResearch.sources.map((src, idx) => {
                    const safeHref = isSafeExternalUrl(src.url);
                    if (!safeHref) return null;
                    return (
                      <li key={safeHref} className="flex items-baseline gap-2 leading-snug">
                        <span className="font-mono text-[10.5px] font-semibold text-cyan-700 tabular-nums shrink-0 dark:text-cyan-400">
                          [{idx + 1}]
                        </span>
                        <a
                          href={safeHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-baseline gap-1 font-medium text-slate-800 hover:text-blue-600 hover:underline dark:text-slate-200 dark:hover:text-blue-400"
                        >
                          <span>{src.title}</span>
                          <span className="font-mono text-[10.5px] font-normal text-slate-500 dark:text-slate-400">
                            ({src.domain} · {Math.round(src.score * 100)}%)
                          </span>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {/* 4. Model Reasoning Trace */}
          <div data-testid="thinking-shelf" className="px-3.5 py-3">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                <Brain className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                <span>Model Thinking Trace ({levelUi.label})</span>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">{meta.model_used}</span>
            </div>

            {hasThinkingSummary ? (
              <div className="space-y-2 text-[12px] leading-relaxed text-slate-600 whitespace-pre-wrap dark:text-slate-300">
                {meta.thinking_summary}
              </div>
            ) : (
              <p className="text-[12px] text-slate-500 dark:text-slate-400">
                {thinkingLevel === 'minimal'
                  ? 'Minimal thinking selected automatically — answered directly without extended reasoning.'
                  : `Completed at ${levelUi.label.toLowerCase()} thinking with no additional reasoning trace emitted.`}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

const PERSIAN_CHAR_GLOBAL = /[\u0600-\u06FF]/g;
const LATIN_CHAR_GLOBAL = /[A-Za-z]/g;

function getBlockDir(text: string): 'rtl' | 'ltr' {
  const persianCount = (text.match(PERSIAN_CHAR_GLOBAL) ?? []).length;
  if (persianCount === 0) return 'ltr';
  const latinCount = (text.match(LATIN_CHAR_GLOBAL) ?? []).length;
  return persianCount >= latinCount * 0.35 ? 'rtl' : 'ltr';
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens = text.split(/(\*\*[\s\S]+?\*\*|`[^`]+`|\*[^*\n]+?\*)/g);
  return tokens.map((tok, idx) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-950 dark:text-white">
          {renderInlineMarkdown(tok.slice(2, -2))}
        </strong>
      );
    }
    if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
      return (
        <em key={idx} className="italic">
          {tok.slice(1, -1)}
        </em>
      );
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={idx}
          dir="ltr"
          className="mx-0.5 inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[calc(12.5px*var(--app-font-scale,1))] text-slate-800 dark:bg-slate-800 dark:text-slate-200"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    return tok;
  });
}

type ProseSegment =
  | { kind: 'text'; lines: string[] }
  | { kind: 'ul'; lines: string[] }
  | { kind: 'ol'; lines: string[] }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'hr' };

function FormattedProse({ content }: { content: string }) {
  const blocks = content.split(/\n{2,}/);
  return (
    <div className="space-y-3 text-[calc(14px*var(--app-font-scale,1))] leading-[1.65] text-[#0f172a] dark:text-slate-100">
      {blocks.map((block, bIdx) => {
        const lines = block.split('\n').filter((l) => l.trim().length > 0);
        const segments: ProseSegment[] = [];

        for (const line of lines) {
          const trimmed = line.trim();
          const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
          if (/^([-*_])\1{2,}$/.test(trimmed)) {
            segments.push({ kind: 'hr' });
          } else if (headingMatch) {
            segments.push({
              kind: 'heading',
              level: headingMatch[1].length,
              text: headingMatch[2],
            });
          } else if (/^>\s*/.test(trimmed)) {
            const clean = trimmed.replace(/^>\s*/, '');
            if (!clean) continue;
            const prev = segments[segments.length - 1];
            if (prev?.kind === 'quote') prev.lines.push(clean);
            else segments.push({ kind: 'quote', lines: [clean] });
          } else if (/^\s*[-*•]\s+/.test(line)) {
            const clean = line.replace(/^\s*[-*•]\s+/, '');
            const prev = segments[segments.length - 1];
            if (prev?.kind === 'ul') prev.lines.push(clean);
            else segments.push({ kind: 'ul', lines: [clean] });
          } else if (/^\s*\d+[.)]\s+/.test(line)) {
            const clean = line.replace(/^\s*\d+[.)]\s+/, '');
            const prev = segments[segments.length - 1];
            if (prev?.kind === 'ol') prev.lines.push(clean);
            else segments.push({ kind: 'ol', lines: [clean] });
          } else {
            const prev = segments[segments.length - 1];
            if (prev?.kind === 'text') prev.lines.push(line);
            else segments.push({ kind: 'text', lines: [line] });
          }
        }

        return (
          <div key={bIdx} className="space-y-2">
            {segments.map((seg, sIdx) => {
              if (seg.kind === 'hr') {
                return <hr key={sIdx} className="my-2 border-slate-200/80 dark:border-slate-800" />;
              }
              if (seg.kind === 'heading') {
                const headingDir = getBlockDir(seg.text);
                const headingClass =
                  seg.level <= 2
                    ? 'pt-1 text-[calc(15.5px*var(--app-font-scale,1))] font-bold text-slate-950 dark:text-white'
                    : 'pt-0.5 text-[calc(14.5px*var(--app-font-scale,1))] font-semibold text-slate-900 dark:text-slate-100';
                return (
                  <h3 key={sIdx} dir={headingDir} className={headingClass}>
                    {renderInlineMarkdown(seg.text)}
                  </h3>
                );
              }
              if (seg.kind === 'quote') {
                const quoteText = seg.lines.join('\n');
                return (
                  <blockquote
                    key={sIdx}
                    dir={getBlockDir(quoteText)}
                    className="rounded-lg border-s-2 border-amber-400 bg-amber-50/55 px-3 py-2 text-[calc(13.5px*var(--app-font-scale,1))] text-slate-800 whitespace-pre-wrap dark:border-amber-500/80 dark:bg-amber-950/35 dark:text-amber-100"
                  >
                    {renderInlineMarkdown(quoteText)}
                  </blockquote>
                );
              }
              if (seg.kind === 'ul') {
                return (
                  <ul
                    key={sIdx}
                    dir={getBlockDir(seg.lines.join(' '))}
                    className="list-disc space-y-1.5 ps-5"
                  >
                    {seg.lines.map((line, lIdx) => (
                      <li key={lIdx} dir={getBlockDir(line)}>
                        {renderInlineMarkdown(line)}
                      </li>
                    ))}
                  </ul>
                );
              }
              if (seg.kind === 'ol') {
                return (
                  <ol
                    key={sIdx}
                    dir={getBlockDir(seg.lines.join(' '))}
                    className="list-decimal space-y-1.5 ps-5"
                  >
                    {seg.lines.map((line, lIdx) => (
                      <li key={lIdx} dir={getBlockDir(line)}>
                        {renderInlineMarkdown(line)}
                      </li>
                    ))}
                  </ol>
                );
              }
              const paragraphText = seg.lines.join('\n');
              return (
                <p
                  key={sIdx}
                  dir={getBlockDir(paragraphText)}
                  className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                >
                  {renderInlineMarkdown(paragraphText)}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

const HERO_WORDS = 'Personal Memory Assistant'.split(' ');
const HERO_CHAR_COUNT = HERO_WORDS.reduce((sum, w) => sum + w.length, 0);
const SHIMMER_COLORS = ['text-[#f43f5e]', 'text-[#10b981]', 'text-[#3b82f6]'] as const;

const HeroStage: React.FC<{ hidden: boolean; memoryCount: number }> = ({
  hidden,
  memoryCount,
}) => {
  const [tintedMap, setTintedMap] = useState<Record<number, string>>({});
  const activeTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const tintedSetRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const clearAllTimers = () => {
      for (const t of activeTimersRef.current) {
        clearTimeout(t);
      }
      activeTimersRef.current.clear();
    };

    if (hidden) {
      clearAllTimers();
      tintedSetRef.current.clear();
      setTintedMap({});
      return;
    }

    const scheduleTimer = (fn: () => void, ms: number) => {
      const id = setTimeout(() => {
        activeTimersRef.current.delete(id);
        fn();
      }, ms);
      activeTimersRef.current.add(id);
    };

    const pulseSoftLetter = () => {
      const idx = Math.floor(Math.random() * HERO_CHAR_COUNT);
      if (tintedSetRef.current.has(idx)) return;
      const colorClass = SHIMMER_COLORS[Math.floor(Math.random() * SHIMMER_COLORS.length)];
      tintedSetRef.current.add(idx);
      setTintedMap((prev) => ({ ...prev, [idx]: colorClass }));

      scheduleTimer(() => {
        setTintedMap((prev) => {
          if (!(idx in prev)) return prev;
          const next = { ...prev };
          delete next[idx];
          return next;
        });
        scheduleTimer(() => {
          tintedSetRef.current.delete(idx);
        }, 850);
      }, 950);
    };

    const initialTimer = setTimeout(pulseSoftLetter, 140);
    const intervalId = setInterval(pulseSoftLetter, 340);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(intervalId);
      clearAllTimers();
    };
  }, [hidden]);

  let runningIndex = 0;

  return (
    <main
      aria-hidden={hidden}
      className={`pointer-events-none fixed inset-0 z-[5] flex items-center justify-center px-6 pt-6 pb-16 transition-[opacity,transform] duration-300 ease-out ${
        hidden ? 'opacity-0 -translate-y-3 scale-[0.98]' : 'opacity-100 translate-y-0 scale-100'
      }`}
    >
      <div className="animate-hero-in max-w-[520px] px-3 text-center">
        <h1 className="text-[22.5px] font-semibold leading-[1.3] tracking-[-0.025em] text-[#0f172a] dark:text-slate-100">
          {HERO_WORDS.map((word, wIdx) => (
            <React.Fragment key={wIdx}>
              {wIdx > 0 && ' '}
              <span className="inline-block whitespace-nowrap">
                {Array.from(word).map((ch, cIdx) => {
                  const charIdx = runningIndex++;
                  const tintClass = tintedMap[charIdx] ?? 'text-[#0f172a] dark:text-slate-100';
                  return (
                    <span
                      key={cIdx}
                      className={`inline-block transition-colors duration-[850ms] ease-in-out ${tintClass}`}
                    >
                      {ch}
                    </span>
                  );
                })}
              </span>
            </React.Fragment>
          ))}
        </h1>
        <p className="mx-auto mt-2.5 max-w-[440px] text-[calc(14.5px*var(--app-font-scale,1))] font-normal leading-[1.58] text-[#64748b] text-balance dark:text-slate-400">
          {memoryCount > 0
            ? `${memoryCount} semantic ${
                memoryCount === 1 ? 'memory is' : 'memories are'
              } active and scored in real time on every message.`
            : 'Type or attach an image. Conversations are automatically reinterpreted into durable memory after 1 hour of inactivity or when you click Interpret Now.'}
        </p>
      </div>
    </main>
  );
};

interface LightboxState {
  src: string;
  alt: string;
  caption?: string;
  sourceUrl?: string;
}

const WebImageGallery: React.FC<{
  images: WebImageItem[];
  onPreview: (item: LightboxState) => void;
}> = ({ images, onPreview }) => {
  const [failedUrls, setFailedUrls] = useState<Set<string>>(() => new Set());
  const validImages = images.filter((img) => {
    const safeUrl = isSafeExternalUrl(img.url);
    return Boolean(safeUrl && !failedUrls.has(safeUrl));
  });

  if (validImages.length === 0) return null;

  const gridCols =
    validImages.length === 1
      ? 'grid-cols-1 max-w-sm'
      : validImages.length === 2
        ? 'grid-cols-2'
        : 'grid-cols-2 sm:grid-cols-3';

  return (
    <div
      data-testid="web-image-gallery"
      className={`mt-3 grid gap-2 ${gridCols}`}
    >
      {validImages.map((img) => {
        const safeSrc = isSafeExternalUrl(img.url);
        if (!safeSrc) return null;
        const safeSource = isSafeExternalUrl(img.source_url);
        const altText = img.description || 'Web reference image';
        return (
          <figure
            key={safeSrc}
            className="group overflow-hidden rounded-xl border border-slate-200/90 bg-slate-100 dark:border-slate-800 dark:bg-[#111827]"
          >
            <button
              type="button"
              onClick={() =>
                onPreview({
                  src: safeSrc,
                  alt: altText,
                  caption: img.description,
                  sourceUrl: safeSource ?? undefined,
                })
              }
              aria-label={`View image: ${altText}`}
              className="block w-full cursor-zoom-in overflow-hidden focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <img
                src={safeSrc}
                alt={altText}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => {
                  setFailedUrls((prev) => {
                    const next = new Set(prev);
                    next.add(safeSrc);
                    return next;
                  });
                }}
                className="aspect-[4/3] w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
              />
            </button>
            {img.description && (
              <figcaption className="line-clamp-2 px-2 py-1.5 text-[11px] leading-snug text-slate-600 dark:text-slate-400">
                {img.description}
              </figcaption>
            )}
          </figure>
        );
      })}
    </div>
  );
};

export const ChatThread: React.FC<ChatThreadProps> = ({
  messages,
  isSending,
  memoryCount,
  memoryTagsById = {},
  errorMessage,
  hideUserMessages = false,
  hideThoughts = false,
  onOpenMemory,
}) => {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const [lightboxImage, setLightboxImage] = useState<LightboxState | null>(null);
  const hasConversation = messages.length > 0 || isSending;
  const showStream = hasConversation || Boolean(errorMessage);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isSending]);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImage(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxImage]);

  return (
    <>
      <HeroStage hidden={hasConversation} memoryCount={memoryCount} />

      <div
        aria-live="polite"
        className={`fixed inset-0 z-10 overflow-y-auto ${showStream ? 'block' : 'hidden'}`}
      >
        <div className="mx-auto flex w-full max-w-[600px] flex-col gap-4 px-5 pt-[74px] pb-[128px] sm:pt-[52px]">
          {(() => {
            let renderedAssistantCount = 0;
            return messages.map((msg) => {
              if (msg.role === 'user') {
                if (hideUserMessages) return null;
              const hasAttachments = Boolean(msg.attachments && msg.attachments.length > 0);
              return (
                <div key={msg.id} className="animate-msg-in flex flex-col items-end gap-1.5">
                  {hasAttachments && (
                    <div
                      data-testid="message-attachments"
                      className="flex max-w-[84%] flex-wrap justify-end gap-1.5"
                    >
                      {msg.attachments!.map((att: ChatImageAttachment) => (
                        <button
                          key={att.id}
                          type="button"
                          onClick={() =>
                            setLightboxImage({
                              src: `data:${att.mime_type};base64,${att.data}`,
                              alt: att.name || 'Attached image',
                              caption: att.name,
                            })
                          }
                          aria-label={`View ${att.name || 'attached image'}`}
                          className="cursor-zoom-in overflow-hidden rounded-xl border border-slate-200 bg-slate-100 transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-slate-700 dark:bg-slate-800"
                        >
                          <img
                            src={`data:${att.mime_type};base64,${att.data}`}
                            alt={att.name || 'Attached image'}
                            className="max-h-52 max-w-[240px] object-cover"
                          />
                        </button>
                      ))}
                    </div>
                  )}
                  {msg.text.trim().length > 0 && (
                    <div className="max-w-[84%] min-w-0 overflow-hidden rounded-[15px] rounded-br-[4px] bg-[#0f172a] px-[15px] py-[10px] text-[calc(14px*var(--app-font-scale,1))] leading-[1.55] text-white dark:border dark:border-slate-700/70 dark:bg-slate-800 dark:text-slate-100">
                      {msg.text.split(/\r?\n/).map((line, lIdx) =>
                        line.length === 0 ? (
                          <div key={lIdx} className="h-[0.65em]" aria-hidden="true" />
                        ) : (
                          <div
                            key={lIdx}
                            dir={getBlockDir(line)}
                            className="break-words [overflow-wrap:anywhere]"
                          >
                            {line}
                          </div>
                        ),
                      )}
                    </div>
                  )}
                </div>
              );
            }

              const webResearch = msg.metadata?.web_research;
              const showReplyDivider = hideUserMessages && renderedAssistantCount > 0;
              renderedAssistantCount += 1;
              return (
                <React.Fragment key={msg.id}>
                  {showReplyDivider && (
                    <hr
                      data-testid="assistant-reply-divider"
                      className="my-1 w-full border-0 border-t border-slate-200/90 dark:border-slate-800"
                    />
                  )}
                  <div className="animate-msg-in flex flex-col items-start gap-1.5">
                    <div className="w-full">
                      {!hideThoughts && (
                        <AssistantBanner
                          message={msg}
                          memoryTagsById={memoryTagsById}
                          onOpenMemory={onOpenMemory}
                        />
                      )}
                      {webResearch?.status === 'not_configured' && (
                        <p
                          data-testid="tavily-missing-notice"
                          className="mb-2 inline-flex items-center gap-1.5 rounded-lg border border-amber-200/80 bg-amber-50/80 px-2.5 py-1 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200"
                        >
                          <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>
                            Live web search & image scraping requested — add TAVILY_API_KEY in Secrets to enable.
                          </span>
                        </p>
                      )}
                      <div className="pt-0.5">
                        <FormattedProse content={msg.text} />
                      </div>
                      {webResearch?.images && webResearch.images.length > 0 && (
                        <WebImageGallery images={webResearch.images} onPreview={setLightboxImage} />
                      )}
                    </div>
                  </div>
                </React.Fragment>
              );
            });
          })()}

          {isSending && (
            <div className="animate-msg-in flex flex-col items-start gap-1.5" role="status">
              <div
                aria-label="Evaluating pre-decisions and generating reply"
                className="inline-flex gap-1.5 py-1.5"
              >
                <span className="typing-dot h-[6px] w-[6px] rounded-full bg-[#94a3b8] dark:bg-slate-500" />
                <span className="typing-dot h-[6px] w-[6px] rounded-full bg-[#94a3b8] [animation-delay:0.15s] dark:bg-slate-500" />
                <span className="typing-dot h-[6px] w-[6px] rounded-full bg-[#94a3b8] [animation-delay:0.3s] dark:bg-slate-500" />
              </div>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700 dark:border-red-900/70 dark:bg-red-950/50 dark:text-red-200"
            >
              {errorMessage}
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-3 bg-black/85 p-4 backdrop-blur-xs"
        >
          <button
            type="button"
            onClick={() => setLightboxImage(null)}
            aria-label="Close image preview"
            className="absolute right-4 top-4 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-white"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
          <img
            src={lightboxImage.src}
            alt={lightboxImage.alt}
            referrerPolicy="no-referrer"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[82vh] max-w-[92vw] rounded-xl object-contain shadow-2xl"
          />
          {(lightboxImage.caption || lightboxImage.sourceUrl) && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex max-w-[90vw] flex-wrap items-center justify-center gap-2 rounded-xl bg-black/60 px-3.5 py-2 text-xs text-slate-200"
            >
              {lightboxImage.caption && <span>{lightboxImage.caption}</span>}
              {lightboxImage.sourceUrl && isSafeExternalUrl(lightboxImage.sourceUrl) && (
                <a
                  href={isSafeExternalUrl(lightboxImage.sourceUrl)!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-cyan-300 hover:underline"
                >
                  <span>Open source</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
};
