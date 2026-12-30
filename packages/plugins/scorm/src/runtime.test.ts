// @vitest-environment jsdom
import { createLearnMD, createStorageManager, HOOKS, type CourseProgress } from '@learnmd/core';
import { findApi } from './api.js';
import { browser } from './browser.js';
import { decodeProgress, encodeProgress, toCourseProgress, toSuspended } from './encoding.js';
import { ScormPlugin, type ScormOptions } from './index.js';
import { formatSessionTime } from './runtime.js';

type Values = Record<string, string>;

interface Element {
  access: 'r' | 'w' | 'rw';
  valid?: (value: string) => boolean;
}

const oneOf = (...words: string[]) => (value: string) => words.includes(value);
const maxLength = (limit: number) => (value: string) => value.length <= limit;
const between = (min: number, max: number) => (value: string) =>
  /^-?\d+(\.\d+)?$/.test(value) && Number(value) >= min && Number(value) <= max;

const ro: Element = { access: 'r' };

const ELEMENTS: Record<'1.2' | '2004', Record<string, Element>> = {
  '1.2': {
    'cmi.core.student_id': ro,
    'cmi.core.student_name': ro,
    'cmi.core.entry': ro,
    'cmi.core.lesson_mode': ro,
    'cmi.core.lesson_status': { access: 'rw', valid: oneOf('passed', 'completed', 'failed', 'incomplete', 'browsed') },
    'cmi.core.lesson_location': { access: 'rw', valid: maxLength(255) },
    'cmi.core.score.raw': { access: 'rw', valid: between(0, 100) },
    'cmi.core.score.min': { access: 'rw', valid: between(0, 100) },
    'cmi.core.score.max': { access: 'rw', valid: between(0, 100) },
    'cmi.core.exit': { access: 'w', valid: oneOf('time-out', 'suspend', 'logout', '') },
    'cmi.core.session_time': { access: 'w', valid: (v) => /^\d{2,4}:\d\d:\d\d(\.\d{1,2})?$/.test(v) },
    'cmi.suspend_data': { access: 'rw', valid: maxLength(4096) },
  },
  '2004': {
    'cmi.learner_id': ro,
    'cmi.learner_name': ro,
    'cmi.entry': ro,
    'cmi.mode': ro,
    'cmi.completion_status': { access: 'rw', valid: oneOf('completed', 'incomplete', 'not attempted', 'unknown') },
    'cmi.success_status': { access: 'rw', valid: oneOf('passed', 'failed', 'unknown') },
    'cmi.location': { access: 'rw', valid: maxLength(1000) },
    'cmi.score.raw': { access: 'rw', valid: between(0, 100) },
    'cmi.score.min': { access: 'rw', valid: between(0, 100) },
    'cmi.score.max': { access: 'rw', valid: between(0, 100) },
    'cmi.score.scaled': { access: 'rw', valid: between(-1, 1) },
    'cmi.exit': { access: 'w', valid: oneOf('time-out', 'suspend', 'logout', 'normal', '') },
    'cmi.session_time': { access: 'w', valid: (v) => /^PT(\d+H)?(\d+M)?(\d+(\.\d{1,2})?S)?$/.test(v) },
    'cmi.suspend_data': { access: 'rw', valid: maxLength(64000) },
  },
};

/** Every protocol breach of any fake in the current test. */
let violations: string[] = [];

