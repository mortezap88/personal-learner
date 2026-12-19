import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { Loader2, LogIn } from 'lucide-react';
import {
  DEFAULT_FONT_SCALE,
  IDLE_COMPRESSION_MS,
  getNextRetryDelayMs,
  normalizeChatModelId,
  normalizeFontScale,
  normalizeOperatingRules,
  normalizeSteeringPreset,
  shouldAutoCompressOnIdle,
  shouldSendActivityHeartbeat,
  type ValidatedReinterpretationOperation,
} from '../shared/memoryLogic';
import type {
  AppSettings,
  AppStatePayload,
  ChatImageAttachment,
  ChatMessage,
  CompressionStatus,
  MemoryStore,
} from '../shared/types';
import { ChatThread } from './components/ChatThread';
import { HeaderBar, type MenuMode } from './components/HeaderBar';
import { InputBar } from './components/InputBar';
import { auth, signInWithGoogle, signOutUser } from './firebase';
import {
  addMemoryInFirestore,
  commitReinterpretationToFirestore,
  deleteMemoryInFirestore,
  loadUserMemoryStore,
  saveActivityHeartbeatToFirestore,
  saveChatMessageToFirestore,
  saveSettingsToFirestore,
  updateMemoryInFirestore,
} from './firestoreStore';

const INITIAL_COMPRESSION: CompressionStatus = {
  is_compressing: false,
  retrying: false,
  retry_attempt: 0,
  last_error: null,
  next_retry_at: null,
};

const FONT_SCALE_STORAGE_KEY = 'mnemos_font_scale';

function readCachedFontScale(): number {
  try {
    const raw = window.localStorage.getItem(FONT_SCALE_STORAGE_KEY);
    return raw ? normalizeFontScale(Number(raw)) : DEFAULT_FONT_SCALE;
  } catch {
    return DEFAULT_FONT_SCALE;
  }
}

function applyDocumentFontScale(scalePercent: number): void {
  const normalized = normalizeFontScale(scalePercent);
  document.documentElement.style.setProperty('--app-font-scale', String(normalized / 100));
  try {
    window.localStorage.setItem(FONT_SCALE_STORAGE_KEY, String(normalized));
  } catch {
    // ignore storage quota errors
  }
}

