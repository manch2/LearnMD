import { useCallback, useEffect, useState } from 'react';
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
  const [attempt, setAttempt] = useState(0);
  const [stored, setStored] = useState<{
    key: string;
    learnmd: unknown;
    attempt: number;
    decision: GuardDecision;
  } | null>(null);

  // Drop a decision as soon as it stops matching what is being asked, so it can
  // never be reused when the user comes back to an earlier route.
  const isCurrent =
    stored !== null && stored.key === key && stored.learnmd === learnmd && stored.attempt === attempt;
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
      if (!cancelled) setStored({ key, learnmd, attempt, decision });
    };
    void evaluate();
    return () => {
      cancelled = true;
    };
    // `request` is fully described by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [learnmd, key, attempt, instant]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  // Ask again when a plugin says its answer may have changed (sign in, sign out).
  useEffect(() => learnmd.on?.(HOOKS.ACCESS_CHANGED, retry), [learnmd, retry]);

  if (instant) return { status: 'allowed', retry };
  if (!isCurrent) return { status: 'loading', retry };
  return stored.decision.allow
    ? { status: 'allowed', retry }
    : { status: 'denied', decision: stored.decision, retry };
}