/** An LMS API that enforces the SCORM protocol. */
function fakeApi(version: '1.2' | '2004', initial: Values = {}, behaviour: { alreadyOpen?: boolean; refuse?: boolean } = {}) {
  const values: Values =
    version === '1.2'
      ? { 'cmi.core.student_id': 'u1', 'cmi.core.student_name': 'Perez, Ana', 'cmi.core.lesson_status': 'not attempted', ...initial }
      : { 'cmi.learner_id': 'u1', 'cmi.learner_name': 'Perez, Ana', 'cmi.completion_status': 'unknown', ...initial };
  const elements = ELEMENTS[version];
  const calls: string[] = [];
  const written: string[] = [];
  let open = !!behaviour.alreadyOpen;
  let error = '0';
  const ok = (value = 'true') => ((error = '0'), value);
  const fail = (code: string) => ((error = code), 'false');
  const breach = (what: string, code: string) => {
    violations.push(`${version}: ${what}`);
    return fail(code);
  };
  const session = (name: string, args: unknown[], then: () => string) => {
    calls.push(name);
    if (args.length !== 1 || args[0] !== '') return breach(`${name} without ""`, '201');
    return then();
  };
  const methods = {
    Initialize: (...args: unknown[]) =>
      session('Initialize', args, () => {
        if (behaviour.refuse) return fail(version === '1.2' ? '101' : '102');
        if (open) return fail(version === '1.2' ? '101' : '103');
        open = true;
        return ok();
      }),
    Finish: (...args: unknown[]) =>
      session('Finish', args, () => (open ? ((open = false), ok()) : breach('Finish without a session', '301'))),
    Commit: (...args: unknown[]) =>
      session('Commit', args, () => (open ? ok() : breach('Commit without a session', '301'))),
    GetValue: (key: string) => {
      if (!open) return behaviour.refuse ? fail('301') : breach(`GetValue ${key} without a session`, '301');
      const element = elements[key];
      if (!element) return breach(`GetValue unknown ${key}`, '401');
      if (element.access === 'w') return breach(`GetValue write-only ${key}`, '404');
      return ok(values[key] ?? '');
    },
    SetValue: (key: string, value: unknown) => {
      calls.push(`SetValue ${key}`);
      if (!open) return breach(`SetValue ${key} without a session`, '301');
      const element = elements[key];
      if (!element) return breach(`SetValue unknown ${key}`, '401');
      if (element.access === 'r') return breach(`SetValue read-only ${key}`, '403');
      if (typeof value !== 'string' || (element.valid && !element.valid(value))) {
        return breach(`SetValue ${key} = ${String(value).slice(0, 40)}`, '405');
      }
      values[key] = value;
      written.push(key);
      return ok();
    },
    GetLastError: () => error,
    GetErrorString: () => 'error',
  };
  const api = Object.fromEntries(
    Object.entries(methods).map(([name, fn]) => [
      version === '1.2' ? `LMS${name}` : name === 'Finish' ? 'Terminate' : name,
      fn,
    ])
  );
  return { api, values, calls, written };
}

const slot = () => window as unknown as Record<string, unknown>;
const tick = () => new Promise((done) => setTimeout(done, 5));

function launch(fake: ReturnType<typeof fakeApi>, version: '1.2' | '2004', options: ScormOptions = {}) {
  slot()[version === '1.2' ? 'API' : 'API_1484_11'] = fake.api;
  return createLearnMD({ plugins: [new ScormPlugin(options)] });
}

beforeEach(() => {
  violations = [];
  vi.spyOn(browser, 'reload').mockImplementation(() => {});
  window.history.replaceState(null, '', '/');
  delete slot().API;
  delete slot().API_1484_11;
  localStorage.clear();
  window.location.hash = '#/courses/gh';
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  // End every session so no listener or timer reaches the next test.
  window.dispatchEvent(new Event('pagehide'));
  expect(violations).toEqual([]);
  vi.restoreAllMocks();
});

describe('API discovery', () => {
  it('walks parents and openers and survives cross-origin errors', () => {
    const api = { LMSInitialize: () => 'true' };
    const blocked = {
      get API(): never {
        throw new Error('cross-origin');
      },
      get API_1484_11(): never {
        throw new Error('cross-origin');
      },
      parent: { API: api },
    };
    expect(findApi({ parent: blocked })?.api).toBe(api);
    expect(findApi({ opener: { parent: { API: api } } })?.version).toBe('1.2');
  });

  it('takes the nearest window, and the preferred version on the same one', () => {
    const v12 = { LMSInitialize: () => 'true' };
    const v2004 = { Initialize: () => 'true' };
    const nested = { parent: { API: v12, parent: { API_1484_11: v2004 } }, opener: { API_1484_11: v2004 } };
    expect(findApi(nested)?.api).toBe(v12);
    const both = { parent: { API: v12, API_1484_11: v2004 } };
    expect(findApi(both)?.version).toBe('2004');
    expect(findApi(both, '1.2')?.version).toBe('1.2');
  });

  it('stops at the depth limit and on self-parent windows', () => {
    const top: Record<string, unknown> = {};
    top.parent = top;
    expect(findApi(top)).toBeNull();
    let chain: Record<string, unknown> = { API: { LMSInitialize: () => 'true' } };
    for (let i = 0; i < 30; i++) chain = { parent: chain };
    expect(findApi(chain)).toBeNull();
  });
});

