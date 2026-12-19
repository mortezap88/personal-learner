import React, { useEffect, useState } from 'react';
import {
  Brain,
  Check,
  ChevronLeft,
  Cpu,
  EyeOff,
  Minus,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Type,
} from 'lucide-react';
import {
  DEFAULT_FONT_SCALE,
  FONT_SCALE_STEP,
  MAX_FONT_SCALE,
  MAX_OPERATING_RULES_LEN,
  MIN_FONT_SCALE,
  normalizeChatModelId,
  normalizeFontScale,
  normalizeOperatingRules,
  normalizeSteeringPreset,
} from '../../shared/memoryLogic';
import {
  CHAT_MODEL_OPTIONS,
  type AppSettings,
  type ChatModelId,
  type SteeringPreset,
} from '../../shared/types';

interface SettingsPanelProps {
  settings?: AppSettings;
  onBack: () => void;
  onUpdateSettings?: (patch: Partial<AppSettings>) => Promise<void>;
}

const STEERING_PRESETS: ReadonlyArray<{
  id: SteeringPreset;
  label: string;
  description: string;
}> = [
  {
    id: 'auto',
    label: 'Auto (Per-Turn)',
    description: 'Adapts memory mode, format, tone, and verification automatically each turn.',
  },
  {
    id: 'workshop_study',
    label: 'Workshop Study',
    description: 'Phone hardware focus, mentor precision, and deeper bench diagnostics.',
  },
  {
    id: 'strict_critic',
    label: 'Strict Critic',
    description: 'Skips pleasantries, stress-tests ideas, and flags risks immediately.',
  },
  {
    id: 'concise_executive',
    label: 'Concise Executive',
    description: 'Short, high-signal answers focused on clarity and speed.',
  },
  {
    id: 'supportive',
    label: 'Supportive',
    description: 'Warm, grounded conversational tone for personal discussions.',
  },
];

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  settings,
  onBack,
  onUpdateSettings,
}) => {
  const activeModel = normalizeChatModelId(settings?.selected_model);
  const activePreset = normalizeSteeringPreset(settings?.steering_preset);
  const savedRules = normalizeOperatingRules(settings?.operating_rules);
  const activeFontScale = normalizeFontScale(settings?.font_scale);
  const hideUserMessages = Boolean(settings?.hide_user_messages);
  const hideThoughts = Boolean(settings?.hide_thoughts);

  const [draftRules, setDraftRules] = useState(savedRules);
  const [isSaving, setIsSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setDraftRules(savedRules);
  }, [savedRules]);

  const handleToggleHideUserMessages = async () => {
    if (!onUpdateSettings || isSaving) return;
    setIsSaving(true);
    setSavedNotice(false);
    try {
      await onUpdateSettings({ hide_user_messages: !hideUserMessages });
      setSavedNotice(true);
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleHideThoughts = async () => {
    if (!onUpdateSettings || isSaving) return;
    setIsSaving(true);
    setSavedNotice(false);
    try {
      await onUpdateSettings({ hide_thoughts: !hideThoughts });
      setSavedNotice(true);
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdateFontScale = async (nextScale: number) => {
    const normalized = normalizeFontScale(nextScale);
    if (!onUpdateSettings || isSaving || normalized === activeFontScale) return;
    setIsSaving(true);
    setSavedNotice(false);
    try {
      await onUpdateSettings({ font_scale: normalized });
      setSavedNotice(true);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSelectModel = async (modelId: ChatModelId) => {
    if (!onUpdateSettings || isSaving || modelId === activeModel) return;
    setIsSaving(true);
    setSavedNotice(false);
    try {
      await onUpdateSettings({ selected_model: modelId });
      setSavedNotice(true);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSelectPreset = async (preset: SteeringPreset) => {
    if (!onUpdateSettings || isSaving || preset === activePreset) return;
    setIsSaving(true);
    setSavedNotice(false);
    try {
      await onUpdateSettings({ steering_preset: preset });
      setSavedNotice(true);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUpdateSettings || isSaving) return;
    setIsSaving(true);
    setSavedNotice(false);
    try {
      await onUpdateSettings({
        steering_preset: activePreset,
        operating_rules: normalizeOperatingRules(draftRules),
      });
      setSavedNotice(true);
    } finally {
      setIsSaving(false);
    }
  };

  const rulesDirty = normalizeOperatingRules(draftRules) !== savedRules;
  const canDecreaseFont = activeFontScale > MIN_FONT_SCALE;
  const canIncreaseFont = activeFontScale < MAX_FONT_SCALE;

  return (
    <div
      aria-label="Settings Panel"
      className="flex h-full w-full flex-col opacity-0 animate-fade-sub"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2.5 shrink-0 dark:border-slate-800">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-900 transition-colors hover:bg-slate-100 shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:bg-slate-800"
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back</span>
        </button>

        <div className="flex items-center gap-2">
          {savedNotice && !isSaving && (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              <Check className="h-3 w-3" aria-hidden="true" />
              Saved
            </span>
          )}
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">Settings</span>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-4">
        {/* Text Size */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
              <Type className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span>Font Size</span>
            </div>
            {activeFontScale !== DEFAULT_FONT_SCALE && (
              <button
                type="button"
                disabled={isSaving || !onUpdateSettings}
                onClick={() => void handleUpdateFontScale(DEFAULT_FONT_SCALE)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                Reset
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2 dark:border-slate-800 dark:bg-[#0d1320]">
            <button
              type="button"
              data-testid="font-scale-decrease"
              aria-label="Decrease font size"
              disabled={!canDecreaseFont || isSaving || !onUpdateSettings}
              onClick={() => void handleUpdateFontScale(activeFontScale - FONT_SCALE_STEP)}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-[#111827] dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>

            <span
              data-testid="font-scale-value"
              className="font-mono text-xs font-semibold text-slate-900 tabular-nums dark:text-slate-100"
            >
              {activeFontScale}%
            </span>

            <button
              type="button"
              data-testid="font-scale-increase"
              aria-label="Increase font size"
              disabled={!canIncreaseFont || isSaving || !onUpdateSettings}
              onClick={() => void handleUpdateFontScale(activeFontScale + FONT_SCALE_STEP)}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-[#111827] dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <p className="rounded-lg border border-slate-200/70 bg-white px-2.5 py-1.5 text-[calc(14px*var(--app-font-scale,1))] leading-snug text-slate-700 dark:border-slate-800 dark:bg-[#0d1320] dark:text-slate-300">
            Sample text · متن نمونه
          </p>
        </div>

        {/* Visual Display Toggles */}
        <div className="space-y-3.5 border-t border-slate-200 pt-3 dark:border-slate-800">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <EyeOff className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Hide My Messages</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                Hides your messages visually while keeping them in the AI context window.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="hide-user-messages-toggle"
              aria-checked={hideUserMessages}
              aria-label="Hide my messages visually"
              disabled={isSaving || !onUpdateSettings}
              onClick={() => void handleToggleHideUserMessages()}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 ${
                hideUserMessages
                  ? 'border-blue-600 bg-blue-600 dark:border-blue-500 dark:bg-blue-500'
                  : 'border-slate-300 bg-slate-200 dark:border-slate-700 dark:bg-slate-800'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                  hideUserMessages ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Brain className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Hide Thoughts</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                Hides the Thoughts button visually while keeping reasoning, memory, and web search active.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="hide-thoughts-toggle"
              aria-checked={hideThoughts}
              aria-label="Hide Thoughts button visually"
              disabled={isSaving || !onUpdateSettings}
              onClick={() => void handleToggleHideThoughts()}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 ${
                hideThoughts
                  ? 'border-blue-600 bg-blue-600 dark:border-blue-500 dark:bg-blue-500'
                  : 'border-slate-300 bg-slate-200 dark:border-slate-700 dark:bg-slate-800'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                  hideThoughts ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>

        {/* Chat Model */}
        <div className="space-y-1.5 border-t border-slate-200 pt-3 dark:border-slate-800">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
            <Cpu className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>Chat Model</span>
          </div>
          <p className="text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
            Choose which model generates replies and runs verification passes.
          </p>
          <div className="space-y-1.5 pt-1" role="radiogroup" aria-label="Chat Model">
            {CHAT_MODEL_OPTIONS.map((option) => {
              const selected = activeModel === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={isSaving || !onUpdateSettings}
                  onClick={() => void handleSelectModel(option.id)}
                  className={`w-full cursor-pointer rounded-xl border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60 ${
                    selected
                      ? 'border-blue-600 bg-blue-50/55 dark:border-blue-500 dark:bg-blue-950/45'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-[#0d1320] dark:hover:border-slate-700 dark:hover:bg-slate-800/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-xs font-semibold ${
                        selected
                          ? 'text-blue-900 dark:text-blue-200'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {option.label}
                    </span>
                    {selected && (
                      <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-semibold text-white dark:bg-blue-500">
                        Active
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                    {option.subtitle}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Steering Preset */}
        <div className="space-y-1.5 border-t border-slate-200 pt-3 dark:border-slate-800">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
            <SlidersHorizontal className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>Response & Routing Preset</span>
          </div>
          <p className="text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
            Guides Decision 2 routing on every turn while staying adaptive to your question.
          </p>

          <div className="space-y-1.5 pt-1" role="radiogroup" aria-label="Steering Preset">
            {STEERING_PRESETS.map((preset) => {
              const selected = activePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={isSaving || !onUpdateSettings}
                  onClick={() => void handleSelectPreset(preset.id)}
                  className={`w-full cursor-pointer rounded-xl border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60 ${
                    selected
                      ? 'border-blue-600 bg-blue-50/55 dark:border-blue-500 dark:bg-blue-950/45'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-[#0d1320] dark:hover:border-slate-700 dark:hover:bg-slate-800/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-xs font-semibold ${
                        selected
                          ? 'text-blue-900 dark:text-blue-200'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {preset.label}
                    </span>
                    {selected && (
                      <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-semibold text-white dark:bg-blue-500">
                        Active
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                    {preset.description}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Custom Operating Rules */}
        <form
          onSubmit={(e) => void handleSaveRules(e)}
          className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800"
        >
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="steering-operating-rules"
              className="text-xs font-semibold text-slate-900 dark:text-slate-100"
            >
              Custom Operating Rules
            </label>
            <span className="font-mono text-[10.5px] text-slate-400 tabular-nums dark:text-slate-500">
              {draftRules.length}/{MAX_OPERATING_RULES_LEN}
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
            Standing rules injected into every decision and reply (e.g., Persian explanations with English IC/rail terms, diagnostic check order, strictness).
          </p>
          <textarea
            id="steering-operating-rules"
            dir="auto"
            rows={4}
            maxLength={MAX_OPERATING_RULES_LEN}
            value={draftRules}
            onChange={(e) => {
              setSavedNotice(false);
              setDraftRules(e.target.value);
            }}
            placeholder="Example: در سوالات تعمیرات موبایل به فارسی توضیح بده ولی اسم آی‌سی‌ها و ریل‌های تغذیه مثل PMIC، VCC_MAIN و Diode Mode رو انگلیسی دقیق بنویس..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-[12px] leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-[#0d1320] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#0d1320]"
          />
          <div className="flex items-center justify-end gap-2">
            {draftRules.trim().length > 0 && (
              <button
                type="button"
                disabled={isSaving}
                onClick={() => {
                  setSavedNotice(false);
                  setDraftRules('');
                }}
                className="rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                Clear
              </button>
            )}
            <button
              type="submit"
              disabled={isSaving || !rulesDirty || !onUpdateSettings}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[11.5px] font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-slate-100 dark:text-slate-950"
            >
              {isSaving ? 'Saving...' : 'Save Rules'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
