import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  MemoryItem,
  ReinterpretationSession,
} from '../../shared/types';

interface MemoryDrawerProps {
  memories: MemoryItem[];
  sessions: ReinterpretationSession[];
  latestMatchScores?: Record<number, number>;
  onBack: () => void;
  onAddMemory?: (text: string, tags: string[]) => Promise<void>;
  onUpdateMemory: (id: number, text: string, tags: string[]) => Promise<void>;
  onDeleteMemory: (id: number) => Promise<void>;
}

type DrawerTab = 'sentences' | 'reinterpretations';

export const MemoryDrawer: React.FC<MemoryDrawerProps> = ({
  memories,
  sessions,
  latestMatchScores = {},
  onBack,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
}) => {
  const [activeTab, setActiveTab] = useState<DrawerTab>('sentences');
  const [searchQuery, setSearchQuery] = useState('');
  const [newText, setNewText] = useState('');
  const [newTagsText, setNewTagsText] = useState('');
  const [isSavingNew, setIsSavingNew] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const [editTagsText, setEditTagsText] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [expandedSessions, setExpandedSessions] = useState<Record<number, boolean>>({});

  const filteredMemories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = !q
      ? memories
      : memories.filter(
          (m) =>
            m.text.toLowerCase().includes(q) ||
            `#${m.id}`.includes(q) ||
            m.tags.some((t) => t.toLowerCase().includes(q)),
        );
    return [...list].sort((a, b) => {
      const sa = latestMatchScores[a.id] ?? -1;
      const sb = latestMatchScores[b.id] ?? -1;
      if (sb !== sa) return sb - sa;
      return a.id - b.id;
    });
  }, [memories, searchQuery, latestMatchScores]);

  const reverseSessions = useMemo(() => {
    return [...sessions].reverse();
  }, [sessions]);

  const beginEdit = (m: MemoryItem) => {
    setEditingId(m.id);
    setEditText(m.text);
    setEditTagsText(m.tags.join(', '));
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditText('');
    setEditTagsText('');
  };

  const saveEdit = async (id: number) => {
    if (!editText.trim()) return;
    setIsSavingEdit(true);
    try {
      const tags = editTagsText
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      await onUpdateMemory(id, editText.trim(), tags);
      cancelEdit();
    } finally {
      setIsSavingEdit(false);
    }
  };

  const saveNewMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onAddMemory || !newText.trim()) return;
    setIsSavingNew(true);
    try {
      const tags = newTagsText
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      await onAddMemory(newText.trim(), tags);
      setNewText('');
      setNewTagsText('');
    } finally {
      setIsSavingNew(false);
    }
  };

  const toggleSession = (sessionId: number) => {
    setExpandedSessions((prev) => ({ ...prev, [sessionId]: !prev[sessionId] }));
  };

  return (
    <div
      aria-label="Memory Panel"
      className="flex h-full w-full flex-col opacity-0 animate-fade-sub"
    >
      {/* Top Subview Bar: Back + Tabs */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2.5 shrink-0 dark:border-slate-800">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 rounded-lg bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-900 transition-colors hover:bg-slate-100 shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:bg-slate-800"
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back</span>
        </button>

        <div
          role="tablist"
          aria-label="Memory Panel Views"
          className="flex items-center gap-0.5 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800/80"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sentences'}
            onClick={() => setActiveTab('sentences')}
            className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
              activeTab === 'sentences'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-[#0d1320] dark:text-slate-50'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            Sentences ({memories.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'reinterpretations'}
            onClick={() => setActiveTab('reinterpretations')}
            className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
              activeTab === 'reinterpretations'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-[#0d1320] dark:text-slate-50'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            Sessions ({sessions.length})
          </button>
        </div>
      </div>

      {/* Tab 1: Sentences */}
      {activeTab === 'sentences' && (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Quick Add + Search */}
          <div className="space-y-2 border-b border-slate-200 px-3.5 py-2.5 shrink-0 dark:border-slate-800">
            {onAddMemory && (
              <form onSubmit={(e) => void saveNewMemory(e)} className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newText}
                    onChange={(e) => setNewText(e.target.value)}
                    placeholder="Add a semantic memory..."
                    aria-label="New memory sentence"
                    className="flex-1 rounded-[9px] border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12.5px] text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-300 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-[#0d1320] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-slate-500 dark:focus:bg-[#0d1320]"
                  />
                  <button
                    type="submit"
                    disabled={isSavingNew || !newText.trim()}
                    className="rounded-[9px] bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 shrink-0 dark:bg-slate-100 dark:text-slate-950"
                  >
                    {isSavingNew ? '...' : 'Add'}
                  </button>
                </div>
                {newText.trim().length > 0 && (
                  <input
                    type="text"
                    value={newTagsText}
                    onChange={(e) => setNewTagsText(e.target.value)}
                    placeholder="comma-separated lowercase tags (optional)"
                    aria-label="New memory tags"
                    className="w-full rounded-[9px] border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] text-slate-900 placeholder:text-slate-400 focus:border-slate-300 focus:outline-none dark:border-slate-700 dark:bg-[#0d1320] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-slate-500"
                  />
                )}
              </form>
            )}

            <div className="relative flex items-center">
              <Search
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400 dark:text-slate-500"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search memories or filter by tag..."
                aria-label="Search memories or filter by tag"
                className="w-full rounded-[9px] border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-7 text-[12px] text-slate-900 placeholder:text-slate-400 focus:border-slate-300 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-[#0d1320] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-slate-500 dark:focus:bg-[#0d1320]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear memory search"
                  className="absolute right-2 rounded p-0.5 text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2">
            {filteredMemories.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
                  {memories.length === 0 ? 'No saved memories yet' : 'No matching memories'}
                </p>
                <p className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                  {memories.length === 0
                    ? 'Add a memory above or run Interpret Now after chatting.'
                    : 'Try clearing or adjusting your search filter.'}
                </p>
              </div>
            ) : (
              filteredMemories.map((m) => {
                const matchScore = latestMatchScores[m.id];
                const isMatched = typeof matchScore === 'number';
                return (
                  <div
                    key={m.id}
                    className={`group rounded-xl border p-2.5 transition-colors ${
                      isMatched
                        ? 'border-blue-200 bg-blue-50/45 dark:border-blue-800/70 dark:bg-blue-950/35'
                        : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-[#0d1320] dark:hover:border-slate-700'
                    }`}
                  >
                    {editingId === m.id ? (
                      <div className="space-y-2">
                        <textarea
                          rows={3}
                          value={editText}
                          onChange={(e) => setEditText(e.target.value)}
                          aria-label={`Edit text for memory ${m.id}`}
                          className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs leading-relaxed text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#111827] dark:text-slate-100 dark:focus:border-blue-500"
                        />
                        <input
                          type="text"
                          value={editTagsText}
                          onChange={(e) => setEditTagsText(e.target.value)}
                          placeholder="comma-separated lowercase tags"
                          aria-label={`Edit tags for memory ${m.id}`}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#111827] dark:text-slate-100 dark:focus:border-blue-500"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={cancelEdit}
                            className="rounded-md px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={isSavingEdit || !editText.trim()}
                            onClick={() => void saveEdit(m.id)}
                            className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
                          >
                            <Check className="h-3 w-3" aria-hidden="true" />
                            Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-slate-500 tabular-nums dark:bg-slate-800 dark:text-slate-400">
                              [{m.id}]
                            </span>
                            {isMatched && (
                              <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 tabular-nums dark:bg-emerald-950/60 dark:text-emerald-300">
                                {Math.round(matchScore * 100)}% match
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 shrink-0">
                            <button
                              type="button"
                              onClick={() => beginEdit(m)}
                              aria-label={`Edit memory #${m.id}`}
                              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-blue-600 dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void onDeleteMemory(m.id)}
                              aria-label={`Delete memory #${m.id}`}
                              className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-blue-600 dark:text-slate-500 dark:hover:bg-red-950/60 dark:hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        <p className="mt-1.5 text-[calc(12.6px*var(--app-font-scale,1))] leading-relaxed text-slate-900 dark:text-slate-100">
                          {m.text}
                        </p>

                        {m.tags.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {m.tags.map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                onClick={() => setSearchQuery(tag)}
                                className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 transition-colors hover:bg-blue-50 hover:text-blue-700 dark:bg-slate-800 dark:text-slate-400 dark:hover:bg-blue-950/60 dark:hover:text-blue-300"
                              >
                                {tag}
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Tab 2: Reinterpretations */}
      {activeTab === 'reinterpretations' && (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 px-1 dark:divide-slate-800/80">
          {reverseSessions.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-xs font-medium text-slate-700 dark:text-slate-200">No reinterpretation sessions yet</p>
              <p className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                Completed interpretation diffs appear here in reverse chronological order.
              </p>
            </div>
          ) : (
            reverseSessions.map((session) => {
              const isExpanded = Boolean(expandedSessions[session.session_id]);
              return (
                <div key={session.session_id} className="px-3.5 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSession(session.session_id)}
                    aria-expanded={isExpanded}
                    className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 text-left focus-visible:outline-2 focus-visible:outline-blue-600"
                  >
                    <div className="flex items-center gap-1.5">
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0 dark:text-slate-500" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0 dark:text-slate-500" aria-hidden="true" />
                      )}
                      <span className="text-xs font-semibold text-slate-900 whitespace-nowrap dark:text-slate-100">
                        Session #{session.session_id}
                      </span>
                    </div>

                    <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0 dark:text-slate-400">
                      +{session.added.length} · ~{session.changed.length} · -{session.removed.length}
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="mt-2 space-y-1.5 border-t border-slate-100 pt-2 text-[11.5px] dark:border-slate-800">
                      {session.added.map((item) => (
                        <div key={`add-${item.id}`} className="leading-relaxed text-emerald-800 dark:text-emerald-300">
                          <span className="mr-1.5 font-mono font-semibold">+</span>
                          <span>&ldquo;{item.text}&rdquo;</span>
                        </div>
                      ))}

                      {session.changed.map((item) => (
                        <div key={`chg-${item.id}`} className="leading-relaxed text-amber-800 dark:text-amber-300">
                          <span className="mr-1.5 font-mono font-semibold">~</span>
                          <span>&ldquo;{item.old_text}&rdquo;</span>
                          <span className="mx-1.5 font-mono text-slate-400 dark:text-slate-600" aria-hidden="true">
                            →
                          </span>
                          <span>&ldquo;{item.new_text}&rdquo;</span>
                        </div>
                      ))}

                      {session.removed.map((item) => (
                        <div key={`rem-${item.id}`} className="leading-relaxed text-red-700 dark:text-red-300">
                          <span className="mr-1.5 font-mono font-semibold">-</span>
                          <span>&ldquo;{item.text}&rdquo;</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};