describe('without an LMS', () => {
  it('keeps the default storage and records nothing', async () => {
    const base = createStorageManager();
    expect(new ScormPlugin().createStorage(base)).toBe(base);
    const app = createLearnMD({ storage: base, plugins: [new ScormPlugin()] });
    await app.ready;
    await app.completeLesson('gh', 'intro', { totalLessons: 1 });
    expect(app.storage).toBe(base);
    expect((await base.getCourseProgress('gh'))?.completedLessons).toEqual(['intro']);
  });
});

it('uses the version named by the launch page when both APIs exist', () => {
  window.history.replaceState(null, '', '/?learnmdScorm=1.2#/courses/gh');
  const old = fakeApi('1.2');
  const recent = fakeApi('2004');
  slot().API = old.api;
  slot().API_1484_11 = recent.api;
  createLearnMD({ plugins: [new ScormPlugin()] });
  expect(old.calls).toContain('Initialize');
  expect(recent.calls).toEqual([]);
});

describe.each(['1.2', '2004'] as const)('SCORM %s', (version) => {
  const v12 = version === '1.2';
  const status = v12 ? 'cmi.core.lesson_status' : 'cmi.completion_status';
  const exit = v12 ? 'cmi.core.exit' : 'cmi.exit';
  const raw = v12 ? 'cmi.core.score.raw' : 'cmi.score.raw';

  it('initialises once when LearnMD is created twice and finishes once', async () => {
    const fake = fakeApi(version);
    const first = launch(fake, version);
    const second = launch(fake, version);
    expect(second.storage).toBe(first.storage);
    expect(fake.calls.filter((c) => c === 'Initialize')).toHaveLength(1);
    expect(fake.values[status]).toBe('incomplete');
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('pagehide'));
    expect(fake.calls.filter((c) => c === 'Finish')).toHaveLength(1);
    expect(fake.values[exit]).toBe('suspend');
    const time = fake.values[v12 ? 'cmi.core.session_time' : 'cmi.session_time'];
    expect(time).toMatch(v12 ? /^\d{4}:\d\d:\d\d\.\d\d$/ : /^PT\d+H\d+M\d+(\.\d+)?S$/);
  });

  it('sets the learner name, commits progress and resumes it, without a score when there is no quiz', async () => {
    const fake = fakeApi(version);
    const app = launch(fake, version);
    await app.ready;
    expect((await app.storage.getUserProfile())?.name).toBe('Ana Perez');
    await app.completeLesson('gh', 'intro', { totalLessons: 2 });
    await tick();
    expect(fake.values['cmi.suspend_data']).toMatch(/^L1\|gh\|/);
    expect(fake.values[v12 ? 'cmi.core.lesson_location' : 'cmi.location']).toBe('intro');
    expect(fake.values[status]).toBe('incomplete');
    window.dispatchEvent(new Event('pagehide'));

    const again = fakeApi(version, { ...fake.values });
    const resumed = launch(again, version);
    await resumed.ready;
    const progress = await resumed.storage.getCourseProgress('gh');
    expect(progress?.completedLessons).toEqual(['intro']);
    expect(progress?.totalPoints).toBeGreaterThan(0);
    await resumed.completeLesson('gh', 'end', { totalLessons: 2 });
    await tick();
    expect(again.values[status]).toBe('completed');
    expect(again.values[exit]).toBe(v12 ? '' : 'suspend');
    expect(again.written.some((key) => key.includes('score'))).toBe(false);
    window.dispatchEvent(new Event('pagehide'));
  });

  it('reports the score and passes or fails in "passed" mode', async () => {
    for (const [score, expected] of [[90, 'passed'], [75, 'failed']] as const) {
      const fake = fakeApi(version);
      const app = launch(fake, version, { completion: 'passed', passingScore: 80 });
      await app.ready;
      await app.completeLesson('gh', 'quiz', { totalLessons: 1, score, passed: true });
      await tick();
      expect(fake.values[raw]).toBe(String(score));
      expect(fake.values[v12 ? status : 'cmi.success_status']).toBe(expected);
      if (!v12) expect(fake.values['cmi.score.scaled']).toBe(String(score / 100));
      window.dispatchEvent(new Event('pagehide'));
    }
  });

  it('never downgrades a completed attempt', async () => {
    const done: Values = v12
      ? { [status]: 'passed', [raw]: '95' }
      : { [status]: 'completed', 'cmi.success_status': 'passed', [raw]: '95' };
    const fake = fakeApi(version, done);
    const app = launch(fake, version, { completion: 'passed' });
    await app.ready;
    await app.completeLesson('gh', 'quiz', { totalLessons: 2, score: 10, passed: false });
    await app.completeLesson('gh', 'other', { totalLessons: 2 });
    await tick();
    window.dispatchEvent(new Event('pagehide'));
    expect(fake.values[status]).toBe(v12 ? 'passed' : 'completed');
    if (!v12) expect(fake.values['cmi.success_status']).toBe('passed');
    expect(fake.values[raw]).toBe('95');
  });

  it('records failed quiz attempts sent through the hook', async () => {
    const fake = fakeApi(version);
    const app = launch(fake, version);
    await app.ready;
    await app.emit(HOOKS.LESSON_START, { courseId: 'gh', lessonSlug: 'quiz' });
    await app.emit(HOOKS.AFTER_QUIZ_SUBMIT, { courseId: 'gh', lessonSlug: 'quiz', score: 40, passed: false });
    await app.emit(HOOKS.AFTER_QUIZ_SUBMIT, { courseId: 'gh', lessonSlug: 'quiz', score: 20, passed: false });
    await tick();
    expect(fake.values[raw]).toBeUndefined();
    expect(decodeProgress(fake.values['cmi.suspend_data'])?.score).toBe(40);
    expect(fake.values[status]).toBe('incomplete');
    window.dispatchEvent(new Event('pagehide'));
  });

  const mode = v12 ? 'cmi.core.lesson_mode' : 'cmi.mode';
  const location = v12 ? 'cmi.core.lesson_location' : 'cmi.location';

  it('commits before terminating, with session_time, even if the page is cached', async () => {
    const fake = fakeApi(version);
    const app = launch(fake, version);
    await app.ready;
    await app.completeLesson('gh', 'quiz', { totalLessons: 1, score: 80, passed: true });
    const hide = Object.assign(new Event('pagehide'), { persisted: true });
    window.dispatchEvent(hide);
    expect(fake.calls.slice(-1)).toEqual(['Finish']);
    expect(fake.calls.at(-2)).toBe('Commit');
    const time = v12 ? 'cmi.core.session_time' : 'cmi.session_time';
    expect(fake.calls).toContain(`SetValue ${time}`);
    expect(fake.values[v12 ? 'cmi.core.score.min' : 'cmi.score.min']).toBe('0');
    expect(fake.values[v12 ? 'cmi.core.score.max' : 'cmi.score.max']).toBe('100');
    expect(browser.reload).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pageshow'));
    expect(browser.reload).not.toHaveBeenCalled();
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(browser.reload).toHaveBeenCalled();
    expect(fake.calls.filter((c) => c === 'Initialize')).toHaveLength(1);
  });

  it.each(['review', 'browse'])('only initialises and terminates in %s mode', async (value) => {
    const fake = fakeApi(version, { [mode]: value });
    const app = launch(fake, version);
    await app.ready;
    await app.emit(HOOKS.LESSON_START, { courseId: 'gh', lessonSlug: 'quiz' });
    await app.completeLesson('gh', 'quiz', { totalLessons: 1, score: 80, passed: true });
    await tick();
    window.dispatchEvent(new Event('pagehide'));
    expect(fake.calls).toEqual(['Initialize', 'Finish']);
  });

  it('sends the score only when the course is complete, also after resuming', async () => {
    const fake = fakeApi(version);
    const app = launch(fake, version);
    await app.ready;
    await app.completeLesson('gh', 'quiz', { totalLessons: 2, score: 100, passed: true });
    await tick();
    window.dispatchEvent(new Event('pagehide'));
    expect(fake.written.some((key) => key.includes('score'))).toBe(false);
    expect(decodeProgress(fake.values['cmi.suspend_data'])?.score).toBe(100);

    const again = fakeApi(version, { ...fake.values });
    const resumed = launch(again, version);
    await resumed.ready;
    await resumed.completeLesson('gh', 'end', { totalLessons: 2 });
    await tick();
    expect(again.values[raw]).toBe('100');
  });

  it('reports a completion reconciled outside completeLesson', async () => {
    const fake = fakeApi(version);
    const app = launch(fake, version, { completion: 'passed' });
    await app.ready;
    await app.completeLesson('gh', 'quiz', { totalLessons: 2, score: 90, passed: true });
    await tick();
    expect(fake.values[status]).toBe('incomplete');
    // The other lesson was withdrawn from the course.
    expect(await app.reconcileCompletion('gh', ['quiz'])).toBe(true);
    await tick();
    expect(fake.values[v12 ? status : 'cmi.success_status']).toBe('passed');
    expect(fake.values[status]).toBe(v12 ? 'passed' : 'completed');
    expect(fake.values[raw]).toBe('90');
  });

  it.each(['review', 'browse', 'normal'])('announces in %s mode whether the visit counts', async (value) => {
    const app = launch(fakeApi(version, { [mode]: value }), version);
    const notices: unknown[] = [];
    app.on(HOOKS.NOTIFY, (notice) => notices.push(notice));
    await app.ready;
    const expected = value === 'normal' ? [] : [expect.objectContaining({ id: 'scorm-review', level: 'info' })];
    expect(notices).toEqual(expected);
  });

  it('keeps suspending a failed attempt', async () => {
    const fake = fakeApi(version);
    const app = launch(fake, version, { completion: 'passed' });
    await app.ready;
    await app.completeLesson('gh', 'quiz', { totalLessons: 1, score: 10, passed: true });
    await tick();
    window.dispatchEvent(new Event('pagehide'));
    expect(fake.values[exit]).toBe('suspend');
  });

  it('uses a session the LMS already opened', async () => {
    const fake = fakeApi(version, {}, { alreadyOpen: true });
    const app = launch(fake, version);
    await app.ready;
    expect((await app.storage.getUserProfile())?.name).toBe('Ana Perez');
    expect(fake.values[status]).toBe('incomplete');
  });

  it('keeps nothing on the device and warns when the session cannot start', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = launch(fakeApi(version, {}, { refuse: true }), version);
    const notices: unknown[] = [];
    app.on(HOOKS.NOTIFY, (notice) => notices.push(notice));
    await app.ready;
    await app.completeLesson('gh', 'intro', { totalLessons: 2 });
    await tick();
    expect(notices).toEqual([expect.objectContaining({ level: 'warning' })]);
    expect((await app.storage.getCourseProgress('gh'))?.completedLessons).toEqual(['intro']);
    expect(localStorage).toHaveLength(0);
  });

  it('terminates and keeps nothing when starting fails halfway', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fake = fakeApi(version);
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {
      throw new Error('blocked');
    });
    fake.values['cmi.suspend_data'] = 'L1|gh||||0||';
    fake.values[location] = 'intro';
    const app = launch(fake, version);
    await app.ready;
    expect(fake.calls.at(-1)).toBe('Finish');
    await app.completeLesson('gh', 'intro', { totalLessons: 2 });
    expect(localStorage).toHaveLength(0);
  });

  it('survives a malformed course id in the URL', async () => {
    window.location.hash = '#/courses/%E0%A4%A';
    const fake = fakeApi(version);
    const app = launch(fake, version);
    await app.ready;
    expect(fake.values[status]).toBe('incomplete');
  });

  it('opens the bookmarked lesson of an unfinished course', async () => {
    const saved = { 'cmi.suspend_data': 'L1|gh|3||||' + '|0intro', [location]: 'middle part', [status]: 'incomplete' };
    const open = async (hash: string, values: Values) => {
      delete slot().API;
      delete slot().API_1484_11;
      window.history.replaceState(null, '', `/index.html?x=1${hash}`);
      await launch(fakeApi(version, values), version).ready;
      return window.location.hash;
    };
    expect(await open('#/courses/gh', saved)).toBe('#/courses/gh/middle%20part');
    expect(window.location.search).toBe('?x=1');
    expect(await open('#/courses/gh/other', saved)).toBe('#/courses/gh/other');
    expect(await open('#/profile', saved)).toBe('#/profile');
    expect(await open('#/courses/gh', { ...saved, [status]: 'completed' })).toBe('#/courses/gh');
  });

  it('finds the cache again when the course was not known at launch', async () => {
    window.location.hash = '';
    const first = launch(fakeApi(version), version);
    await first.ready;
    await first.completeLesson('gh', 'intro', { totalLessons: 3 });
    await first.storage.set('note', 'kept');
    window.dispatchEvent(new Event('pagehide'));
    expect(Object.keys(localStorage)).toEqual(['learnmd-scorm:u1:gh']);

    const again = launch(fakeApi(version, { [status]: 'incomplete' }), version);
    await again.ready;
    await again.emit(HOOKS.LESSON_START, { courseId: 'gh', lessonSlug: 'intro' });
    expect(await again.storage.get('note')).toBe('kept');
  });

  it('adds points earned on another device to the cached profile', async () => {
    const suspend = (points: number) => ({ 'cmi.suspend_data': `L1|gh|3|||${points.toString(36)}||0intro`, [status]: 'incomplete' });
    const points = async (value: number) => {
      delete slot().API;
      delete slot().API_1484_11;
      const app = launch(fakeApi(version, suspend(value)), version);
      await app.ready;
      const profile = (await app.storage.getUserProfile())!;
      // Something that makes the profile be cached on this device.
      await app.storage.saveUserProfile(profile);
      return [profile.globalScore, profile.totalPoints];
    };
    expect(await points(10)).toEqual([10, 10]);
    expect(await points(50)).toEqual([50, 50]);
  });

  it('ignores scores that are not numbers and clamps the rest', async () => {
    const fake = fakeApi(version);
    const app = launch(fake, version);
    await app.ready;
    const attempt = (score: number) =>
      app.emit(HOOKS.AFTER_QUIZ_SUBMIT, { courseId: 'gh', lessonSlug: 'quiz', score, passed: false });
    await attempt(-5);
    await tick();
    expect(decodeProgress(fake.values['cmi.suspend_data'])?.score).toBe(0);
    await attempt(90);
    await attempt(NaN);
    await app.completeLesson('gh', 'quiz', { totalLessons: 2, score: 20, passed: true });
    await app.completeLesson('gh', 'end', { totalLessons: 2 });
    await tick();
    expect(fake.values[raw]).toBe('90');
    expect(decodeProgress(fake.values['cmi.suspend_data'])?.lessons[0].score).toBe(90);
  });

  it('survives corrupt suspend_data', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const data of ['{"x":1}', 'L1|gh|2|a|b|c|d|zz', 'L1|%E0%A4%A|||||||', 'L2|future']) {
      const fake = fakeApi(version, { 'cmi.suspend_data': data });
      const app = launch(fake, version);
      await app.ready;
      expect(await app.storage.getCourseProgress('gh')).toBeNull();
      window.dispatchEvent(new Event('pagehide'));
    }
  });

  it('does not mix learners who share a browser', async () => {
    const ana = launch(fakeApi(version), version);
    await ana.ready;
    await ana.completeLesson('gh', 'intro', { totalLessons: 3 });
    await ana.storage.set('note', 'private');
    window.dispatchEvent(new Event('pagehide'));

    const id = v12 ? 'cmi.core.student_id' : 'cmi.learner_id';
    const name = v12 ? 'cmi.core.student_name' : 'cmi.learner_name';
    const bob = launch(fakeApi(version, { [id]: 'u2', [name]: 'Bob', [status]: 'incomplete' }), version);
    await bob.ready;
    expect(await bob.storage.getCourseProgress('gh')).toBeNull();
    expect(await bob.storage.get('note')).toBeNull();
    const profile = await bob.storage.getUserProfile();
    expect(profile?.name).toBe('Bob');
    expect(profile?.totalPoints).toBe(0);
    expect(Object.keys(localStorage).every((key) => key.startsWith('learnmd-scorm:'))).toBe(true);
  });
});

