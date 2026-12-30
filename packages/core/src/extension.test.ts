import { describe, expect, it, vi } from 'vitest';
import { createLearnMD, HOOKS } from './index';
import type { LearnMDStorage, Plugin } from './types';

function memoryStorage(): LearnMDStorage {
  const progress: Record<string, any> = {};
  return {
    get: async () => null, set: async () => {}, remove: async () => {}, clear: async () => {}, keys: async () => [],
    getUserProfile: async () => null, saveUserProfile: async () => {},
    getCourseProgress: async (id) => progress[id] ?? null,
    saveCourseProgress: async (p) => { progress[p.courseId] = p; },
    getAllCourseProgress: async () => progress,
    getLessonProgress: async () => null, updateLessonProgress: async () => {},
    completeLesson: async (id, slug) => {
      progress[id] ??= { courseId: id, lessons: {}, completedLessons: [], totalPoints: 0, badges: [], startedAt: 1, lastAccessedAt: 1 };
      if (!progress[id].completedLessons.includes(slug)) progress[id].completedLessons.push(slug);
    },
  } as LearnMDStorage;
}
const plugin = (over: Partial<Plugin>): Plugin => ({ name: 'p', version: '1', onLoad: () => {}, ...over });

describe('extension points', () => {
  it('uses the configured storage and lets plugins wrap it', () => {
    const base = memoryStorage();
    const wrapped = { ...base };
    const createStorage = vi.fn(() => wrapped);
    const app = createLearnMD({ gamification: false, storage: base, plugins: [plugin({ createStorage })] });
    expect(createStorage).toHaveBeenCalledWith(base);
    expect(app.storage).toBe(wrapped);
  });

  it('fires app:init only after asynchronous plugins load', async () => {
    const init = vi.fn();
    const app = createLearnMD({
      gamification: false, storage: memoryStorage(),
      plugins: [plugin({ onLoad: async (ctx) => {
        await new Promise((r) => setTimeout(r, 5));
        ctx.registerHook(HOOKS.APP_INIT, init);
      } })],
    });
    expect(init).not.toHaveBeenCalled();
    await app.ready;
    expect(init).toHaveBeenCalledOnce();
  });

  it('allows by default, stops at the first denial and denies when a guard fails', async () => {
    const request = { kind: 'course' as const, path: '/courses/a', courseId: 'a' };
    const app = createLearnMD({ gamification: false, storage: memoryStorage() });
    expect(await app.checkAccess(request)).toEqual({ allow: true });

    const never = vi.fn();
    app.plugins.registerGuard({ name: 'late', order: 2, canAccess: never });
    app.plugins.registerGuard({ name: 'first', order: 1, canAccess: () => ({ allow: false, reason: 'forbidden' }) });
    expect(await app.checkAccess(request)).toEqual({ allow: false, reason: 'forbidden' });
    expect(never).not.toHaveBeenCalled();

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = createLearnMD({ gamification: false, storage: memoryStorage() });
    broken.plugins.registerGuard({ name: 'down', canAccess: () => { throw new Error('offline'); } });
    expect(await broken.checkAccess(request)).toEqual({ allow: false, reason: 'unavailable' });
  });

  it('announces course completion once and stops notifying after unsubscribing', async () => {
    const app = createLearnMD({ gamification: false, storage: memoryStorage() });
    const done = vi.fn();
    const off = app.on(HOOKS.COURSE_COMPLETE, done);
    await app.completeLesson('a', 'one', { totalLessons: 2 });
    expect(done).not.toHaveBeenCalled();
    await app.completeLesson('a', 'two', { totalLessons: 2 });
    await app.completeLesson('a', 'two', { totalLessons: 2 });
    expect(done).toHaveBeenCalledOnce();
    off();
    await app.emit(HOOKS.COURSE_COMPLETE, {});
    expect(done).toHaveBeenCalledOnce();
  });

  it('does not count lessons that left the course towards completion', async () => {
    const app = createLearnMD({ gamification: false, storage: memoryStorage() });
    const done = vi.fn();
    app.on(HOOKS.COURSE_COMPLETE, done);
    await app.completeLesson('a', 'removed', { lessons: ['removed', 'two'] });
    await app.completeLesson('a', 'one', { lessons: ['one', 'two'] });
    expect(done).not.toHaveBeenCalled();
    expect((await app.storage.getCourseProgress('a'))?.progressPercentage).toBe(50);
    await app.completeLesson('a', 'two', { lessons: ['one', 'two'] });
    expect(done).toHaveBeenCalledOnce();
  });

  it('finishes a course whose lessons were completed on different devices', async () => {
    const storage = memoryStorage();
    const app = createLearnMD({ gamification: false, storage });
    const done = vi.fn();
    app.on(HOOKS.COURSE_COMPLETE, done);
    const lesson = (lessonSlug: string, completedAt: number) => ({ lessonSlug, completed: true, completedAt, timeSpent: 0, lastAccessedAt: completedAt });
    await storage.saveCourseProgress({
      courseId: 'a', lessons: { one: lesson('one', 5), two: lesson('two', 9) }, completedLessons: ['one', 'two'],
      totalPoints: 0, badges: [], startedAt: 1, lastAccessedAt: 9,
    });
    expect(await app.reconcileCompletion('a', ['one', 'two', 'three'])).toBe(false);
    expect(await app.reconcileCompletion('a', [])).toBe(false);
    expect(await app.reconcileCompletion('a', ['one', 'two'])).toBe(true);
    expect((await storage.getCourseProgress('a'))?.completedAt).toBe(9);
    expect(await app.reconcileCompletion('a', ['one', 'two'])).toBe(false);
    expect(done).toHaveBeenCalledOnce();
  });

  it('delivers notifications sent before anyone was listening, once', async () => {
    const app = createLearnMD({ gamification: false, storage: memoryStorage() });
    await app.emit(HOOKS.NOTIFY, { level: 'info', message: 'early' });
    const first = vi.fn();
    app.on(HOOKS.NOTIFY, first);
    const second = vi.fn();
    app.on(HOOKS.NOTIFY, second);
    await Promise.resolve();
    expect(first.mock.calls).toEqual([[{ level: 'info', message: 'early' }]]);
    expect(second).not.toHaveBeenCalled();
  });

  it('waits for guards that are registered late', async () => {
    const app = createLearnMD({ gamification: false, storage: memoryStorage(), plugins: [plugin({ onLoad: async (ctx) => {
      await new Promise((r) => setTimeout(r, 5));
      ctx.registerGuard!({ name: 'late', canAccess: () => ({ allow: false, reason: 'forbidden' }) });
    } })] });
    expect(await app.checkAccess({ kind: 'page', path: '/x' })).toEqual({ allow: false, reason: 'forbidden' });
  });

  it('loads a plugin once even if it is listed twice', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onLoad = vi.fn(async () => {});
    await createLearnMD({ gamification: false, storage: memoryStorage(), plugins: [plugin({ onLoad }), plugin({ onLoad })] }).ready;
    expect(onLoad).toHaveBeenCalledOnce();
  });

  it('does not wait forever for a plugin that hangs', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = createLearnMD({ gamification: false, storage: memoryStorage(), plugins: [plugin({ onLoad: () => new Promise(() => {}) })] });
    const ready = vi.fn();
    void app.ready.then(ready);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(ready).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(ready).toHaveBeenCalled();
    vi.useRealTimers();
  });
});
