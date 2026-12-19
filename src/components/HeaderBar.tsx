import React, { useEffect } from 'react';
import {
  AlertTriangle,
  Database,
  Loader2,
  LogOut,
  Settings,
  Sparkles,
} from 'lucide-react';
import type {
  AppSettings,
  CompressionStatus,
  MemoryItem,
  ReinterpretationSession,
} from '../../shared/types';
import { MemoryDrawer } from './MemoryDrawer';
import { SettingsPanel } from './SettingsPanel';

export type MenuMode = 'closed' | 'menu' | 'memory' | 'settings';

interface HeaderBarProps {
  memories: MemoryItem[];
  sessions: ReinterpretationSession[];
  settings?: AppSettings;
  unprocessedCount: number;
  compression: CompressionStatus;
  menuMode: MenuMode;
  latestMatchScores?: Record<number, number>;
  userEmail?: string | null;
  authReady?: boolean;
  onChangeMenuMode: (next: MenuMode) => void;
  onCompressNow: () => void;
  onAddMemory?: (text: string, tags: string[]) => Promise<void>;
  onUpdateMemory: (id: number, text: string, tags: string[]) => Promise<void>;
  onDeleteMemory: (id: number) => Promise<void>;
  onUpdateSettings?: (patch: Partial<AppSettings>) => Promise<void>;
  onSignOut?: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  memories,
  sessions,
  settings,
  unprocessedCount,
  compression,
  menuMode,
  latestMatchScores = {},
  userEmail,
  authReady = true,
  onChangeMenuMode,
  onCompressNow,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
  onUpdateSettings,
  onSignOut,
}) => {
  const isOpen = menuMode !== 'closed';
  const isMemoryView = menuMode === 'memory';
  const isSettingsView = menuMode === 'settings';
  const isSubView = isMemoryView || isSettingsView;
  const interpretDisabled = !userEmail || unprocessedCount === 0 || compression.is_compressing;
  const hasSignOut = Boolean(authReady && onSignOut);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isSubView) {
          onChangeMenuMode('menu');
        } else {
          onChangeMenuMode('closed');
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, isSubView, onChangeMenuMode]);

  if (!userEmail) {
    return null;
  }

  return (
    <>
      {/* Subtle Blurred Backdrop */}
      <div
        aria-hidden="true"
        onClick={() => onChangeMenuMode('closed')}
        className={`fixed inset-0 z-40 bg-slate-900/5 backdrop-blur-[1.5px] transition-opacity duration-300 dark:bg-black/45 ${
          isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      />

      {/* Active Background Compression Pill (only when running or retrying) */}
      {(compression.is_compressing || compression.retrying) && !isOpen && (
        <div className="fixed right-[76px] top-[25px] z-30">
          {compression.is_compressing ? (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-white px-3 py-1.5 text-xs font-medium text-blue-700 shadow-xs dark:border-blue-800/70 dark:bg-[#111827] dark:text-blue-300"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>Reinterpreting memory...</span>
            </span>
          ) : (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-white px-3 py-1.5 text-xs font-medium text-amber-700 shadow-xs dark:border-amber-800/70 dark:bg-[#111827] dark:text-amber-300"
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retrying reinterpretation...</span>
            </span>
          )}
        </div>
      )}

      {/* Morphing Top-Right Shell */}
      <aside
        aria-label="Menu"
        className={`morph-shell${isOpen ? ' open' : ''}${isMemoryView ? ' memory-view' : ''}${
          isSettingsView ? ' settings-view' : ''
        }${isOpen && !isSubView && !hasSignOut ? ' compact' : ''}`}
      >
        {/* 3-Line Menu Trigger Button */}
        <button
          type="button"
          data-testid="menu-toggle-button"
          onClick={() => onChangeMenuMode('menu')}
          aria-expanded={isOpen}
          aria-label="Open menu"
          className={`absolute right-0 top-0 z-10 flex h-[40px] w-[40px] items-center justify-center rounded-[10px] bg-transparent transition-all duration-200 focus-visible:outline-2 focus-visible:outline-blue-600 ${
            isOpen
              ? 'pointer-events-none scale-75 opacity-0'
              : 'scale-100 opacity-100 delay-150 cursor-pointer'
          }`}
        >
          <div className="flex h-[12px] w-[16px] flex-col justify-between" aria-hidden="true">
            <span className="block h-[1.75px] w-full rounded-full bg-slate-700 dark:bg-slate-200" />
            <span className="block h-[1.75px] w-full rounded-full bg-slate-700 dark:bg-slate-200" />
            <span className="block h-[1.75px] w-full rounded-full bg-slate-700 dark:bg-slate-200" />
          </div>
        </button>

        {/* Stage 1: Menu Panel */}
        {!isSubView && (
          <div
            role="menu"
            aria-label="Workspace menu"
            data-testid="side-menu-popover"
            className={`flex w-full flex-col p-2 transition-all duration-300 ${
              isOpen
                ? 'pointer-events-auto translate-y-0 scale-100 opacity-100 delay-75'
                : 'pointer-events-none -translate-y-1.5 scale-[0.97] opacity-0'
            }`}
          >
            {/* Interpret Now */}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onChangeMenuMode('closed');
                onCompressNow();
              }}
              disabled={interpretDisabled}
              className={`flex h-11 w-full items-center justify-between gap-3 rounded-[10px] px-3 text-left text-[14px] font-[450] transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 ${
                interpretDisabled
                  ? 'cursor-default text-slate-400 dark:text-slate-600'
                  : 'cursor-pointer text-slate-900 hover:bg-slate-50 dark:text-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <span className="flex min-w-0 items-center gap-[11px]">
                <Sparkles
                  className={`h-[17px] w-[17px] shrink-0 ${
                    interpretDisabled
                      ? 'text-blue-300 dark:text-blue-900'
                      : 'text-indigo-500 dark:text-indigo-400'
                  }`}
                  aria-hidden="true"
                />
                <span>Interpret Now</span>
              </span>
              {unprocessedCount > 0 && (
                <span className="text-[13px] font-medium text-slate-500 tabular-nums shrink-0 dark:text-slate-400">
                  {unprocessedCount}
                </span>
              )}
            </button>

            {/* Memory */}
            <button
              type="button"
              role="menuitem"
              onClick={() => onChangeMenuMode('memory')}
              className="flex h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-[10px] px-3 text-left text-[14px] font-[450] text-slate-900 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 dark:text-slate-100 dark:hover:bg-slate-800/70"
            >
              <span className="flex min-w-0 items-center gap-[11px]">
                <Database className="h-[17px] w-[17px] shrink-0 text-slate-800 dark:text-slate-200" aria-hidden="true" />
                <span>Memory</span>
              </span>
              <span className="text-[13.5px] text-slate-500 tabular-nums shrink-0 dark:text-slate-400">
                {memories.length}
              </span>
            </button>

            {/* Settings */}
            <button
              type="button"
              role="menuitem"
              onClick={() => onChangeMenuMode('settings')}
              className="flex h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-[10px] px-3 text-left text-[14px] font-[450] text-slate-900 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 dark:text-slate-100 dark:hover:bg-slate-800/70"
            >
              <span className="flex min-w-0 items-center gap-[11px]">
                <Settings className="h-[17px] w-[17px] shrink-0 text-slate-800 dark:text-slate-200" aria-hidden="true" />
                <span>Settings</span>
              </span>
            </button>

            {/* Sign out */}
            {hasSignOut && (
              <>
                <div className="mx-2 my-1.5 h-px bg-slate-100 dark:bg-slate-800" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onChangeMenuMode('closed');
                    onSignOut?.();
                  }}
                  className="flex h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-[10px] px-3 text-left text-[14px] font-[450] text-slate-900 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 dark:text-slate-100 dark:hover:bg-slate-800/70"
                >
                  <span className="flex min-w-0 items-center gap-[11px] shrink-0">
                    <LogOut className="h-[17px] w-[17px] shrink-0 text-slate-800 dark:text-slate-200" aria-hidden="true" />
                    <span>Sign out</span>
                  </span>
                  <span
                    className="max-w-[162px] truncate text-[13px] text-slate-400 dark:text-slate-500"
                    title={userEmail}
                  >
                    {userEmail}
                  </span>
                </button>
              </>
            )}
          </div>
        )}

        {/* Stage 2a: Expanded Memory Inspector */}
        {isMemoryView && (
          <MemoryDrawer
            memories={memories}
            sessions={sessions}
            latestMatchScores={latestMatchScores}
            onBack={() => onChangeMenuMode('menu')}
            onAddMemory={onAddMemory}
            onUpdateMemory={onUpdateMemory}
            onDeleteMemory={onDeleteMemory}
          />
        )}

        {/* Stage 2b: Dedicated Settings Panel */}
        {isSettingsView && (
          <SettingsPanel
            settings={settings}
            onBack={() => onChangeMenuMode('menu')}
            onUpdateSettings={onUpdateSettings}
          />
        )}
      </aside>
    </>
  );
};
