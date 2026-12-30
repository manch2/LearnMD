import { useCallback, useEffect, useRef, useState } from 'react';
import { HOOKS, useLearnMD, type GuardDecision, type GuardRequest } from '@learnmd/core';

export type DeniedDecision = Extract<GuardDecision, { allow: false }>;

export type AccessState =
  | { status: 'loading'; retry: () => void }
  | { status: 'allowed'; retry: () => void }
  | { status: 'denied'; decision: DeniedDecision; retry: () => void };

/** Instances whose `ready` promise has already resolved. */
const readyInstances = new WeakSet<object>();

/**
 * True when the answer is known to be "allowed" without waiting: no guard is
 * registered and no plugin can still register one.
 */
function isOpenInstantly(learnmd: any): boolean {
  if (typeof learnmd.checkAccess !== 'function') return true;
  if (learnmd.plugins?.hasGuards?.()) return false;
  return readyInstances.has(learnmd) || !learnmd.config?.plugins?.length;
}

/**
 * Ask the registered route guards whether something can be shown.
 * Pass `null` to skip the check.
 */
export function useAccess(request: GuardRequest | null): AccessState {
  const learnmd = useLearnMD() as any;
  const key = request
    ? JSON.stringify([request.kind, request.path, request.courseId, request.lessonSlug])
    : '';
  // `generation` is an explicit retry, which starts over; `attempt` asks again
  // while the current decision stays on screen.
  const [generation, setGeneration] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [stored, setStored] = useState<{
    key: string;
    learnmd: unknown;
    generation: number;
    owner: number;
    decision: GuardDecision;
  } | null>(null);
  /** Changes when the stored data passes to someone else. */
  const owner = useRef(0);

  // Drop a decision as soon as it stops matching what is being asked, so it can
  // never be reused when the user comes back to an earlier route.
  const isCurrent =
    stored !== null && stored.key === key && stored.learnmd === learnmd && stored.generation === generation;
  if (stored && !isCurrent) setStored(null);

  const instant = !request || isOpenInstantly(learnmd);

  useEffect(() => {
    if (instant || !request) return;
    let cancelled = false;
    const evaluate = async () => {
      let decision: GuardDecision;
      try {
        await learnmd.ready;
        readyInstances.add(learnmd);
        decision = await learnmd.checkAccess(request);
      } catch (error) {
        console.error('Access check failed:', error);
        decision = { allow: false, reason: 'unavailable' };
      }
      if (cancelled) return;
      setStored((previous) => {
        // Failing to verify again is not a denial: the same person keeps what
        // they were already allowed to see.
        const keep =
          !decision.allow &&
          decision.reason === 'unavailable' &&
          previous?.decision.allow &&
          previous.key === key &&
          previous.learnmd === learnmd &&
          previous.generation === generation &&
          previous.owner === owner.current;
        return keep ? previous : { key, learnmd, generation, owner: owner.current, decision };
      });
    };
    void evaluate();
    return () => {
      cancelled = true;
    };
    // `request` is fully described by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [learnmd, key, generation, attempt, instant]);

  const retry = useCallback(() => setGeneration((value) => value + 1), []);

  useEffect(
    () =>
      learnmd.on?.(HOOKS.DATA_CHANGED, (payload: unknown) => {
        if (!(payload as { courseId?: string } | undefined)?.courseId) owner.current += 1;
      }),
    [learnmd]
  );

  // Ask again when a plugin says its answer may have changed (sign in, sign out).
  useEffect(
    () => learnmd.on?.(HOOKS.ACCESS_CHANGED, () => setAttempt((value) => value + 1)),
    [learnmd]
  );

  if (instant) return { status: 'allowed', retry };
  if (!isCurrent) return { status: 'loading', retry };
  return stored.decision.allow
    ? { status: 'allowed', retry }
    : { status: 'denied', decision: stored.decision, retry };
}
