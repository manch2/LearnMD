import { HOOKS, StorageManager, createLearnMD, type AppNotification, type LearnMDStorage } from '@learnmd/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectPlugin, type ConnectOptions } from './index';
import { OUTBOX_LIMIT, enqueue, readOutbox } from './outbox';
import { createBackend } from './test-backend';
import { matchPath } from './util';

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, useState: () => [0, () => undefined], useEffect: () => undefined };
});

type Backend = ReturnType<typeof createBackend>;

const plugins: ConnectPlugin[] = [];
let notes: AppNotification[] = [];

beforeEach(() => {
  localStorage.clear();
  notes = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  plugins.splice(0).forEach((plugin) => plugin.onUnload());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function start(backend: Backend, options: Partial<ConnectOptions> = {}, language = 'en') {
  const plugin = new ConnectPlugin({ baseUrl: 'https://cursos.example.com/api', fetch: backend.fetch, ...options });
  plugins.push(plugin);
  const app = createLearnMD({ plugins: [plugin], defaultLanguage: language, gamification: false });
  app.on(HOOKS.NOTIFY, (note) => void notes.push(note as AppNotification));
  await app.ready;
  await plugin.whenIdle();
  return { app, plugin, idle: () => plugin.whenIdle() };
}

/** What a browser does when the connection returns. */
async function reconnect(idle: () => Promise<void>) {
  window.dispatchEvent(new Event('online'));
  await idle();
}

const quiz = { courseId: 'git', lessonSlug: 'intro', quizId: 'q1' };
const submit = { ...quiz, score: 80, passed: true };
const remoteDocument = (completed: string[]) => ({
  courseId: 'git',
  lessons: Object.fromEntries(completed.map((slug) => [slug, { lessonSlug: slug, completed: true, timeSpent: 0, lastAccessedAt: 5 }])),
  completedLessons: completed,
  totalPoints: 0,
  badges: [],
  startedAt: 1,
  lastAccessedAt: 5,
});
const serverLessons = (backend: Backend, key = 'ana/git') => backend.state.progress.get(key)?.progress.completedLessons;
const queued = () => readOutbox(new StorageManager());
function memory(): LearnMDStorage {
  const data = new Map<string, unknown>();
  return {
    set: async (key: string, value: unknown) => void data.set(key, value),
    get: async (key: string) => data.get(key) ?? null,
    remove: async (key: string) => void data.delete(key),
    keys: async () => [...data.keys()],
  } as unknown as LearnMDStorage;
}
const noteIds = () => notes.map((note) => note.id);

describe('discovery and requests', () => {
  it('discovers first, sends cookies and marks state-changing requests', async () => {
    const backend = createBackend();
    const { app, idle } = await start(backend);
    await app.completeLesson('git', 'intro');
    await app.emit(HOOKS.LESSON_START, { courseId: 'git', lessonSlug: 'intro' });
    await idle();

    expect(backend.calls[0].path).toBe('/.well-known/learnmd.json');
    expect(backend.calls.every((call) => call.credentials === 'include')).toBe(true);
    const writes = backend.calls.filter((call) => call.method !== 'GET');
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every((call) => call.headers['X-LearnMD-Contract'] === '0.1')).toBe(true);
    expect(backend.calls.map((call) => call.query.toString()).join('')).not.toContain('ana');
  });

  it('uses only announced capabilities and honours options that turn them off', async () => {
    const backend = createBackend({ capabilities: ['session', 'events'] });
    const { app, idle } = await start(backend, { events: false });
    await app.completeLesson('git', 'intro');
    await app.emit(HOOKS.AFTER_QUIZ_SUBMIT, submit);
    await idle();
    expect(backend.calls.map((call) => call.path)).toEqual(['/.well-known/learnmd.json', '/session']);
    expect(await queued()).toHaveLength(0);
  });

  it.each(['0.2', '1.1'])('disables remote features once for contract %s', async (contract) => {
    const backend = createBackend({ contract });
    const { app, idle } = await start(backend, { guards: [{ match: '/courses/private', require: 'session' }] });
    await app.completeLesson('git', 'intro');
    await reconnect(idle);
    expect(backend.calls).toHaveLength(1);
    expect(noteIds()).toEqual(['connect:incompatible']);
    expect((await app.storage.getCourseProgress('git'))?.completedLessons).toEqual(['intro']);
    expect(await app.checkAccess({ kind: 'course', path: '/courses/private' })).toMatchObject({ reason: 'unavailable' });
  });

  it('gives up on a request that takes too long', async () => {
    const backend = createBackend({ hang: true });
    const { app } = await start(backend, { timeoutMs: 20, guards: [{ match: '/p', require: 'session' }] });
    expect(await app.checkAccess({ kind: 'page', path: '/p' })).toEqual({ allow: false, reason: 'unavailable' });
  });

  it('can stay silent', async () => {
    await start(createBackend({ contract: '9.0' }), { notifications: false });
    expect(notes).toEqual([]);
  });
});

describe('progress', () => {
  it('pushes completions and merges what another device saved', async () => {
    const backend = createBackend();
    const { app, idle } = await start(backend);
    await app.completeLesson('git', 'intro');
    await idle();
    expect(serverLessons(backend)).toEqual(['intro']);

    backend.store('ana', remoteDocument(['branches']));
    const updates = vi.fn();
    app.on(HOOKS.PROGRESS_UPDATE, updates);
    await app.completeLesson('git', 'merge');
    await idle();
    expect(serverLessons(backend)).toEqual(['branches', 'intro', 'merge']);
    expect((await app.storage.getCourseProgress('git'))?.completedLessons).toEqual(['branches', 'intro', 'merge']);
    expect(updates).toHaveBeenCalled();
  });

  it('pulls a course this browser has never seen when it is opened', async () => {
    const backend = createBackend();
    backend.store('ana', remoteDocument(['intro']));
    const { app, idle } = await start(backend);
    expect(await app.storage.getCourseProgress('git')).toBeNull();
    await idle();
    expect((await app.storage.getCourseProgress('git'))?.completedLessons).toEqual(['intro']);
    expect(backend.sent('PUT', '/progress')).toHaveLength(0);
  });

  it('merges with the current document after a conflict, a bounded number of times', async () => {
    const backend = createBackend();
    let raced = false;
    backend.state.fail = (method) => {
      if (method === 'PUT' && !raced) {
        raced = true;
        backend.store('ana', remoteDocument(['other']));
      }
      return undefined;
    };
    backend.store('ana', remoteDocument([]));
    const { app, idle } = await start(backend);
    await app.completeLesson('git', 'intro');
    await idle();
    expect(serverLessons(backend)).toEqual(['intro', 'other']);

    backend.state.fail = (method) => (method === 'PUT' ? 409 : undefined);
    const before = backend.sent('PUT', '/progress').length;
    await app.completeLesson('git', 'again');
    await idle();
    expect(backend.sent('PUT', '/progress').length - before).toBe(3);
  });

  it('keeps working offline and says when the progress is saved again', async () => {
    const backend = createBackend();
    const { app, idle } = await start(backend);
    backend.state.down = true;
    await expect(app.completeLesson('git', 'intro')).resolves.toBeUndefined();
    await idle();
    expect((await app.storage.getCourseProgress('git'))?.completedLessons).toEqual(['intro']);

    backend.state.down = false;
    await reconnect(idle);
    expect(serverLessons(backend)).toEqual(['intro']);
    expect(noteIds()).toEqual(['connect:offline', 'connect:resynced']);
  });

  it('retries by itself with a growing delay', async () => {
    vi.useFakeTimers();
    const backend = createBackend({ down: true });
    const plugin = new ConnectPlugin({ baseUrl: 'https://cursos.example.com/api', fetch: backend.fetch });
    plugins.push(plugin);
    createLearnMD({ plugins: [plugin], gamification: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(backend.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(backend.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(backend.calls).toHaveLength(3);
  });

  it('delegates other storage methods and hides its own keys', async () => {
    const { app, idle } = await start(createBackend());
    const storage = app.storage as any;
    await storage.trackTimeSpent('git', 'intro', 30);
    await idle();
    expect((await storage.getLessonProgress('git', 'intro')).timeSpent).toBe(30);
    expect(storage.indexedDB).toBeDefined();
    expect((await storage.keys()).some((key: string) => key.startsWith('connect:'))).toBe(false);
    await storage.resetCourseProgress('git');
    expect(await storage.getLessonProgress('git', 'intro')).toBeNull();
  });
});

describe('users sharing a browser', () => {
  it('gives anonymous progress to the first user and keeps users apart', async () => {
    const backend = createBackend({ user: null });
    const { app, plugin, idle } = await start(backend);
    await app.completeLesson('git', 'anonymous');
    await idle();
    expect(backend.sent('PUT', '/progress')).toHaveLength(0);

    backend.state.user = { id: 'ana', name: 'Ana' };
    await reconnect(idle);
    expect(serverLessons(backend)).toEqual(['anonymous']);
    expect((await app.storage.getUserProfile())?.name).toBe('Ana');

    await plugin.signOut();
    await idle();
    expect(await app.storage.getCourseProgress('git')).toBeNull();
    expect(await app.storage.getUserProfile()).toBeNull();

    backend.state.user = { id: 'bob', name: 'Bob' };
    await reconnect(idle);
    await app.completeLesson('git', 'bobs');
    await idle();
    expect(serverLessons(backend, 'bob/git')).toEqual(['bobs']);
    expect(serverLessons(backend)).toEqual(['anonymous']);

    // Ana returns without signing out Bob first: the session simply changed.
    backend.state.user = { id: 'ana' };
    await reconnect(idle);
    expect((await app.storage.getCourseProgress('git'))?.completedLessons).toEqual(['anonymous']);
    expect((await app.storage.getUserProfile())?.name).toBe('Ana');
  });

  it('does not overwrite a name the user chose', async () => {
    const backend = createBackend({ user: null });
    const { app, idle } = await start(backend);
    await app.storage.saveUserProfile({
      id: 'user-1', name: 'Anita', globalScore: 0, totalPoints: 0, badges: [], coursesProgress: {},
      streak: { current: 0, longest: 0, lastActiveDate: '' }, achievements: [], createdAt: 1, updatedAt: 1,
    });
    backend.state.user = { id: 'ana', name: 'Ana', email: 'ana@example.com' };
    await reconnect(idle);
    expect(await app.storage.getUserProfile()).toMatchObject({ name: 'Anita', email: 'ana@example.com' });
  });

  it('keeps data and warns once when the session expires', async () => {
    const backend = createBackend();
    const { app, idle } = await start(backend);
    backend.state.user = null;
    await app.completeLesson('git', 'intro');
    await idle();
    await reconnect(idle);
    expect(noteIds()).toEqual(['connect:expired']);
    expect((await app.storage.getCourseProgress('git'))?.completedLessons).toEqual(['intro']);

    backend.state.user = { id: 'ana' };
    await reconnect(idle);
    expect(serverLessons(backend)).toEqual(['intro']);
  });

  it('stays signed in when the logout request fails', async () => {
    const backend = createBackend();
    const { app, plugin } = await start(backend);
    await app.completeLesson('git', 'intro');
    backend.state.fail = (_method, path) => (path === '/session/logout' ? 500 : undefined);
    await plugin.signOut();
    expect(noteIds()).toContain('connect:logoutFailed');
    expect(await app.storage.getCourseProgress('git')).not.toBeNull();
  });
});

describe('events and attempts', () => {
  it('sends the events of a visit in order', async () => {
    const backend = createBackend();
    const { app, idle } = await start(backend);
    await app.emit(HOOKS.COURSE_START, { courseId: 'git' });
    await app.emit(HOOKS.LESSON_START, { courseId: 'git', lessonSlug: 'intro' });
    await app.emit(HOOKS.AFTER_QUIZ_SUBMIT, submit);
    await app.completeLesson('git', 'intro', { totalLessons: 1 });
    await idle();
    expect(backend.state.events.map((event) => event.type)).toEqual([
      'course.started', 'lesson.started', 'quiz.submitted', 'lesson.completed', 'course.completed',
    ]);
    expect(new Set(backend.state.events.map((event) => event.id)).size).toBe(5);
    expect(backend.state.attempts).toHaveLength(1);
    expect(await queued()).toHaveLength(0);
  });

  it('survives a reload while offline', async () => {
    const backend = createBackend({ down: true });
    const first = await start(backend);
    await first.app.emit(HOOKS.LESSON_START, { courseId: 'git', lessonSlug: 'intro' });
    await first.idle();
    first.plugin.onUnload();

    backend.state.down = false;
    await start(backend);
    expect(backend.state.events.map((event) => event.type)).toEqual(['lesson.started']);
  });

  it.each([
    [500, 1],
    [429, 1],
    [408, 1],
    [401, 1],
    [400, 0],
    [403, 0],
  ])('after a %i keeps %i entries', async (status, kept) => {
    const backend = createBackend({ fail: (_method, path) => (path === '/events' ? status : undefined) });
    const { app, idle } = await start(backend);
    await app.emit(HOOKS.LESSON_START, { courseId: 'git', lessonSlug: 'intro' });
    await idle();
    expect(await queued()).toHaveLength(kept);
  });

  it('does not loop when the session looks fine but requests answer 401', async () => {
    const backend = createBackend({ fail: (method, path) => (path === '/events' || method === 'PUT' ? 401 : undefined) });
    const { app, idle } = await start(backend);
    await app.emit(HOOKS.LESSON_START, { courseId: 'git', lessonSlug: 'intro' });
    await app.completeLesson('git', 'intro');
    await idle();
    expect(backend.sent('POST', '/events').length).toBeLessThan(4);
    expect(await queued()).not.toHaveLength(0);
  });

  it('drops only the event the backend rejects', async () => {
    const backend = createBackend({ down: true });
    const { app, idle } = await start(backend);
    for (const lessonSlug of ['a', 'bad', 'c']) await app.emit(HOOKS.LESSON_START, { courseId: 'git', lessonSlug });
    await idle();
    backend.state.down = false;
    backend.state.fail = (_method, path, body) =>
      path === '/events' && body.events.some((event: any) => event.lessonSlug === 'bad') ? 400 : undefined;
    await reconnect(idle);
    expect(backend.state.events.map((event) => event.lessonSlug)).toEqual(['a', 'c']);
  });

  it('bounds the queue, oldest first out, and keeps concurrent additions', async () => {
    const storage = memory();
    const item = (id: number) => ({ kind: 'event' as const, payload: { id: String(id), type: 'lesson.started' as const, courseId: 'git', occurredAt: '' } });
    await Promise.all([enqueue(storage, null, item(0)), enqueue(storage, null, item(1))]);
    expect(await readOutbox(storage)).toHaveLength(2);
    for (let id = 2; id < OUTBOX_LIMIT + 3; id++) await enqueue(storage, null, item(id));
    const entries = await readOutbox(storage);
    expect(entries).toHaveLength(OUTBOX_LIMIT);
    expect(entries[0].payload.id).toBe('3');
  });

  it('blocks a quiz without attempts left, counting the queued ones', async () => {
    const backend = createBackend({ maxAttempts: 2 });
    const { app, idle } = await start(backend);
    expect(await app.emit(HOOKS.BEFORE_QUIZ_SUBMIT, quiz)).toEqual([]);
    await app.emit(HOOKS.AFTER_QUIZ_SUBMIT, submit);
    await idle();
    expect(await app.emit(HOOKS.BEFORE_QUIZ_SUBMIT, quiz)).toEqual([]);

    backend.state.down = true;
    await app.emit(HOOKS.AFTER_QUIZ_SUBMIT, submit);
    await idle();
    expect(await app.emit(HOOKS.BEFORE_QUIZ_SUBMIT, quiz)).toEqual([
      { allow: false, message: 'You have no attempts left for this quiz.' },
    ]);
    expect(noteIds()).toContain('connect:exhausted');
  });

  it('asks the backend, so a limit reached on another device blocks too', async () => {
    const backend = createBackend({ maxAttempts: 1 });
    backend.state.attempts.push({ id: 'other-device', userId: 'ana', courseId: 'git', quizId: 'q1' });
    const { app } = await start(backend, {}, 'es');
    expect((await app.emit(HOOKS.BEFORE_QUIZ_SUBMIT, quiz))[0]).toMatchObject({
      allow: false,
      message: 'No te quedan intentos para este cuestionario.',
    });
    expect(backend.sent('GET', '/attempts')[0].query.toString()).toBe('courseId=git&quizId=q1');

    backend.state.maxAttempts = 2; // The organization raised the limit.
    expect(await app.emit(HOOKS.BEFORE_QUIZ_SUBMIT, quiz)).toEqual([]);
  });

  it('allows and queues when the backend cannot be reached', async () => {
    const { app, idle } = await start(createBackend({ down: true }));
    expect(await app.emit(HOOKS.BEFORE_QUIZ_SUBMIT, quiz)).toEqual([]);
    await app.emit(HOOKS.AFTER_QUIZ_SUBMIT, submit);
    await idle();
    expect((await queued()).map((entry) => entry.kind)).toEqual(['event', 'attempt']);
  });
});

describe('guards', () => {
  const guards: ConnectOptions['guards'] = [
    { match: '/courses/onboarding/*', require: 'session' },
    { match: '/courses/paid', require: 'access' },
  ];
  const open = { kind: 'course' as const, path: '/courses/git' };
  const onboarding = { kind: 'lesson' as const, path: '/courses/onboarding/intro' };
  const paid = { kind: 'course' as const, path: '/courses/paid', courseId: 'paid' };

  it('matches route globs', () => {
    expect(matchPath('/courses/a/*', '/courses/a')).toBe(true);
    expect(matchPath('/courses/a/*', '/courses/a/b/c?x=1')).toBe(true);
    expect(matchPath('/courses/a/*', '/courses/ab')).toBe(false);
    expect(matchPath('/courses/*/quiz', '/courses/a/quiz')).toBe(true);
    expect(matchPath('/courses/*/quiz', '/courses/a/b/quiz')).toBe(false);
  });

  it('asks for a session and builds the way back', async () => {
    const backend = createBackend({ user: null });
    const { app } = await start(backend, { guards });
    expect(await app.checkAccess(open)).toEqual({ allow: true });
    const decision = (await app.checkAccess(onboarding)) as { reason: string; loginUrl: string };
    expect(decision.reason).toBe('unauthenticated');
    expect(new URL(decision.loginUrl).searchParams.get('returnTo')).toBe(window.location.href);
  });

  it('asks the backend for access, caches briefly and forgets on logout', async () => {
    const backend = createBackend({ access: () => ({ allow: false, reason: 'forbidden', message: 'No' }) });
    const { app, plugin } = await start(backend, { guards });
    expect(await app.checkAccess(paid)).toEqual({ allow: false, reason: 'forbidden', message: 'No' });
    await app.checkAccess(paid);
    expect(backend.sent('GET', '/access')).toHaveLength(1);
    await plugin.signOut();
    backend.state.user = { id: 'bob' };
    await app.checkAccess(paid);
    expect(backend.sent('GET', '/access')).toHaveLength(2);
  });

  it('closes protected routes, not public ones, when the backend is unreachable', async () => {
    const { app } = await start(createBackend({ down: true }), { guards });
    expect(await app.checkAccess(open)).toEqual({ allow: true });
    expect(await app.checkAccess(onboarding)).toEqual({ allow: false, reason: 'unavailable' });
    expect(await app.checkAccess(paid)).toEqual({ allow: false, reason: 'unavailable' });
  });

  it('denies as unavailable when the access request fails', async () => {
    const { app } = await start(createBackend({ fail: (_m, path) => (path === '/access' ? 500 : undefined) }), { guards });
    expect(await app.checkAccess(paid)).toEqual({ allow: false, reason: 'unavailable' });
  });
});

describe('access changes', () => {
  const guards: ConnectOptions['guards'] = [{ match: '/p', require: 'session' }];
  const request = { kind: 'page' as const, path: '/p' };

  it('announces sign in, sign out, expiry and recovery', async () => {
    const backend = createBackend({ down: true });
    const { app, plugin, idle } = await start(backend, { guards });
    const changed = vi.fn(() => void app.checkAccess(request));
    app.on(HOOKS.ACCESS_CHANGED, changed);
    const expectChange = async (act: () => Promise<unknown>) => {
      changed.mockClear();
      await act();
      await idle();
      expect(changed).toHaveBeenCalled();
    };

    expect(await app.checkAccess(request)).toEqual({ allow: false, reason: 'unavailable' });
    backend.state.down = false;
    backend.state.user = null;
    await expectChange(() => reconnect(idle)); // reachable again after a denial
    await expectChange(async () => ((backend.state.user = { id: 'ana' }), reconnect(idle)));
    await expectChange(async () => ((backend.state.user = null), reconnect(idle))); // expired
    await expectChange(async () => ((backend.state.user = { id: 'ana' }), reconnect(idle)));
    await expectChange(() => plugin.signOut());
  });

  it('registers the guard at once and answers within the timeout', async () => {
    const backend = createBackend({ hang: true });
    const plugin = new ConnectPlugin({ baseUrl: 'https://cursos.example.com/api', fetch: backend.fetch, guards, timeoutMs: 30 });
    plugins.push(plugin);
    const app = createLearnMD({ plugins: [plugin], gamification: false });
    expect(app.plugins.hasGuards()).toBe(true);
    const started = Date.now();
    expect(await app.checkAccess(request)).toEqual({ allow: false, reason: 'unavailable' });
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('data changes', () => {
  const watch = (app: ReturnType<typeof createLearnMD>) => {
    const seen: unknown[] = [];
    app.on(HOOKS.DATA_CHANGED, (payload) => void seen.push(payload));
    app.on(HOOKS.ACCESS_CHANGED, () => void seen.push('access'));
    return seen;
  };

  it('announces a pull that changed something, not own writes or unchanged pulls', async () => {
    const backend = createBackend();
    const { app, idle } = await start(backend);
    const seen = watch(app);
    await app.completeLesson('git', 'intro');
    await idle();
    await reconnect(idle);
    expect(seen).toEqual([]);

    backend.store('ana', remoteDocument(['branches']));
    await reconnect(idle);
    expect(seen).toEqual([{ courseId: 'git' }]);
  });

  it('does not loop when the screen reads again on every announcement', async () => {
    const backend = createBackend();
    backend.store('ana', remoteDocument(['intro']));
    const { app, idle } = await start(backend);
    const read = vi.fn(() => void app.storage.getCourseProgress('git'));
    app.on(HOOKS.DATA_CHANGED, read);
    await app.storage.getCourseProgress('git');
    await idle();
    expect(read).toHaveBeenCalledOnce();
  });

  it('announces sign in, user change and sign out before the access change', async () => {
    const backend = createBackend({ user: null });
    const { app, plugin, idle } = await start(backend);
    const seen = watch(app);
    const after = async (act: () => Promise<unknown>) => {
      seen.length = 0;
      await act();
      await idle();
      return [...seen];
    };

    backend.state.user = { id: 'ana' };
    expect(await after(() => reconnect(idle))).toEqual([{}, 'access']);
    backend.state.user = { id: 'bob' };
    expect(await after(() => reconnect(idle))).toEqual([{}, 'access']);
    expect(await after(() => plugin.signOut())).toEqual([{}, 'access']);
  });

  it('announces nothing on reload with the same user, and reacts to another tab', async () => {
    const backend = createBackend();
    (await start(backend)).plugin.onUnload();
    const plugin = new ConnectPlugin({ baseUrl: 'https://cursos.example.com/api', fetch: backend.fetch });
    plugins.push(plugin);
    const app = createLearnMD({ plugins: [plugin], gamification: false });
    const seen = watch(app);
    await plugin.whenIdle();
    expect(seen).toEqual([]);

    seen.length = 0;
    window.dispatchEvent(new StorageEvent('storage', { key: 'learnmd:connect:owner' }));
    await plugin.whenIdle();
    expect(seen).toEqual([{}]);
  });

  it('unsubscribes its hooks on unload', async () => {
    const backend = createBackend();
    const { app, plugin, idle } = await start(backend);
    plugin.onUnload();
    await app.emit(HOOKS.LESSON_START, { courseId: 'git', lessonSlug: 'intro' });
    await idle();
    expect(await queued()).toHaveLength(0);
    expect(app.plugins.hasHook(HOOKS.LESSON_START)).toBe(false);
  });
});

describe('outages', () => {
  const lesson = { courseId: 'git', lessonSlug: 'intro' };

  it('says so once, also across a reload, and says when everything arrived', async () => {
    const backend = createBackend();
    const first = await start(backend);
    backend.state.down = true;
    await first.app.completeLesson('git', 'intro');
    await first.idle();
    await first.app.completeLesson('git', 'merge');
    await first.idle();
    expect(noteIds()).toEqual(['connect:offline']);
    first.plugin.onUnload();

    notes = [];
    const second = await start(backend); // Reload while still down.
    await second.app.emit(HOOKS.LESSON_START, lesson);
    await second.idle();
    expect(noteIds()).toEqual([]);

    backend.state.down = false;
    await reconnect(second.idle);
    expect(noteIds()).toEqual(['connect:resynced']);
    expect(serverLessons(backend)).toEqual(['intro', 'merge']);
  });

  it('says it is back online when the page was reloaded during the outage', async () => {
    const backend = createBackend();
    (await start(backend)).plugin.onUnload();
    backend.state.down = true;
    const { app, idle } = await start(backend);
    await app.completeLesson('git', 'intro');
    await idle();
    backend.state.down = false;
    await reconnect(idle);
    expect(noteIds()).toEqual(['connect:offline', 'connect:resynced']);
  });

  it('stays quiet for an anonymous visitor', async () => {
    const { app, idle } = await start(createBackend({ down: true }));
    await app.emit(HOOKS.LESSON_START, lesson);
    await app.completeLesson('git', 'intro');
    await idle();
    expect(noteIds()).toEqual([]);
  });

  it('does not announce an access change on an ordinary recovery', async () => {
    const backend = createBackend();
    const { app, idle } = await start(backend, { guards: [{ match: '/p', require: 'session' }] });
    const changed = vi.fn();
    app.on(HOOKS.ACCESS_CHANGED, changed);
    backend.state.down = true;
    await reconnect(idle);
    backend.state.down = false;
    await reconnect(idle);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe('after signing out', () => {
  const lesson = { courseId: 'git', lessonSlug: 'intro' };

  it('gives the next user what was done on purpose, not what the open page repeated', async () => {
    const backend = createBackend();
    const { app, plugin, idle } = await start(backend);
    await plugin.signOut();
    await app.emit(HOOKS.COURSE_START, { courseId: 'git' });
    await app.emit(HOOKS.LESSON_START, lesson);
    await idle();
    expect(await queued()).toHaveLength(0);

    await app.completeLesson('git', 'intro');
    await app.emit(HOOKS.AFTER_QUIZ_SUBMIT, submit);
    await idle();
    backend.state.user = { id: 'bob' };
    await reconnect(idle);
    expect(backend.state.events.map((e) => `${e.userId}:${e.type}`)).toEqual(['bob:lesson.completed', 'bob:quiz.submitted']);
    expect(serverLessons(backend, 'bob/git')).toEqual(['intro']);
  });

  it('applies the same when another tab signed out, and not on a new page load', async () => {
    const backend = createBackend({ user: null });
    const first = await start(backend);
    window.dispatchEvent(new StorageEvent('storage', { key: 'learnmd:connect:owner', newValue: null }));
    await first.app.emit(HOOKS.LESSON_START, lesson);
    await first.idle();
    expect(await queued()).toHaveLength(0);
    first.plugin.onUnload();

    const second = await start(backend);
    await second.app.emit(HOOKS.LESSON_START, lesson);
    await second.idle();
    expect(await queued()).toHaveLength(1);
  });
});

describe('course completion', () => {
  it('sends a completion found after a merge, once for two devices', async () => {
    const backend = createBackend();
    const done = (slug: string, at: number) => ({ lessonSlug: slug, completed: true, completedAt: at, timeSpent: 0, lastAccessedAt: at });
    const at = Date.UTC(2027, 0, 5, 12);
    const elsewhere = remoteDocument(['intro', 'merge']);
    elsewhere.lessons = { intro: done('intro', at - 1000), merge: done('merge', at) };
    backend.store('ana', elsewhere);

    for (let device = 0; device < 2; device++) {
      localStorage.clear();
      if (device === 1) backend.state.progress.clear(), backend.store('ana', elsewhere);
      const { app, plugin, idle } = await start(backend);
      await app.storage.getCourseProgress('git');
      await idle();
      expect(await app.reconcileCompletion('git', ['intro', 'merge'])).toBe(true);
      await idle();
      expect(backend.state.progress.get('ana/git')?.progress.completedAt).toBe(at);
      plugin.onUnload();
    }
    const completions = backend.state.events.filter((event) => event.type === 'course.completed');
    expect(completions).toEqual([expect.objectContaining({ id: 'course.completed:git:2027-01-05', occurredAt: new Date(at).toISOString() })]);
    expect(backend.sent('POST', '/events').length).toBeGreaterThanOrEqual(2);
  });
});

describe('access guards', () => {
  const guards: ConnectOptions['guards'] = [{ match: '/courses/paid/*', require: 'access' }];
  const lesson = { kind: 'lesson' as const, path: '/courses/paid/uno', courseId: 'paid', lessonSlug: 'uno' };

  it('lets through what the backend allows and describes the resource', async () => {
    const backend = createBackend();
    const { app } = await start(backend, { guards });
    expect(await app.checkAccess(lesson)).toEqual({ allow: true });
    expect(Object.fromEntries(backend.sent('GET', '/access')[0].query)).toEqual(lesson);
  });

  it('adds the sign-in address when the backend asks for a session', async () => {
    const backend = createBackend({ user: null, access: () => ({ allow: false, reason: 'unauthenticated' }) });
    const { app } = await start(backend, { guards });
    expect(await app.checkAccess(lesson)).toMatchObject({ reason: 'unauthenticated', loginUrl: expect.stringContaining('returnTo=') });
  });

  it.each([[403, 'forbidden'], [401, 'unauthenticated'], [503, 'unavailable']])('reads a %i as %s', async (status, reason) => {
    const backend = createBackend({ fail: (_method, path) => (path === '/access' ? status : undefined) });
    const { app } = await start(backend, { guards });
    expect(await app.checkAccess(lesson)).toMatchObject({ allow: false, reason });
  });

  it('is unavailable when the backend does not offer access', async () => {
    const { app } = await start(createBackend({ capabilities: ['session'] }), { guards });
    expect(await app.checkAccess(lesson)).toEqual({ allow: false, reason: 'unavailable' });
  });
});

describe('incompatible backend', () => {
  it('queues nothing and offers no account controls', async () => {
    const backend = createBackend({ contract: '0.2' });
    const { app, idle } = await start(backend);
    await app.emit(HOOKS.LESSON_START, { courseId: 'git', lessonSlug: 'intro' });
    await app.emit(HOOKS.AFTER_QUIZ_SUBMIT, submit);
    expect(await app.emit(HOOKS.BEFORE_QUIZ_SUBMIT, quiz)).toEqual([]);
    await idle();
    expect(await queued()).toHaveLength(0);
    expect((app.plugins.getSlotComponents('header:actions')[0].component as () => unknown)()).toBeNull();
    expect(backend.calls).toHaveLength(1);
  });
});

describe('limits and tabs', () => {
  const send = async (app: ReturnType<typeof createLearnMD>, count: number, prefix = 'l') => {
    for (let i = 0; i < count; i++) await app.emit(HOOKS.LESSON_START, { courseId: 'git', lessonSlug: `${prefix}${i}` });
  };

  it('sends the newest 500 entries after a long outage', async () => {
    const backend = createBackend({ capabilities: ['events'], fail: (_m, path) => (path === '/events' ? 503 : undefined) });
    const { app, idle } = await start(backend, { notifications: false });
    await send(app, OUTBOX_LIMIT + 5);
    await idle();
    expect(await queued()).toHaveLength(OUTBOX_LIMIT);
    backend.state.fail = () => undefined;
    await reconnect(idle);
    expect(backend.state.events).toHaveLength(OUTBOX_LIMIT);
    expect(backend.state.events[0].lessonSlug).toBe('l5');
    expect(await queued()).toHaveLength(0);
  }, 30_000);

  async function twoTabs(backend: Backend) {
    const tabs = [await start(backend)];
    vi.resetModules(); // A second tab has its own module state.
    const other = await import('./index');
    const plugin = new other.ConnectPlugin({ baseUrl: 'https://cursos.example.com/api', fetch: backend.fetch });
    plugins.push(plugin);
    const app = createLearnMD({ plugins: [plugin], gamification: false });
    await plugin.whenIdle();
    tabs.push({ app, plugin, idle: () => plugin.whenIdle() });
    return tabs;
  }

  async function flushTogether(backend: Backend) {
    const [a, b] = await twoTabs(backend);
    backend.state.down = true;
    await Promise.all([send(a.app, 30, 'a'), send(b.app, 30, 'b')]);
    await Promise.all([a.idle(), b.idle()]);
    expect(await queued()).toHaveLength(60);
    backend.state.down = false;
    const before = backend.calls.length;
    window.dispatchEvent(new Event('online')); // Both tabs hear it.
    await Promise.all([a.idle(), b.idle()]);
    expect(backend.state.events).toHaveLength(60);
    expect(new Set(backend.state.events.map((e) => e.id)).size).toBe(60);
    expect(await queued()).toHaveLength(0);
    return backend.calls.slice(before).filter((c) => c.path === '/events').flatMap((c) => c.body.events).length;
  }

  it('with Web Locks, two tabs send each entry exactly once', async () => {
    let chain: Promise<unknown> = Promise.resolve();
    const held = new Map<string, Promise<unknown>>();
    const request = vi.fn((name: string, task: () => Promise<unknown>) => {
      const result = (held.get(name) ?? chain).then(task);
      held.set(name, result.catch(() => undefined));
      return result;
    });
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
    try {
      expect(await flushTogether(createBackend())).toBe(60);
      expect(request).toHaveBeenCalled();
    } finally {
      delete (navigator as { locks?: unknown }).locks;
    }
  });

  it('without Web Locks, entries may be resent but none is lost or stored twice', async () => {
    expect(await flushTogether(createBackend())).toBeGreaterThanOrEqual(60);
  });
});

describe('header and lifecycle', () => {
  const render = (app: ReturnType<typeof createLearnMD>) =>
    (app.plugins.getSlotComponents('header:actions')[0].component as () => any)();
  const texts = (element: any) => [element.props.children].flat().map((child: any) => child.props.children);

  it('offers sign in, then shows the user and sign out, in the current language', async () => {
    const backend = createBackend({ user: null });
    const { app, idle } = await start(backend, {}, 'es');
    let element = render(app);
    expect(element.props['aria-label']).toBe('Cuenta');
    expect(texts(element)).toEqual(['Iniciar sesión']);
    expect(element.props.children.props?.href ?? [element.props.children].flat()[0].props.href).toContain('returnTo=');

    backend.state.user = { id: 'ana', name: '<b>Ana</b>' };
    await reconnect(idle);
    element = render(app);
    expect(texts(element)).toEqual(['<b>Ana</b>', 'Cerrar sesión']);
  });

  it('never links to a script URL', async () => {
    const { app } = await start(createBackend({ user: null, loginUrl: 'javascript:alert(1)' }));
    expect([render(app).props.children].flat()[0].props.href).toBe('#');
  });

  it('shows nothing without sessions', async () => {
    const { app } = await start(createBackend({ capabilities: ['events'] }));
    expect(render(app)).toBeNull();
  });

  it('works when the app is built twice from the same configuration', async () => {
    const backend = createBackend();
    const plugin = new ConnectPlugin({ baseUrl: 'https://cursos.example.com/api', fetch: backend.fetch });
    plugins.push(plugin);
    const config = { plugins: [plugin], gamification: false as const };
    const first = createLearnMD(config);
    const second = createLearnMD(config);
    await Promise.all([first.ready, second.ready]);
    await plugin.whenIdle();
    for (const app of [first, second]) {
      await app.emit(HOOKS.LESSON_START, { courseId: 'git', lessonSlug: 'intro' });
      await plugin.whenIdle();
    }
    expect(backend.state.events).toHaveLength(2);
    expect(backend.sent('GET', '/session')).toHaveLength(1);
  });

  it('removes its listeners and timers on unload', async () => {
    const backend = createBackend({ down: true });
    const { app, plugin, idle } = await start(backend);
    plugin.onUnload();
    const calls = backend.calls.length;
    window.dispatchEvent(new Event('online'));
    await app.completeLesson('git', 'intro');
    await idle();
    expect(backend.calls).toHaveLength(calls);
  });
});
