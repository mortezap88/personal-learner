export type RetrievalCapacity = 100 | 300 | 500;
export type RetrievalMode = 'strict' | 'creative';
export type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';
export type ResponseStyle = 'concise' | 'balanced' | 'structured';
export type ResponseStance = 'direct_answer' | 'clarify_first' | 'proactive_partner';
export type DeliverableFormat =
  | 'direct_explanation'
  | 'step_by_step_procedure'
  | 'diagnostic_tree'
  | 'tradeoff_comparison'
  | 'action_plan';
export type AdvisoryRigor = 'supportive' | 'objective_mentor' | 'strict_critic';
export type DomainFocus =
  | 'hardware_engineering'
  | 'business_execution'
  | 'personal_mindset'
  | 'general';
export type WebResearchDepth =
  | 'none'
  | 'quick_check'
  | 'thorough_advanced'
  | 'deep_investigation';
export type WebResearchStatus = 'skipped' | 'completed' | 'not_configured' | 'error';

export interface WebSourceItem {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  raw_excerpt?: string;
  score: number;
}

export interface WebImageItem {
  url: string;
  description?: string;
  source_url?: string;
}

export interface WebResearchTrace {
  status: WebResearchStatus;
  depth: WebResearchDepth;
  needs_images: boolean;
  queries: string[];
  image_query?: string;
  sources: WebSourceItem[];
  images: WebImageItem[];
  latency_ms: number;
  error?: string;
}

export type SteeringPreset =
  | 'auto'
  | 'workshop_study'
  | 'strict_critic'
  | 'concise_executive'
  | 'supportive';
export type ChatModelId = 'gemini-3.5-flash-lite' | 'gemini-helium';
export type AssistantModelLabel = 'Gemini 3.5 Flash-Lite' | 'Gemini Helium';

export interface ChatModelOption {
  id: ChatModelId;
  label: string;
  shortLabel: string;
  providerLabel: string;
  subtitle: string;
}

export const CHAT_MODEL_OPTIONS: readonly ChatModelOption[] = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    shortLabel: 'Flash-Lite 3.5',
    providerLabel: 'Google',
    subtitle: 'Fastest responses · Automatic thinking (Minimal–High)',
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    shortLabel: 'Helium',
    providerLabel: 'Google',
    subtitle: 'Balanced speed & quality · Automatic thinking (Minimal–High)',
  },
] as const;

export interface MemoryItem {
  id: number;
  text: string;
  tags: string[];
}

export interface SessionAddedItem {
  id: number;
  text: string;
}

export interface SessionChangedItem {
  id: number;
  old_text: string;
  new_text: string;
}

export interface SessionRemovedItem {
  id: number;
  text: string;
}

export interface ReinterpretationSession {
  session_id: number;
  timestamp: string;
  added: SessionAddedItem[];
  changed: SessionChangedItem[];
  removed: SessionRemovedItem[];
}

export interface RetrievedMemoryMatch {
  id: number;
  text: string;
  score: number; // calibrated [0, 1] probability from gemini-decision-2
}

export interface DecisionChoiceTrace<T extends string | number = string> {
  value: T;
  confidence: number;
  probabilities: Record<string, number>;
}

export interface PreAnswerDecisionPlan {
  retrieval_mode: DecisionChoiceTrace<RetrievalMode>;
  retrieval_capacity: DecisionChoiceTrace<RetrievalCapacity>;
  thinking_level: DecisionChoiceTrace<ThinkingLevel>;
  response_style: DecisionChoiceTrace<ResponseStyle>;
  response_stance: DecisionChoiceTrace<ResponseStance>;
  deliverable_format?: DecisionChoiceTrace<DeliverableFormat>;
  advisory_rigor?: DecisionChoiceTrace<AdvisoryRigor>;
  domain_focus?: DecisionChoiceTrace<DomainFocus>;
  web_research_depth?: DecisionChoiceTrace<WebResearchDepth>;
  web_research_upgraded?: boolean;
  needs_web_images_score?: number;
  needs_web_images?: boolean;
  full_profile_score?: number;
  refinement_score?: number;
  refinement_applied?: boolean;
  refinement_latency_ms?: number;
  steering_preset_applied?: SteeringPreset;
  has_custom_rules?: boolean;
  memory_aware_routing?: boolean;
  decision_latency_ms: number;
}

export interface ChatMessageMetadata {
  retrieved_memories: RetrievedMemoryMatch[];
  decision_latency_ms: number;
  mode: RetrievalMode;
  retrieval_capacity: RetrievalCapacity;
  model_used: AssistantModelLabel;
  full_profile_triggered: boolean;
  thinking_level?: ThinkingLevel;
  thinking_summary?: string;
  thinking_decision_latency_ms?: number;
  decision_plan?: PreAnswerDecisionPlan;
  web_research?: WebResearchTrace;
}

export type ChatImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

export interface ChatImageAttachment {
  id: string;
  mime_type: ChatImageMimeType;
  data: string; // raw base64 without data URL prefix
  name?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  attachments?: ChatImageAttachment[];
  metadata?: ChatMessageMetadata;
}

export interface AppSettings {
  retrieval_capacity: RetrievalCapacity;
  mode: RetrievalMode;
  selected_model?: ChatModelId;
  steering_preset?: SteeringPreset;
  operating_rules?: string;
  font_scale?: number; // percentage 80..150, default 100
  hide_user_messages?: boolean; // hide user bubbles visually only; keeps full context
  hide_thoughts?: boolean; // hide Thoughts button visually only; keeps full reasoning & metadata
}

export interface MemoryStore {
  next_memory_id: number;
  memories: MemoryItem[];
  next_session_id: number;
  sessions: ReinterpretationSession[];
  unprocessed_chat: ChatMessage[];
  last_activity_at: string;
  settings: AppSettings;
}

export interface ReinterpretationOperation {
  op: 'add' | 'replace' | 'remove';
  id?: number;
  text?: string;
  tags?: string[];
}

export interface CompressionStatus {
  is_compressing: boolean;
  retrying: boolean;
  retry_attempt: number;
  last_error: string | null;
  next_retry_at: string | null;
}

export interface AppStatePayload {
  store: MemoryStore;
  compression: CompressionStatus;
}
