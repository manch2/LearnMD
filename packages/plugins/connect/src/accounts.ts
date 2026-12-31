/**
 * Keeps each user's data apart in a shared browser.
 *
 * The keys LearnMD and other plugins use (`progress:*`, `userProfile`) always
 * hold the current user's data. Other users' data is parked under
 * `connect:stash:<id>` until they sign in again.
 */
import { mergeProgress, type ProgressDocument } from '@learnmd/contract';
import type { LearnMDStorage, UserProfile } from '@learnmd/core';

const OWNER = 'connect:owner';
const SWITCH = 'connect:switch';
const stashKey = (userId: string) => `connect:stash:${encodeURIComponent(userId)}`;

interface Snapshot {
  progress: Record<string, ProgressDocument>;
  profile: UserProfile | null;
}

export async function getOwner(storage: LearnMDStorage): Promise<string | null> {
  return (await storage.get<string>(OWNER)) ?? null;
}

async function activeKeys(storage: LearnMDStorage): Promise<string[]> {
  return (await storage.keys()).filter((key) => key === 'userProfile' || key.startsWith('progress:'));
}

async function readActive(storage: LearnMDStorage): Promise<Snapshot> {
  const snapshot: Snapshot = { progress: {}, profile: null };
  for (const key of await activeKeys(storage)) {
    if (key === 'userProfile') snapshot.profile = await storage.get<UserProfile>(key);
    else {
      const document = await storage.get<ProgressDocument>(key);
      if (document) snapshot.progress[key.slice('progress:'.length)] = document;
    }
  }
  return snapshot;
}

async function writeActive(storage: LearnMDStorage, snapshot: Snapshot): Promise<void> {
  for (const [courseId, document] of Object.entries(snapshot.progress)) {
    await storage.set(`progress:${courseId}`, document);
  }
  if (snapshot.profile) await storage.set('userProfile', snapshot.profile);
}

const unionById = <T extends { id: string }>(a: T[] = [], b: T[] = []) => [
  ...new Map([...b, ...a].map((item) => [item.id, item])).values(),
];

function mergeProfiles(own: UserProfile | null, anonymous: UserProfile | null): UserProfile | null {
  if (!own || !anonymous) return own ?? anonymous;
  const score = Math.max(own.globalScore ?? 0, anonymous.globalScore ?? 0);
  return {
    ...anonymous,
    ...own,
    name: own.name || anonymous.name,
    email: own.email || anonymous.email,
    globalScore: score,
    totalPoints: score,
    badges: unionById(own.badges, anonymous.badges),
    achievements: unionById(own.achievements, anonymous.achievements),
    streak: (anonymous.streak?.longest ?? 0) > (own.streak?.longest ?? 0) ? anonymous.streak : own.streak,
    coursesProgress: { ...anonymous.coursesProgress, ...own.coursesProgress },
  };
}

/** Finish a switch between two identities; safe to repeat if the tab closed halfway. */
async function finishSwitch(storage: LearnMDStorage): Promise<void> {
  const pending = await storage.get<{ to: string | null }>(SWITCH);
  if (!pending) return;
  for (const key of await activeKeys(storage)) await storage.remove(key);
  if (pending.to === null) {
    await storage.remove(OWNER);
  } else {
    const stash = await storage.get<Snapshot>(stashKey(pending.to));
    if (stash) await writeActive(storage, stash);
    await storage.set(OWNER, pending.to);
    await storage.remove(stashKey(pending.to));
  }
  await storage.remove(SWITCH);
}

/**
 * Make `userId` the owner of the active data; `null` signs out. Progress made
 * without an owner goes to the first user who signs in and stops being anonymous.
 * Returns the previous owner. Call it under the data lock.
 */
export async function switchOwner(storage: LearnMDStorage, userId: string | null): Promise<string | null> {
  await finishSwitch(storage);
  const owner = await getOwner(storage);
  if (owner === userId) return userId;

  if (owner !== null) {
    await storage.set(stashKey(owner), await readActive(storage));
    await storage.set(SWITCH, { to: userId });
    await finishSwitch(storage);
  } else if (userId !== null) {
    const stash = await storage.get<Snapshot>(stashKey(userId));
    if (stash) {
      const current = await readActive(storage);
      const progress = { ...stash.progress };
      for (const [courseId, document] of Object.entries(current.progress)) {
        progress[courseId] = progress[courseId] ? mergeProgress(progress[courseId], document) : document;
      }
      await writeActive(storage, { progress, profile: mergeProfiles(stash.profile, current.profile) });
    }
    await storage.set(OWNER, userId);
    await storage.remove(stashKey(userId));
  }
  return owner;
}
