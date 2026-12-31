/**
 * Persisted queue of events and attempts. One storage key per entry, so two tabs
 * never overwrite each other's additions.
 */
import type { AttemptWrite, LearningEvent } from '@learnmd/contract';
import type { LearnMDStorage } from '@learnmd/core';
import { createId } from './util.js';

/** Same order in every language and machine, unlike `localeCompare`. */
const byCode = (a: string, b: string) => Number(a > b) - Number(a < b);

const PREFIX = 'connect:outbox:';
export const OUTBOX_LIMIT = 500;

export type OutboxItem = { kind: 'event'; payload: LearningEvent } | { kind: 'attempt'; payload: AttemptWrite };

export type OutboxEntry = OutboxItem & { owner: string | null; key: string };

let sequence = 0;
const pad = (value: number, size: number) => String(value).padStart(size, '0');

async function entryKeys(storage: LearnMDStorage): Promise<string[]> {
  return (await storage.keys()).filter((key) => key.startsWith(PREFIX)).sort(byCode);
}

export async function enqueue(storage: LearnMDStorage, owner: string | null, item: OutboxItem): Promise<void> {
  const key = `${PREFIX}${pad(Date.now(), 15)}-${pad(sequence++, 8)}-${createId()}`;
  await storage.set(key, { ...item, owner });
  const keys = await entryKeys(storage);
  for (const old of keys.slice(0, Math.max(0, keys.length - OUTBOX_LIMIT))) await storage.remove(old);
}

/** Entries oldest first. */
export async function readOutbox(storage: LearnMDStorage): Promise<OutboxEntry[]> {
  const entries: OutboxEntry[] = [];
  for (const key of await entryKeys(storage)) {
    const value = await storage.get<OutboxEntry>(key);
    if (value) entries.push({ ...value, key });
  }
  return entries;
}

/** Give entries queued before anyone signed in to that user. */
export async function adoptOutbox(storage: LearnMDStorage, userId: string): Promise<void> {
  for (const { key, ...entry } of await readOutbox(storage)) {
    if (entry.owner === null) await storage.set(key, { ...entry, owner: userId });
  }
}
