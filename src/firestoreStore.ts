import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
  type WriteBatch,
} from 'firebase/firestore';
import {
  applyReinterpretationCommit,
  createInitialStore,
  decodeThinkingSummaryWithPlan,
  encodeThinkingSummaryWithPlan,
  normalizeChatModelId,
  normalizeFontScale,
  normalizeOperatingRules,
  normalizeSteeringPreset,
  normalizeTags,
  sanitizeImageAttachments,
  sanitizeWebResearchTrace,
  type ValidatedReinterpretationOperation,
} from '../shared/memoryLogic';
import type {
  AppSettings,
  AppStatePayload,
  ChatMessage,
  ChatMessageMetadata,
  MemoryItem,
  MemoryStore,
  ReinterpretationSession,
  RetrievalCapacity,
  RetrievalMode,
} from '../shared/types';
import { OperationType, db, handleFirestoreError } from './firebase';

const MAX_MEMORY_TEXT_LEN = 2000;
const MAX_CHAT_TEXT_LEN = 32000;
const MAX_TAG_COUNT = 30;
const MAX_TAG_LEN = 64;
const MAX_BATCH_OPS = 400;

function sanitizeMemoryText(text: string): string {
  return text.trim().slice(0, MAX_MEMORY_TEXT_LEN);
}

function sanitizeMemoryTags(tags: string[]): string[] {
  return normalizeTags(tags)
    .map((t) => t.slice(0, MAX_TAG_LEN))
    .filter(Boolean)
    .slice(0, MAX_TAG_COUNT);
}

function sanitizeChatText(text: string): string {
  return text.trim().slice(0, MAX_CHAT_TEXT_LEN);
}

function sanitizeIso(iso: string | undefined): string {
  const trimmed = (iso ?? '').trim();
  if (trimmed.length >= 10 && trimmed.length <= 64) {
    return trimmed;
  }
  return new Date().toISOString().slice(0, 64);
}

function sanitizeMessageId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `msg_${Date.now()}`;
}

function sanitizeMetadata(meta: ChatMessageMetadata): ChatMessageMetadata {
  const model_used = 'Gemini 3.5 Flash-Lite' as const;
  const thinkingLevel =
    meta.thinking_level === 'minimal' ||
    meta.thinking_level === 'low' ||
    meta.thinking_level === 'medium' ||
    meta.thinking_level === 'high'
      ? meta.thinking_level
      : undefined;
  const encodedSummary = encodeThinkingSummaryWithPlan(meta.thinking_summary, meta.decision_plan);
  const sanitizedWeb = sanitizeWebResearchTrace(meta.web_research);
  const compactWeb = sanitizedWeb
    ? {
        ...sanitizedWeb,
        sources: sanitizedWeb.sources.map(({ raw_excerpt: _drop, ...rest }) => rest),
      }
    : undefined;
  return {
    retrieved_memories: meta.retrieved_memories.slice(0, 500).map((m) => ({
      id: Math.max(1, Math.round(m.id)),
      text: sanitizeMemoryText(m.text),
      score: typeof m.score === 'number' && Number.isFinite(m.score) ? m.score : 0,
    })),
    decision_latency_ms: Math.max(0, Math.round(meta.decision_latency_ms || 0)),
    mode: meta.mode === 'creative' ? 'creative' : 'strict',
    retrieval_capacity:
      meta.retrieval_capacity === 300 || meta.retrieval_capacity === 500
        ? meta.retrieval_capacity
        : 100,
    model_used,
    full_profile_triggered: Boolean(meta.full_profile_triggered),
    ...(thinkingLevel ? { thinking_level: thinkingLevel } : {}),
    ...(encodedSummary ? { thinking_summary: encodedSummary } : {}),
    ...(typeof meta.thinking_decision_latency_ms === 'number' &&
    Number.isFinite(meta.thinking_decision_latency_ms)
      ? {
          thinking_decision_latency_ms: Math.max(
            0,
            Math.round(meta.thinking_decision_latency_ms),
          ),
        }
      : {}),
    ...(compactWeb ? { web_research: compactWeb } : {}),
  };
}

