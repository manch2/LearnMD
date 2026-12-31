import { useCallback, useEffect, useRef, useState } from 'react';
import { HOOKS, useLearnMD } from '@learnmd/core';

export interface DataVersion {
  /** Changes when the data may belong to someone else: drop everything derived from it. */
  epoch: number;
  /** Changes whenever stored data must be read again. */
  revision: number;
  /** Updated as soon as the event arrives, before React renders again. */
  latest: { current: { epoch: number; revision: number } };
}

/**
 * Follows `HOOKS.DATA_CHANGED`. An event without a `courseId` replaced the data
 * as a whole (sign in, sign out); one with a `courseId` updated that course.
 */
export function useDataVersion(courseId?: string): DataVersion {
  const learnmd = useLearnMD() as any;
  const latest = useRef({ epoch: 0, revision: 0 });
  const [version, setVersion] = useState(latest.current);
  const on = learnmd.on;

  useEffect(
    () =>
      on?.(HOOKS.DATA_CHANGED, (payload: unknown) => {
        const changed = (payload as { courseId?: string } | undefined)?.courseId;
        if (changed && courseId && changed !== courseId) return;
        latest.current = {
          epoch: latest.current.epoch + (changed ? 0 : 1),
          revision: latest.current.revision + 1,
        };
        setVersion(latest.current);
      }),
    [on, courseId]
  );

  return { ...version, latest };
}

/**
 * Data read from storage, read again when it changes or `key`/`refreshOn` do.
 * It is `undefined` until it has been read for the current key and owner, and a
 * read started before a change is ignored.
 */
export function useStoredData<T>(
  key: string,
  read: () => Promise<T>,
  { version, refreshOn }: { version: DataVersion; refreshOn?: unknown }
): { data: T | undefined; refresh: () => Promise<void> } {
  const { epoch, revision, latest } = version;
  const [stored, setStored] = useState<{ key: string; epoch: number; data: T } | null>(null);
  const readRef = useRef(read);
  readRef.current = read;
  const keyRef = useRef(key);
  keyRef.current = key;

  const refresh = useCallback(async () => {
    const started = { key: keyRef.current, ...latest.current };
    const data = await readRef.current();
    if (
      started.key !== keyRef.current ||
      started.epoch !== latest.current.epoch ||
      started.revision !== latest.current.revision
    ) {
      return;
    }
    setStored({ key: started.key, epoch: started.epoch, data });
  }, [latest]);

  useEffect(() => {
    refresh().catch(console.error);
  }, [refresh, key, epoch, revision, refreshOn]);

  const current = stored && stored.key === key && stored.epoch === epoch ? stored.data : undefined;
  return { data: current, refresh };
}