export default function App() {
  const isLocalPreview =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('autostart') === '1';

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isLoadingStore, setIsLoadingStore] = useState(false);

  const [store, setStore] = useState<MemoryStore | null>(null);
  const [compression, setCompression] = useState<CompressionStatus>(INITIAL_COMPRESSION);
  const [menuMode, setMenuMode] = useState<MenuMode>('closed');
  const [isSending, setIsSending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const storeRef = useRef<MemoryStore | null>(null);

  useEffect(() => {
    const nextScale =
      store?.settings?.font_scale !== undefined
        ? normalizeFontScale(store.settings.font_scale)
        : readCachedFontScale();
    applyDocumentFontScale(nextScale);
  }, [store?.settings?.font_scale]);
  const userRef = useRef<User | null>(null);
  const isCompressingRef = useRef(false);
  const retryAttemptRef = useRef(0);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastActivityPingMsRef = useRef(0);
  const lastActivitySourceRef = useRef<'typing' | 'stt' | null>(null);

  useEffect(() => {
    storeRef.current = store;
  }, [store]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const cancelRetryLoop = useCallback(() => {
    clearRetryTimer();
    retryAttemptRef.current = 0;
    setCompression((prev) => ({
      ...prev,
      retrying: false,
      retry_attempt: 0,
      last_error: null,
      next_retry_at: null,
    }));
  }, [clearRetryTimer]);

  const triggerCompressionRef = useRef<
    (source: 'manual' | 'idle-timeout' | 'startup-idle' | 'auto-retry') => Promise<void>
  >(async () => {});

  const scheduleIdleTimer = useCallback(
    (targetStore: MemoryStore | null) => {
      clearIdleTimer();
      if (!targetStore || targetStore.unprocessed_chat.length === 0) {
        return;
      }
      const lastMs = Date.parse(targetStore.last_activity_at);
      const elapsed = Number.isNaN(lastMs) ? 0 : Math.max(0, Date.now() - lastMs);
      const remaining = Math.max(0, IDLE_COMPRESSION_MS - elapsed);

      idleTimerRef.current = setTimeout(() => {
        idleTimerRef.current = null;
        const latest = storeRef.current;
        if (latest && latest.unprocessed_chat.length > 0 && !isCompressingRef.current) {
          if (shouldAutoCompressOnIdle(latest, Date.now())) {
            void triggerCompressionRef.current('idle-timeout');
          } else {
            scheduleIdleTimer(latest);
          }
        }
      }, remaining);
    },
    [clearIdleTimer],
  );

  const handleUserActivity = useCallback(
    (source: 'typing' | 'stt') => {
      const currentStore = storeRef.current;
      const currentUser = userRef.current;
      if (!currentStore || (!currentUser && !isLocalPreview)) {
        return;
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const updatedStore: MemoryStore = {
        ...currentStore,
        last_activity_at: nowIso,
      };
      storeRef.current = updatedStore;
      scheduleIdleTimer(updatedStore);

      const sourceChangedToStt = source === 'stt' && lastActivitySourceRef.current !== 'stt';
      if (sourceChangedToStt || shouldSendActivityHeartbeat(lastActivityPingMsRef.current, nowMs)) {
        lastActivityPingMsRef.current = nowMs;
        lastActivitySourceRef.current = source;

        if (isLocalPreview || !currentUser) {
          void fetch('/api/activity', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source }),
          }).catch(() => {});
        } else {
          void saveActivityHeartbeatToFirestore(currentUser.uid, nowIso).catch(() => {});
        }
      } else {
        lastActivitySourceRef.current = source;
      }
    },
    [isLocalPreview, scheduleIdleTimer],
  );

  const scheduleRetry = useCallback(
    (errorMsg: string) => {
      clearRetryTimer();
      const attempt = retryAttemptRef.current;
      const delayMs = getNextRetryDelayMs(attempt);
      retryAttemptRef.current = attempt + 1;

      setCompression({
        is_compressing: false,
        retrying: true,
        retry_attempt: retryAttemptRef.current,
        last_error: errorMsg,
        next_retry_at: new Date(Date.now() + delayMs).toISOString(),
      });

      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        const latest = storeRef.current;
        if (latest && latest.unprocessed_chat.length > 0 && !isCompressingRef.current) {
          void triggerCompressionRef.current('auto-retry');
        }
      }, delayMs);
    },
    [clearRetryTimer],
  );

  const triggerCompression = useCallback(
    async (source: 'manual' | 'idle-timeout' | 'startup-idle' | 'auto-retry') => {
      const currentUser = userRef.current;
      const currentStore = storeRef.current;
      if ((!currentUser && !isLocalPreview) || !currentStore) return;
      if (isCompressingRef.current) return;
      if (currentStore.unprocessed_chat.length === 0) return;

      if (source === 'manual') {
        clearRetryTimer();
      }
      clearIdleTimer();

      isCompressingRef.current = true;
      setCompression((prev) => ({
        ...prev,
        is_compressing: true,
        last_error: null,
        next_retry_at: null,
      }));

      const snapshotCount = currentStore.unprocessed_chat.length;
      const snapshotChat = currentStore.unprocessed_chat.slice(0, snapshotCount);
      const memoriesSnapshot = currentStore.memories.map((m) => ({ ...m, tags: [...m.tags] }));

      try {
        const res = await fetch('/api/compress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            memories: memoriesSnapshot,
            snapshot_chat: snapshotChat,
          }),
        });
        const body = (await res.json()) as {
          operations?: ValidatedReinterpretationOperation[];
          error?: string;
        };
        if (!res.ok || !Array.isArray(body.operations)) {
          throw new Error(body.error || 'Semantic reinterpretation failed');
        }

        // Read freshest store in case mid-flight messages arrived while API ran
        const latestStore = storeRef.current;
        if (!latestStore || (!isLocalPreview && userRef.current?.uid !== currentUser?.uid)) {
          return;
        }

        let nextStore: MemoryStore;
        if (isLocalPreview || !currentUser) {
          const localRes = await fetch('/api/compress', { method: 'POST' });
          const localPayload = (await localRes.json()) as AppStatePayload & { error?: string };
          if (!localRes.ok || !localPayload.store) {
            throw new Error(localPayload.error || 'Local semantic reinterpretation failed');
          }
          nextStore = localPayload.store;
        } else {
          nextStore = await commitReinterpretationToFirestore(
            currentUser.uid,
            latestStore,
            body.operations,
            snapshotChat,
            new Date().toISOString(),
          );
        }

        storeRef.current = nextStore;
        setStore(nextStore);
        isCompressingRef.current = false;
        cancelRetryLoop();
        setCompression(INITIAL_COMPRESSION);
        scheduleIdleTimer(nextStore);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Semantic reinterpretation failed';
        isCompressingRef.current = false;
        scheduleRetry(msg);
      }
    },
    [cancelRetryLoop, clearIdleTimer, clearRetryTimer, isLocalPreview, scheduleIdleTimer, scheduleRetry],
  );

  useEffect(() => {
    triggerCompressionRef.current = triggerCompression;
  }, [triggerCompression]);

  // Auth Readiness Gate & Per-User Firestore Vault Hydration (or local preview with ?autostart=1)
  useEffect(() => {
    if (isLocalPreview) {
      setAuthReady(true);
      setIsLoadingStore(true);
      let cancelled = false;
      void (async () => {
        try {
          const res = await fetch('/api/state');
          const payload = (await res.json()) as AppStatePayload & { error?: string };
          if (!res.ok || !payload.store) {
            throw new Error(payload.error || 'Failed to load local state');
          }
          if (cancelled) return;
          storeRef.current = payload.store;
          setStore(payload.store);
          setCompression(payload.compression ?? INITIAL_COMPRESSION);
          setIsLoadingStore(false);
          scheduleIdleTimer(payload.store);
        } catch (err: unknown) {
          if (cancelled) return;
          setIsLoadingStore(false);
          setErrorMessage(err instanceof Error ? err.message : 'Failed to load local vault');
        }
      })();
      return () => {
        cancelled = true;
        clearIdleTimer();
        clearRetryTimer();
      };
    }

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      clearIdleTimer();
      clearRetryTimer();
      isCompressingRef.current = false;
      retryAttemptRef.current = 0;
      setCompression(INITIAL_COMPRESSION);
      setErrorMessage(null);
      setUser(firebaseUser);
      setAuthReady(true);

      if (!firebaseUser) {
        setStore(null);
        storeRef.current = null;
        setMenuMode('closed');
        setIsLoadingStore(false);
        return;
      }

      setIsLoadingStore(true);
      void (async () => {
        try {
          const loaded = await loadUserMemoryStore(firebaseUser.uid);
          if (userRef.current?.uid !== firebaseUser.uid) return;
          storeRef.current = loaded;
          setStore(loaded);
          setIsLoadingStore(false);

          if (shouldAutoCompressOnIdle(loaded, Date.now())) {
            void triggerCompressionRef.current('startup-idle');
          } else {
            scheduleIdleTimer(loaded);
          }
        } catch (err: unknown) {
          if (userRef.current?.uid !== firebaseUser.uid) return;
          setIsLoadingStore(false);
          setErrorMessage(
            err instanceof Error ? err.message : 'Failed to load your saved cloud memory vault.',
          );
        }
      })();
    });

    return () => {
      unsubscribe();
      clearIdleTimer();
      clearRetryTimer();
    };
  }, [clearIdleTimer, clearRetryTimer, isLocalPreview, scheduleIdleTimer]);

  const handleSignIn = async () => {
    setErrorMessage(null);
    setIsSigningIn(true);
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed';
      if (!msg.includes('popup-closed-by-user')) {
        setErrorMessage(msg);
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    clearIdleTimer();
    clearRetryTimer();
    await signOutUser();
  };

  const handleSendMessage = async (
    rawText: string,
    rawAttachments?: ChatImageAttachment[],
  ): Promise<boolean> => {
    const currentUser = userRef.current;
    const currentStore = storeRef.current;
    if ((!currentUser && !isLocalPreview) || !currentStore) return false;

    const text = rawText.trim();
    const attachments = rawAttachments && rawAttachments.length > 0 ? rawAttachments : undefined;
    if (!text && !attachments) return false;

    setErrorMessage(null);
    setIsSending(true);
    cancelRetryLoop();
    clearIdleTimer();

    const nowIso = new Date().toISOString();
    const userMessage: ChatMessage = {
      id: `msg_${Date.now()}_u`,
      role: 'user',
      text,
      timestamp: nowIso,
      ...(attachments ? { attachments } : {}),
    };

    const withUserStore: MemoryStore = {
      ...currentStore,
      unprocessed_chat: [...currentStore.unprocessed_chat, userMessage],
      last_activity_at: nowIso,
    };
    storeRef.current = withUserStore;
    setStore(withUserStore);

    try {
      if (isLocalPreview || !currentUser) {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text,
            ...(attachments ? { attachments } : {}),
          }),
        });
        const body = (await res.json()) as {
          state?: AppStatePayload;
          assistantMessage?: ChatMessage;
          error?: string;
        };
        if (!res.ok || !body.state?.store) {
          throw new Error(body.error || 'Failed to get response');
        }
        storeRef.current = body.state.store;
        setStore(body.state.store);
        scheduleIdleTimer(body.state.store);
        return true;
      }

      await saveChatMessageToFirestore(currentUser.uid, userMessage, nowIso);
      scheduleIdleTimer(withUserStore);

      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memories: withUserStore.memories,
          unprocessed_chat: withUserStore.unprocessed_chat,
          selected_model: normalizeChatModelId(withUserStore.settings?.selected_model),
          steering_preset: normalizeSteeringPreset(withUserStore.settings?.steering_preset),
          operating_rules: normalizeOperatingRules(withUserStore.settings?.operating_rules),
        }),
      });
      const body = (await res.json()) as { assistantMessage?: ChatMessage; error?: string };
      if (!res.ok || !body.assistantMessage) {
        throw new Error(body.error || 'Failed to get response');
      }

      const assistantMessage = body.assistantMessage;
      const latestAfterChat = storeRef.current ?? withUserStore;
      const withAssistantStore: MemoryStore = {
        ...latestAfterChat,
        unprocessed_chat: [...latestAfterChat.unprocessed_chat, assistantMessage],
        last_activity_at: assistantMessage.timestamp,
      };
      storeRef.current = withAssistantStore;
      setStore(withAssistantStore);

      await saveChatMessageToFirestore(
        currentUser.uid,
        assistantMessage,
        assistantMessage.timestamp,
      );
      scheduleIdleTimer(withAssistantStore);
      return true;
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to send message');
      scheduleIdleTimer(storeRef.current);
      return false;
    } finally {
      setIsSending(false);
    }
  };

  const handleCompressNow = async () => {
    setErrorMessage(null);
    await triggerCompression('manual');
  };

  const handleUpdateMemory = async (id: number, text: string, tags: string[]) => {
    const currentUser = userRef.current;
    const currentStore = storeRef.current;
    if ((!currentUser && !isLocalPreview) || !currentStore) return;

    if (isLocalPreview || !currentUser) {
      const res = await fetch(`/api/memories/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, tags }),
      });
      const payload = (await res.json()) as AppStatePayload & { error?: string };
      if (!res.ok || !payload.store) {
        throw new Error(payload.error || 'Failed to update memory');
      }
      storeRef.current = payload.store;
      setStore(payload.store);
      return;
    }

    const updated = await updateMemoryInFirestore(currentUser.uid, id, text, tags);
    const nextStore: MemoryStore = {
      ...currentStore,
      memories: currentStore.memories.map((m) => (m.id === id ? updated : m)),
    };
    storeRef.current = nextStore;
    setStore(nextStore);
  };

  const handleAddMemory = async (text: string, tags: string[]) => {
    const currentUser = userRef.current;
    const currentStore = storeRef.current;
    if ((!currentUser && !isLocalPreview) || !currentStore) return;

    if (isLocalPreview || !currentUser) {
      const res = await fetch('/api/memories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, tags }),
      });
      const payload = (await res.json()) as AppStatePayload & { error?: string };
      if (!res.ok || !payload.store) {
        throw new Error(payload.error || 'Failed to add memory');
      }
      storeRef.current = payload.store;
      setStore(payload.store);
      return;
    }

    const created = await addMemoryInFirestore(
      currentUser.uid,
      currentStore.next_memory_id,
      text,
      tags,
    );
    const nextStore: MemoryStore = {
      ...currentStore,
      next_memory_id: Math.max(currentStore.next_memory_id + 1, created.id + 1),
      memories: [...currentStore.memories, created],
    };
    storeRef.current = nextStore;
    setStore(nextStore);
  };

  const handleDeleteMemory = async (id: number) => {
    const currentUser = userRef.current;
    const currentStore = storeRef.current;
    if ((!currentUser && !isLocalPreview) || !currentStore) return;

    if (isLocalPreview || !currentUser) {
      const res = await fetch(`/api/memories/${id}`, { method: 'DELETE' });
      const payload = (await res.json()) as AppStatePayload & { error?: string };
      if (!res.ok || !payload.store) {
        throw new Error(payload.error || 'Failed to delete memory');
      }
      storeRef.current = payload.store;
      setStore(payload.store);
      return;
    }

    await deleteMemoryInFirestore(currentUser.uid, id);
    const nextStore: MemoryStore = {
      ...currentStore,
      memories: currentStore.memories.filter((m) => m.id !== id),
    };
    storeRef.current = nextStore;
    setStore(nextStore);
  };

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    const currentUser = userRef.current;
    const currentStore = storeRef.current;
    if ((!currentUser && !isLocalPreview) || !currentStore) return;

    if (isLocalPreview || !currentUser) {
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const payload = (await res.json()) as AppStatePayload & { error?: string };
      if (!res.ok || !payload.store) {
        throw new Error(payload.error || 'Failed to update settings');
      }
      storeRef.current = payload.store;
      setStore(payload.store);
      return;
    }

    const nextSettings: AppSettings = {
      retrieval_capacity:
        patch.retrieval_capacity === 300 || patch.retrieval_capacity === 500
          ? patch.retrieval_capacity
          : patch.retrieval_capacity === 100
            ? 100
            : currentStore.settings.retrieval_capacity,
      mode:
        patch.mode === 'creative' || patch.mode === 'strict'
          ? patch.mode
          : currentStore.settings.mode,
      selected_model: normalizeChatModelId(
        patch.selected_model ?? currentStore.settings.selected_model,
      ),
      steering_preset: normalizeSteeringPreset(
        patch.steering_preset ?? currentStore.settings.steering_preset,
      ),
      operating_rules: normalizeOperatingRules(
        patch.operating_rules !== undefined
          ? patch.operating_rules
          : currentStore.settings.operating_rules,
      ),
      font_scale: normalizeFontScale(
        patch.font_scale !== undefined
          ? patch.font_scale
          : currentStore.settings.font_scale,
      ),
      hide_user_messages:
        patch.hide_user_messages !== undefined
          ? Boolean(patch.hide_user_messages)
          : Boolean(currentStore.settings.hide_user_messages),
      hide_thoughts:
        patch.hide_thoughts !== undefined
          ? Boolean(patch.hide_thoughts)
          : Boolean(currentStore.settings.hide_thoughts),
    };

    await saveSettingsToFirestore(currentUser.uid, nextSettings);
    const nextStore: MemoryStore = {
      ...currentStore,
      settings: nextSettings,
    };
    storeRef.current = nextStore;
    setStore(nextStore);
  };

  const activeAccountLabel = user?.email ?? (isLocalPreview ? 'Local Preview Vault' : null);

  const latestMatchScores = useMemo(() => {
    const messages = store?.unprocessed_chat ?? [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const retrieved = messages[i]?.metadata?.retrieved_memories;
      if (retrieved && retrieved.length > 0) {
        const scores: Record<number, number> = {};
        for (const item of retrieved) {
          scores[item.id] = item.score;
        }
        return scores;
      }
    }
    return {};
  }, [store?.unprocessed_chat]);

  const memoryTagsById = useMemo(() => {
    const map: Record<number, string> = {};
    for (const mem of store?.memories ?? []) {
      if (mem.tags[0]) {
        map[mem.id] = mem.tags[0];
      }
    }
    return map;
  }, [store?.memories]);

  return (
    <div className="relative h-screen w-full overflow-hidden bg-white text-[#0f172a] dark:bg-[#0b0f17] dark:text-slate-100">
      {!authReady || ((user || isLocalPreview) && isLoadingStore) ? (
        <main className="flex h-full items-center justify-center bg-white px-4 dark:bg-[#0b0f17]">
          <div className="flex items-center gap-2.5 text-sm text-slate-600 dark:text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>{!authReady ? 'Checking session...' : 'Loading your memory vault...'}</span>
          </div>
        </main>
      ) : !user && !isLocalPreview ? (
        <main className="flex h-full items-center justify-center bg-white px-4 dark:bg-[#0b0f17]">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 text-center shadow-xs dark:border-slate-800 dark:bg-[#111827]">
            <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50">
              Personal Memory Assistant
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              Sign in with Google to permanently save your semantic memories, reinterpretation
              sessions, chat history, and retrieval settings across every session and refresh.
            </p>
            {errorMessage && (
              <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/70 dark:bg-red-950/50 dark:text-red-200">
                {errorMessage}
              </p>
            )}
            <button
              type="button"
              disabled={isSigningIn}
              onClick={() => void handleSignIn()}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
            >
              {isSigningIn ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <LogIn className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{isSigningIn ? 'Signing in...' : 'Sign in with Google'}</span>
            </button>
          </div>
        </main>
      ) : (
        <>
          <HeaderBar
            memories={store?.memories ?? []}
            sessions={store?.sessions ?? []}
            settings={store?.settings}
            unprocessedCount={store?.unprocessed_chat.length ?? 0}
            compression={compression}
            menuMode={menuMode}
            latestMatchScores={latestMatchScores}
            userEmail={activeAccountLabel}
            authReady={authReady}
            onChangeMenuMode={setMenuMode}
            onCompressNow={() => void handleCompressNow()}
            onAddMemory={handleAddMemory}
            onUpdateMemory={handleUpdateMemory}
            onDeleteMemory={handleDeleteMemory}
            onUpdateSettings={handleUpdateSettings}
            onSignOut={user ? () => void handleSignOut() : undefined}
          />

          <ChatThread
            messages={store?.unprocessed_chat ?? []}
            isSending={isSending}
            memoryCount={store?.memories.length ?? 0}
            memoryTagsById={memoryTagsById}
            errorMessage={errorMessage}
            hideUserMessages={Boolean(store?.settings?.hide_user_messages)}
            hideThoughts={Boolean(store?.settings?.hide_thoughts)}
            onOpenMemory={() => setMenuMode('memory')}
          />

          <InputBar
            disabled={isSending || !store}
            onSend={handleSendMessage}
            onActivity={handleUserActivity}
          />
        </>
      )}
    </div>
  );
}