function hydrateMetadataFromFirestore(rawMeta: ChatMessageMetadata): ChatMessageMetadata {
  const { thinkingSummary, decisionPlan } = decodeThinkingSummaryWithPlan(rawMeta.thinking_summary);
  const resolvedCapacity: RetrievalCapacity =
    decisionPlan?.retrieval_capacity?.value === 300 ||
    decisionPlan?.retrieval_capacity?.value === 500
      ? decisionPlan.retrieval_capacity.value
      : rawMeta.retrieval_capacity === 300 || rawMeta.retrieval_capacity === 500
        ? rawMeta.retrieval_capacity
        : 100;
  const webResearch = sanitizeWebResearchTrace(rawMeta.web_research);
  return {
    ...rawMeta,
    model_used: 'Gemini 3.5 Flash-Lite',
    retrieval_capacity: resolvedCapacity,
    thinking_summary: thinkingSummary,
    ...(decisionPlan ? { decision_plan: decisionPlan } : {}),
    ...(webResearch ? { web_research: webResearch } : {}),
  };
}

class ChunkedBatchWriter {
  private batches: WriteBatch[] = [writeBatch(db)];
  private counts: number[] = [0];

  getBatch(): WriteBatch {
    const idx = this.batches.length - 1;
    if (this.counts[idx] >= MAX_BATCH_OPS) {
      this.batches.push(writeBatch(db));
      this.counts.push(0);
    }
    const currentIdx = this.batches.length - 1;
    this.counts[currentIdx] += 1;
    return this.batches[currentIdx];
  }

  async commitAll(): Promise<void> {
    for (let i = 0; i < this.batches.length; i++) {
      if (this.counts[i] > 0) {
        await this.batches[i].commit();
      }
    }
  }
}

async function fetchInitialSeedStoreIfNonEmpty(): Promise<MemoryStore> {
  try {
    const res = await fetch('/api/state');
    if (res.ok) {
      const payload = (await res.json()) as AppStatePayload;
      const candidate = payload?.store;
      if (
        candidate &&
        (candidate.memories.length > 0 ||
          candidate.sessions.length > 0 ||
          candidate.unprocessed_chat.length > 0)
      ) {
        return {
          next_memory_id: Math.max(1, candidate.next_memory_id || 1),
          memories: candidate.memories.map((m) => ({
            id: m.id,
            text: sanitizeMemoryText(m.text),
            tags: sanitizeMemoryTags(m.tags),
          })),
          next_session_id: Math.max(1, candidate.next_session_id || 1),
          sessions: candidate.sessions.map((s) => ({
            session_id: s.session_id,
            timestamp: sanitizeIso(s.timestamp),
            added: s.added.slice(0, 200),
            changed: s.changed.slice(0, 200),
            removed: s.removed.slice(0, 200),
          })),
          unprocessed_chat: candidate.unprocessed_chat.map((c) => {
            const attachments = sanitizeImageAttachments(c.attachments);
            return {
              id: sanitizeMessageId(c.id),
              role: c.role,
              text: sanitizeChatText(c.text),
              timestamp: sanitizeIso(c.timestamp),
              ...(attachments.length > 0 ? { attachments } : {}),
              ...(c.metadata ? { metadata: sanitizeMetadata(c.metadata) } : {}),
            };
          }),
          last_activity_at: sanitizeIso(candidate.last_activity_at),
          settings: {
            mode: candidate.settings?.mode === 'creative' ? 'creative' : 'strict',
            retrieval_capacity:
              candidate.settings?.retrieval_capacity === 300 ||
              candidate.settings?.retrieval_capacity === 500
                ? candidate.settings.retrieval_capacity
                : 100,
            selected_model: normalizeChatModelId(candidate.settings?.selected_model),
            steering_preset: normalizeSteeringPreset(candidate.settings?.steering_preset),
            operating_rules: normalizeOperatingRules(candidate.settings?.operating_rules),
            font_scale: normalizeFontScale(candidate.settings?.font_scale),
            hide_user_messages: Boolean(candidate.settings?.hide_user_messages),
            hide_thoughts: Boolean(candidate.settings?.hide_thoughts),
          },
        };
      }
    }
  } catch {
    // Ignore local seed fetch errors and start fresh
  }
  return createInitialStore();
}