describe('a throwing API', () => {
  it('does not turn errors into learner data', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fake = fakeApi('1.2');
    const read = fake.api.LMSGetValue as (key: string) => string;
    fake.api.LMSGetValue = (key: string) => {
      if (/student|location/.test(key)) throw new Error('unsupported');
      return read(key);
    };
    const app = launch(fake, '1.2');
    await app.ready;
    await app.storage.set('note', 'x');
    expect((await app.storage.getUserProfile())?.name).toBeUndefined();
    expect(localStorage).toHaveLength(0);
    expect(fake.written).not.toContain('cmi.core.lesson_location');
  });
});

describe('suspend_data encoding', () => {
  const course = (slugs: string[]): CourseProgress => ({
    courseId: 'gh',
    lessons: Object.fromEntries(
      slugs.map((slug, i) => [
        slug,
        { lessonSlug: slug, completed: true, quizScore: i % 101, quizPassed: i % 2 === 0, timeSpent: 0, lastAccessedAt: 0 },
      ])
    ),
    completedLessons: slugs,
    totalPoints: 6000,
    badges: [],
    startedAt: 1_700_000_000_000,
    completedAt: 1_700_000_500_000,
    lastAccessedAt: 0,
    totalLessons: slugs.length,
  });

  it('round-trips 60 lessons within the 1.2 limit', () => {
    const slugs = Array.from({ length: 60 }, (_, i) => `module-${i % 6}-lesson-${i}-understanding-reusable-workflows`);
    const { data, degraded } = encodeProgress(toSuspended(course(slugs)), 4096);
    expect(degraded).toBe(0);
    expect(data.length).toBeLessThanOrEqual(4096);
    const restored = toCourseProgress(decodeProgress(data)!);
    expect(restored.completedLessons).toEqual(slugs);
    expect(restored.lessons[slugs[7]]).toMatchObject({ quizScore: 7, quizPassed: false, completed: true });
    expect(restored).toMatchObject({ totalPoints: 6000, totalLessons: 60, completedAt: 1_700_000_500_000 });
  });

  it('keeps odd characters in slugs', () => {
    const slugs = ['a|b,c:d~e', 'ñandú 100%'];
    const { data } = encodeProgress(toSuspended(course(slugs)), 4096);
    expect(/^[\x20-\x7e]*$/.test(data)).toBe(true);
    expect(decodeProgress(data)!.lessons.map((l) => l.slug)).toEqual(slugs);
  });

  it('degrades without losing course completion', () => {
    const long = Array.from({ length: 60 }, (_, i) => `${i}-${'x'.repeat(60)}`);
    const first = encodeProgress(toSuspended(course(long)), 4096);
    expect(first.degraded).toBe(1);
    expect(decodeProgress(first.data)!.lessons).toHaveLength(60);
    const huge = Array.from({ length: 60 }, (_, i) => `${i}-${'x'.repeat(120)}`);
    const second = encodeProgress(toSuspended(course(huge)), 4096);
    expect(second.degraded).toBe(2);
    expect(second.data.length).toBeLessThanOrEqual(4096);
    expect(decodeProgress(second.data)).toMatchObject({ completedAt: 1_700_000_500_000, score: 30, totalLessons: 60 });
  });

  it('warns at run time when degrading', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fake = fakeApi('1.2');
    const app = launch(fake, '1.2');
    await app.ready;
    await app.storage.saveCourseProgress(course(Array.from({ length: 60 }, (_, i) => `${i}-${'x'.repeat(120)}`)));
    await tick();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('some completed lessons'));
    expect(fake.values['cmi.core.lesson_status']).toBe('completed');
    window.dispatchEvent(new Event('pagehide'));
  });

  it('formats session time', () => {
    expect(formatSessionTime(3_723_450, '1.2')).toBe('0001:02:03.45');
    expect(formatSessionTime(3_723_450, '2004')).toBe('PT1H2M3.45S');
  });
});
