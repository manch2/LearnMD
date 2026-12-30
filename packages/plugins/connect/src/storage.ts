/**
 * Offline-first storage: every read and write is answered by the wrapped storage;
 * the backend is updated afterwards.
 */
import type { LearnMDStorage } from '@learnmd/core';
import type { Engine } from './engine.js';

type AnyFunction = (...args: any[]) => any;

export function wrapStorage(base: LearnMDStorage, engine: Engine): LearnMDStorage {
  const locked = (method: AnyFunction, after?: (args: any[], result: any) => void) =>
    async (...args: any[]) => {
      const result = await engine.withData(() => method.apply(base, args));
      after?.(args, result);
      return result;
    };
  const syncFirstArgument = (args: any[]) => engine.requestSync(args[0]);

  const after: Record<string, ((args: any[], result: any) => void) | undefined> = {
    getCourseProgress: ([courseId]) => engine.pull(courseId),
    saveCourseProgress: ([progress]) => engine.requestSync(progress.courseId),
    updateLessonProgress: syncFirstArgument,
    completeLesson: syncFirstArgument,
    trackTimeSpent: syncFirstArgument,
    importData: ([data]) => Object.keys(data?.courseProgress ?? {}).forEach((id) => engine.requestSync(id)),
  };
  const plain = [
    'get', 'set', 'remove', 'clear', 'getUserProfile', 'saveUserProfile', 'getAllCourseProgress',
    'getLessonProgress', 'resetCourseProgress', 'clearAllProgress', 'exportData',
  ];
  const cache = new Map<PropertyKey, unknown>();

  return new Proxy(base, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      if (!cache.has(property)) {
        const name = String(property);
        let method: AnyFunction;
        if (name === 'keys') {
          // Connector bookkeeping, including other users' parked data, stays private.
          method = async () =>
            (await engine.withData(() => base.keys())).filter((key) => !key.startsWith('connect:'));
        } else if (name in after || plain.includes(name)) {
          method = locked(value as AnyFunction, after[name]);
        } else {
          method = (value as AnyFunction).bind(target);
        }
        cache.set(property, method);
      }
      return cache.get(property);
    },
  });
}