export async function loadUserMemoryStore(uid: string): Promise<MemoryStore> {
  const vaultPath = `users/${uid}`;
  const vaultRef = doc(db, 'users', uid);

  let vaultSnap;
  try {
    vaultSnap = await getDoc(vaultRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, vaultPath);
  }

  if (!vaultSnap.exists()) {
    const initial = await fetchInitialSeedStoreIfNonEmpty();
    try {
      const writer = new ChunkedBatchWriter();
      writer.getBatch().set(vaultRef, {
        ownerId: uid,
        next_memory_id: initial.next_memory_id,
        next_session_id: initial.next_session_id,
        last_activity_at: sanitizeIso(initial.last_activity_at),
        retrieval_capacity: initial.settings.retrieval_capacity,
        mode: initial.settings.mode,
        selected_model: normalizeChatModelId(initial.settings.selected_model),
        steering_preset: normalizeSteeringPreset(initial.settings.steering_preset),
        operating_rules: normalizeOperatingRules(initial.settings.operating_rules),
        font_scale: normalizeFontScale(initial.settings.font_scale),
        hide_user_messages: Boolean(initial.settings.hide_user_messages),
        hide_thoughts: Boolean(initial.settings.hide_thoughts),
        updatedAt: serverTimestamp(),
      });

      for (const mem of initial.memories) {
        const memRef = doc(db, 'users', uid, 'memories', String(mem.id));
        writer.getBatch().set(memRef, {
          ownerId: uid,
          id: mem.id,
          text: sanitizeMemoryText(mem.text),
          tags: sanitizeMemoryTags(mem.tags),
          updatedAt: serverTimestamp(),
        });
      }

      for (const sess of initial.sessions) {
        const sessRef = doc(db, 'users', uid, 'sessions', String(sess.session_id));
        writer.getBatch().set(sessRef, {
          ownerId: uid,
          session_id: sess.session_id,
          timestamp: sanitizeIso(sess.timestamp),
          added: sess.added.slice(0, 200),
          changed: sess.changed.slice(0, 200),
          removed: sess.removed.slice(0, 200),
          createdAt: serverTimestamp(),
        });
      }

      for (const msg of initial.unprocessed_chat) {
        const msgId = sanitizeMessageId(msg.id);
        const msgRef = doc(db, 'users', uid, 'messages', msgId);
        const attachments = sanitizeImageAttachments(msg.attachments);
        writer.getBatch().set(msgRef, {
          ownerId: uid,
          id: msgId,
          role: msg.role,
          text: sanitizeChatText(msg.text),
          timestamp: sanitizeIso(msg.timestamp),
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(msg.metadata ? { metadata: sanitizeMetadata(msg.metadata) } : {}),
          createdAt: serverTimestamp(),
        });
      }

      await writer.commitAll();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, vaultPath);
    }
    return initial;
  }

  const vaultData = vaultSnap.data();
  const memoriesPath = `users/${uid}/memories`;
  const sessionsPath = `users/${uid}/sessions`;
  const messagesPath = `users/${uid}/messages`;

  let memSnap;
  try {
    memSnap = await getDocs(
      query(collection(db, 'users', uid, 'memories'), where('ownerId', '==', uid), limit(500)),
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, memoriesPath);
  }

  let sessSnap;
  try {
    sessSnap = await getDocs(
      query(collection(db, 'users', uid, 'sessions'), where('ownerId', '==', uid), limit(500)),
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, sessionsPath);
  }

  let msgSnap;
  try {
    msgSnap = await getDocs(
      query(collection(db, 'users', uid, 'messages'), where('ownerId', '==', uid), limit(500)),
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, messagesPath);
  }

  const memories: MemoryItem[] = memSnap.docs
    .map((d) => {
      const data = d.data();
      return {
        id: Number(data.id),
        text: String(data.text ?? ''),
        tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
      };
    })
    .sort((a, b) => a.id - b.id);

  const sessions: ReinterpretationSession[] = sessSnap.docs
    .map((d) => {
      const data = d.data();
      return {
        session_id: Number(data.session_id),
        timestamp: String(data.timestamp ?? ''),
        added: Array.isArray(data.added) ? data.added : [],
        changed: Array.isArray(data.changed) ? data.changed : [],
        removed: Array.isArray(data.removed) ? data.removed : [],
      };
    })
    .sort((a, b) => a.session_id - b.session_id);

  const unprocessed_chat: ChatMessage[] = msgSnap.docs
    .map((d) => {
      const data = d.data();
      const attachments = sanitizeImageAttachments(data.attachments);
      return {
        id: String(data.id ?? d.id),
        role: (data.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
        text: String(data.text ?? ''),
        timestamp: String(data.timestamp ?? ''),
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(data.metadata
          ? { metadata: hydrateMetadataFromFirestore(data.metadata as ChatMessageMetadata) }
          : {}),
      };
    })
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));

  const cap = vaultData.retrieval_capacity;
  const retrieval_capacity: RetrievalCapacity = cap === 300 || cap === 500 ? cap : 100;
  const mode: RetrievalMode = vaultData.mode === 'creative' ? 'creative' : 'strict';
  const selected_model = normalizeChatModelId(vaultData.selected_model);
  const steering_preset = normalizeSteeringPreset(vaultData.steering_preset);
  const operating_rules = normalizeOperatingRules(vaultData.operating_rules);
  const font_scale = normalizeFontScale(vaultData.font_scale);
  const hide_user_messages = Boolean(vaultData.hide_user_messages);
  const hide_thoughts = Boolean(vaultData.hide_thoughts);

  return {
    next_memory_id: Math.max(1, Number(vaultData.next_memory_id || 1)),
    memories,
    next_session_id: Math.max(1, Number(vaultData.next_session_id || 1)),
    sessions,
    unprocessed_chat,
    last_activity_at: String(vaultData.last_activity_at || new Date().toISOString()),
    settings: {
      retrieval_capacity,
      mode,
      selected_model,
      steering_preset,
      operating_rules,
      font_scale,
      hide_user_messages,
      hide_thoughts,
    },
  };
}

