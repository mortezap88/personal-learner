import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createInitialStore,
  normalizeChatModelId,
  normalizeFontScale,
  normalizeOperatingRules,
  normalizeSteeringPreset,
} from '../shared/memoryLogic.ts';
import type { MemoryStore } from '../shared/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'memory-store.json');
const TEMP_PATH = path.join(DATA_DIR, 'memory-store.tmp.json');

export async function loadStore(): Promise<MemoryStore> {
  try {
    const raw = await fs.readFile(STORE_PATH, 'utf8');
    if (!raw.trim()) {
      const initial = createInitialStore();
      await saveStore(initial);
      return initial;
    }
    const parsed = JSON.parse(raw) as Partial<MemoryStore>;
    const initial = createInitialStore();
    return {
      next_memory_id:
        typeof parsed.next_memory_id === 'number' && parsed.next_memory_id >= 1
          ? parsed.next_memory_id
          : initial.next_memory_id,
      memories: Array.isArray(parsed.memories) ? parsed.memories : [],
      next_session_id:
        typeof parsed.next_session_id === 'number' && parsed.next_session_id >= 1
          ? parsed.next_session_id
          : initial.next_session_id,
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      unprocessed_chat: Array.isArray(parsed.unprocessed_chat) ? parsed.unprocessed_chat : [],
      last_activity_at:
        typeof parsed.last_activity_at === 'string' && parsed.last_activity_at
          ? parsed.last_activity_at
          : initial.last_activity_at,
      settings: {
        retrieval_capacity:
          parsed.settings?.retrieval_capacity === 300 || parsed.settings?.retrieval_capacity === 500
            ? parsed.settings.retrieval_capacity
            : 100,
        mode: parsed.settings?.mode === 'creative' ? 'creative' : 'strict',
        selected_model: normalizeChatModelId(parsed.settings?.selected_model),
        steering_preset: normalizeSteeringPreset(parsed.settings?.steering_preset),
        operating_rules: normalizeOperatingRules(parsed.settings?.operating_rules),
        font_scale: normalizeFontScale(parsed.settings?.font_scale),
        hide_user_messages: Boolean(parsed.settings?.hide_user_messages),
      },
    };
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      const initial = createInitialStore();
      await saveStore(initial);
      return initial;
    }
    throw err;
  }
}

export async function saveStore(store: MemoryStore): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const serialized = JSON.stringify(store, null, 2);
  await fs.writeFile(TEMP_PATH, serialized, 'utf8');
  await fs.rename(TEMP_PATH, STORE_PATH);
}