export async function saveChatMessageToFirestore(
  uid: string,
  message: ChatMessage,
  lastActivityAt: string,
): Promise<void> {
  const msgId = sanitizeMessageId(message.id);
  const path = `users/${uid}/messages/${msgId}`;
  try {
    const batch = writeBatch(db);
    const attachments = sanitizeImageAttachments(message.attachments);
    batch.set(doc(db, 'users', uid, 'messages', msgId), {
      ownerId: uid,
      id: msgId,
      role: message.role,
      text: sanitizeChatText(message.text),
      timestamp: sanitizeIso(message.timestamp),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(message.metadata ? { metadata: sanitizeMetadata(message.metadata) } : {}),
      createdAt: serverTimestamp(),
    });
    batch.update(doc(db, 'users', uid), {
      last_activity_at: sanitizeIso(lastActivityAt),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function commitReinterpretationToFirestore(
  uid: string,
  currentStore: MemoryStore,
  ops: ValidatedReinterpretationOperation[],
  snapshotChat: ChatMessage[],
  timestamp: string,
): Promise<MemoryStore> {
  const { nextStore, session } = applyReinterpretationCommit(
    currentStore,
    ops,
    snapshotChat.length,
    timestamp,
  );

  const vaultPath = `users/${uid}`;
  try {
    // Phase 1: Persist memory mutations, session diff, and vault counters FIRST
    const memoryWriter = new ChunkedBatchWriter();
    let nextMemIdCounter = currentStore.next_memory_id;

    for (const op of ops) {
      if (op.op === 'replace' && op.id !== undefined && op.text !== undefined) {
        const memRef = doc(db, 'users', uid, 'memories', String(op.id));
        memoryWriter.getBatch().update(memRef, {
          text: sanitizeMemoryText(op.text),
          tags: sanitizeMemoryTags(op.tags),
          updatedAt: serverTimestamp(),
        });
      } else if (op.op === 'remove' && op.id !== undefined) {
        const memRef = doc(db, 'users', uid, 'memories', String(op.id));
        memoryWriter.getBatch().delete(memRef);
      } else if (op.op === 'add' && op.text !== undefined) {
        const newId = nextMemIdCounter++;
        const memRef = doc(db, 'users', uid, 'memories', String(newId));
        memoryWriter.getBatch().set(memRef, {
          ownerId: uid,
          id: newId,
          text: sanitizeMemoryText(op.text),
          tags: sanitizeMemoryTags(op.tags),
          updatedAt: serverTimestamp(),
        });
      }
    }

    if (session) {
      const sessRef = doc(db, 'users', uid, 'sessions', String(session.session_id));
      memoryWriter.getBatch().set(sessRef, {
        ownerId: uid,
        session_id: session.session_id,
        timestamp: sanitizeIso(session.timestamp),
        added: session.added.slice(0, 200),
        changed: session.changed.slice(0, 200),
        removed: session.removed.slice(0, 200),
        createdAt: serverTimestamp(),
      });

      memoryWriter.getBatch().update(doc(db, 'users', uid), {
        next_memory_id: nextStore.next_memory_id,
        next_session_id: nextStore.next_session_id,
        last_activity_at: sanitizeIso(nextStore.last_activity_at),
        updatedAt: serverTimestamp(),
      });
    }

    await memoryWriter.commitAll();

    // Phase 2: Delete ONLY the snapshot messages after memories & session are safely persisted
    const cleanupWriter = new ChunkedBatchWriter();
    for (const msg of snapshotChat) {
      const msgId = sanitizeMessageId(msg.id);
      cleanupWriter.getBatch().delete(doc(db, 'users', uid, 'messages', msgId));
    }
    await cleanupWriter.commitAll();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, vaultPath);
  }

  return nextStore;
}

export async function saveSettingsToFirestore(
  uid: string,
  settings: AppSettings,
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      retrieval_capacity: settings.retrieval_capacity,
      mode: settings.mode,
      selected_model: normalizeChatModelId(settings.selected_model),
      steering_preset: normalizeSteeringPreset(settings.steering_preset),
      operating_rules: normalizeOperatingRules(settings.operating_rules),
      font_scale: normalizeFontScale(settings.font_scale),
      hide_user_messages: Boolean(settings.hide_user_messages),
      hide_thoughts: Boolean(settings.hide_thoughts),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function saveActivityHeartbeatToFirestore(
  uid: string,
  lastActivityAt: string,
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      last_activity_at: sanitizeIso(lastActivityAt),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateMemoryInFirestore(
  uid: string,
  id: number,
  text: string,
  tags: string[],
): Promise<MemoryItem> {
  const cleanedText = sanitizeMemoryText(text);
  const cleanedTags = sanitizeMemoryTags(tags);
  if (!cleanedText) {
    throw new Error('Memory text cannot be empty');
  }
  const path = `users/${uid}/memories/${id}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'memories', String(id)), {
      text: cleanedText,
      tags: cleanedTags,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
  return { id, text: cleanedText, tags: cleanedTags };
}

export async function addMemoryInFirestore(
  uid: string,
  nextMemoryId: number,
  text: string,
  tags: string[],
): Promise<MemoryItem> {
  const cleanedText = sanitizeMemoryText(text);
  const cleanedTags = sanitizeMemoryTags(tags);
  if (!cleanedText) {
    throw new Error('Memory text cannot be empty');
  }
  const newId = Math.max(1, Math.floor(nextMemoryId));
  const path = `users/${uid}/memories/${newId}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'memories', String(newId)), {
      ownerId: uid,
      id: newId,
      text: cleanedText,
      tags: cleanedTags,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'users', uid), {
      next_memory_id: newId + 1,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
  return { id: newId, text: cleanedText, tags: cleanedTags };
}

export async function deleteMemoryInFirestore(uid: string, id: number): Promise<void> {
  const path = `users/${uid}/memories/${id}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'memories', String(id)));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
