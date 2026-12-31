/**
 * Black-box conformance suite for a LearnMD backend. Framework-free: it only needs
 * `fetch`. The normative text is in `openapi.yaml`.
 */
import {
  CONTRACT_HEADER,
  CONTRACT_VERSION,
  ROUTES,
  type AccessQuery,
  type AttemptsResponse,
  type AttemptWrite,
  type Capability,
  type ErrorCode,
  type LearningEvent,
  type ProgressDocument,
} from './index.js';
import { byCode } from './sort.js';

export type TestUser = 'a' | 'b';

export interface ConformanceResources {
  /** A resource that anonymous users may not open. */
  restricted?: AccessQuery;
  /** A quiz with a known attempt limit. Its attempts for user `a` are used up by the run. */
  quiz?: { courseId: string; lessonSlug: string; quizId: string; max: number };
  /** Site origin that the backend must accept (cross-origin deployments). */
  allowedOrigin?: string;
  /** Origin that the backend must not accept, for CORS or for `returnTo`. */
  disallowedOrigin?: string;
}

export interface ConformanceOptions {
  baseUrl: string;
  /**
   * Returns the headers of a signed-in test user. `a` and `b` must be different users.
   * Return a new session on each call: the last check signs `a` out.
   */
  authenticate: (user: TestUser) => Record<string, string> | Promise<Record<string, string>>;
  fetch?: typeof fetch;
  resources?: ConformanceResources;
  /** Check ids or capability names to run. Discovery always runs. */
  only?: string[];
}

export type CheckStatus = 'passed' | 'failed' | 'skipped';

export interface CheckResult {
  id: string;
  capability: Capability | 'discovery' | 'general';
  title: string;
  status: CheckStatus;
  detail?: string;
}

export interface ConformanceReport {
  contract: string;
  passed: number;
  failed: number;
  skipped: number;
  checks: CheckResult[];
}

class Skip extends Error {}

/** Apply a response's Set-Cookie headers to the request headers, as a browser would. */
function withCookies(headers: Record<string, string>, response: Headers): Record<string, string> {
  const jar = new Map<string, string>();
  const next: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'cookie') next[name] = value;
    else {
      for (const pair of value.split(';')) {
        const [key, ...rest] = pair.trim().split('=');
        if (key) jar.set(key, rest.join('='));
      }
    }
  }
  const single = response.get('set-cookie');
  for (const cookie of response.getSetCookie?.() ?? (single ? [single] : [])) {
    const [pair, ...attributes] = cookie.split(';');
    const [key, ...rest] = pair.trim().split('=');
    const value = rest.join('=');
    const attribute = (wanted: string) =>
      attributes.map((a) => a.trim().split('=')).find(([n]) => n.toLowerCase() === wanted)?.[1];
    const maxAge = attribute('max-age');
    const expires = attribute('expires');
    const expired =
      maxAge !== undefined ? Number(maxAge) <= 0 : expires !== undefined && Date.parse(expires) <= Date.now();
    if (expired || !value) jar.delete(key);
    else jar.set(key, value);
  }
  if (jar.size) next.Cookie = [...jar].map(([key, value]) => `${key}=${value}`).join('; ');
  return next;
}

interface Reply {
  status: number;
  headers: Headers;
  body: any;
}

interface Call {
  method?: string;
  user?: TestUser;
  headers?: Record<string, string>;
  body?: unknown;
  /** Contract header value, or false to omit it. Sent by default on state-changing requests. */
  contractHeader?: string | false;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
      : v,
  );

const same = (actual: unknown, expected: unknown, what: string) =>
  assert(stable(actual) === stable(expected), `${what}: expected ${stable(expected)}, got ${stable(actual)}`);

function status(reply: Reply, expected: number | number[], what: string) {
  const list = Array.isArray(expected) ? expected : [expected];
  assert(list.includes(reply.status), `${what}: expected status ${list.join(' or ')}, got ${reply.status}`);
}

function error(reply: Reply, expected: number, code: ErrorCode, what: string) {
  status(reply, expected, what);
  const found = reply.body?.error;
  assert(found && typeof found.message === 'string', `${what}: body is not an ErrorResponse`);
  assert(found.code === code, `${what}: expected error code ${code}, got ${found.code}`);
}

function counters(body: any, what: string): AttemptsResponse {
  assert(body && Number.isInteger(body.used), `${what}: "used" is not an integer`);
  if (body.max === null) assert(body.remaining === null, `${what}: "remaining" must be null when "max" is null`);
  else {
    assert(Number.isInteger(body.max), `${what}: "max" is not an integer or null`);
    same(body.remaining, Math.max(0, body.max - body.used), `${what}: remaining`);
  }
  return { used: body.used, max: body.max, remaining: body.remaining };
}

export async function runConformance(options: ConformanceOptions): Promise<ConformanceReport> {
  const { authenticate, resources = {}, only } = options;
  const doFetch = options.fetch ?? fetch;
  let base = options.baseUrl;
  while (base.endsWith('/')) base = base.slice(0, -1);
  const run = `conf-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
  let counter = 0;
  const unique = (label: string) => `${run}-${label}-${++counter}`;

  const sessions = new Map<TestUser, Promise<Record<string, string>>>();
  const auth = (user: TestUser) => {
    let headers = sessions.get(user);
    if (!headers) {
      headers = Promise.resolve(authenticate(user));
      sessions.set(user, headers);
    }
    return headers;
  };

  async function call(path: string, { method = 'GET', user, headers, body, contractHeader }: Call = {}): Promise<Reply> {
    const sent: Record<string, string> = { Accept: 'application/json', ...(user ? await auth(user) : {}), ...headers };
    if (body !== undefined) sent['Content-Type'] = 'application/json';
    const version = contractHeader ?? (method === 'POST' || method === 'PUT' ? CONTRACT_VERSION : false);
    if (version !== false) sent[CONTRACT_HEADER] = version;
    const response = await doFetch(base + path, {
      method,
      headers: sent,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      // keep the raw text; the assertions report the mismatch
    }
    return { status: response.status, headers: response.headers, body: parsed };
  }

  const checks: CheckResult[] = [];
  let announced: Capability[] | undefined;

  async function check(id: string, capability: CheckResult['capability'], title: string, body: () => Promise<void>) {
    if (only && capability !== 'discovery' && !only.includes(id) && !only.includes(capability)) return;
    const result: CheckResult = { id, capability, title, status: 'passed' };
    try {
      if (capability !== 'discovery') {
        if (!announced) throw new Skip('discovery failed');
        if (capability !== 'general' && !announced.includes(capability)) throw new Skip('capability not announced');
      }
      await body();
    } catch (thrown) {
      result.status = thrown instanceof Skip ? 'skipped' : 'failed';
      result.detail = thrown instanceof Error ? thrown.message : String(thrown);
    }
    checks.push(result);
  }

  const need = <T>(value: T | undefined, name: string): T => {
    if (value === undefined) throw new Skip(`needs resources.${name}`);
    return value;
  };

  // ---- discovery -----------------------------------------------------------

  await check('discovery.document', 'discovery', 'Discovery is public and well formed', async () => {
    const reply = await call(ROUTES.discovery);
    status(reply, 200, 'GET discovery');
    const { contract, name, capabilities } = reply.body ?? {};
    assert(typeof contract === 'string' && typeof name === 'string', '"contract" and "name" must be strings');
    assert(Array.isArray(capabilities), '"capabilities" must be an array');
    announced = capabilities as Capability[];
  });

  await check('discovery.version', 'discovery', 'Contract version is compatible', async () => {
    const reply = await call(ROUTES.discovery);
    const version = String(reply.body?.contract);
    const minor = (v: string) => v.split('.').slice(0, 2).join('.');
    assert(minor(version) === minor(CONTRACT_VERSION), `backend implements ${version}, suite checks ${CONTRACT_VERSION}`);
  });

  // ---- session -------------------------------------------------------------

  await check('session.anonymous', 'session', 'Anonymous session answers 200 with loginUrl', async () => {
    const reply = await call(ROUTES.session);
    status(reply, 200, 'anonymous GET /session');
    assert(reply.body?.authenticated === false, '"authenticated" must be false');
    assert(typeof reply.body.loginUrl === 'string' && reply.body.loginUrl, '"loginUrl" is missing');
  });

  await check('session.authenticated', 'session', 'Signed-in users are identified and distinct', async () => {
    const ids: string[] = [];
    for (const user of ['a', 'b'] as const) {
      const reply = await call(ROUTES.session, { user });
      status(reply, 200, `GET /session as ${user}`);
      assert(reply.body?.authenticated === true, `user ${user} is not authenticated`);
      assert(typeof reply.body.user?.id === 'string', `user ${user} has no id`);
      ids.push(reply.body.user.id);
    }
    assert(ids[0] !== ids[1], 'users a and b have the same id');
  });

  await check('session.return-to', 'session', 'loginUrl does not redirect to a disallowed origin', async () => {
    const evil = new URL(need(resources.disallowedOrigin, 'disallowedOrigin'));
    const allowed = new URL(resources.allowedOrigin ?? base);
    const session = await call(ROUTES.session);
    const login = new URL(session.body.loginUrl, `${base}/`);
    const payloads = [
      `${evil.origin}/steal`,
      `//${evil.host}/steal`,
      `/\\${evil.host}/steal`,
      `${allowed.protocol}//${allowed.hostname}.${evil.hostname}/steal`,
      `${allowed.origin}@${evil.host}/steal`,
    ];
    for (const returnTo of payloads) {
      login.searchParams.set('returnTo', returnTo);
      const response = await doFetch(login.toString(), { redirect: 'manual' });
      const location = response.headers.get('location');
      if (!location) continue;
      const { hostname } = new URL(location, login);
      assert(
        hostname !== evil.hostname && !hostname.endsWith(`.${evil.hostname}`),
        `returnTo=${returnTo} redirected to ${location}`,
      );
    }
  });

  // ---- access --------------------------------------------------------------

  const accessPath = (query: AccessQuery) =>
    `${ROUTES.access}?${new URLSearchParams(
      Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined),
    )}`;

  await check('access.decision', 'access', 'Access answers 200 with a decision, with or without session', async () => {
    for (const user of [undefined, 'a'] as const) {
      const reply = await call(accessPath({ kind: 'page', path: `/${unique('page')}` }), { user });
      status(reply, 200, 'GET /access');
      assert(typeof reply.body?.allow === 'boolean', '"allow" must be a boolean');
      if (!reply.body.allow) assert(typeof reply.body.reason === 'string', 'a deny needs a "reason"');
    }
  });

  await check('access.anonymous-restricted', 'access', 'Restricted resources deny anonymous users with 200', async () => {
    const reply = await call(accessPath(need(resources.restricted, 'restricted')));
    status(reply, 200, 'anonymous GET /access');
    same(reply.body?.allow, false, 'allow');
    same(reply.body?.reason, 'unauthenticated', 'reason');
  });

  /**
   * A state-changing request without the header, or with an empty one, gets 400 with
   * or without a session.
   */
  async function rejectsWithoutHeader(send: (extra: Call) => Promise<Reply>) {
    for (const [extra, what] of [
      [{ user: 'a', contractHeader: false }, 'signed in, no header'],
      [{ user: 'a', contractHeader: '' }, 'signed in, empty header'],
      [{ contractHeader: false }, 'anonymous, no header'],
      [{ contractHeader: '' }, 'anonymous, empty header'],
    ] as const) {
      error(await send(extra), 400, 'missing-contract-header', what);
    }
  }

  // ---- progress ------------------------------------------------------------

  const document = (courseId: string, points = 0): ProgressDocument => ({
    courseId,
    lessons: {
      intro: { lessonSlug: 'intro', completed: true, completedAt: 2000, quizScore: 80, quizPassed: true, timeSpent: 5, lastAccessedAt: 2000, points },
    },
    completedLessons: ['intro'],
    totalPoints: points,
    badges: [],
    startedAt: 1000,
    lastAccessedAt: 2000,
    totalLessons: 2,
    progressPercentage: 50,
  });

  const put = (courseId: string, points: number, baseRevision?: string, user: TestUser = 'a') =>
    call(ROUTES.progress(courseId), { method: 'PUT', user, body: { progress: document(courseId, points), baseRevision } });

  const read = (courseId: string, user: TestUser = 'a') => call(ROUTES.progress(courseId), { user });

  async function create(courseId: string, points = 0): Promise<string> {
    const reply = await put(courseId, points);
    status(reply, 200, 'first PUT');
    assert(typeof reply.body?.revision === 'string' && reply.body.revision, '"revision" must be a non-empty string');
    same(reply.body.progress, document(courseId, points), 'saved progress');
    return reply.body.revision;
  }

  await check('progress.unauthenticated', 'progress', 'Progress needs a session', async () => {
    const course = unique('course');
    error(await call(ROUTES.progress(course)), 401, 'unauthenticated', 'anonymous GET');
    error(
      await call(ROUTES.progress(course), { method: 'PUT', body: { progress: document(course) } }),
      401,
      'unauthenticated',
      'anonymous PUT',
    );
  });

  await check('progress.not-found', 'progress', 'Missing progress answers 404 not-found', async () => {
    error(await read(unique('course')), 404, 'not-found', 'GET');
  });

  await check('progress.create-read', 'progress', 'Saved progress is read back as sent', async () => {
    const course = unique('course');
    const revision = await create(course, 10);
    const reply = await read(course);
    status(reply, 200, 'GET');
    same(reply.body, { progress: document(course, 10), revision }, 'stored response');
  });

  await check('progress.update', 'progress', 'A current baseRevision updates and changes the revision', async () => {
    const course = unique('course');
    const first = await create(course);
    const reply = await put(course, 5, first);
    status(reply, 200, 'PUT');
    assert(reply.body?.revision !== first, 'revision did not change');
    same((await read(course)).body, { progress: document(course, 5), revision: reply.body.revision }, 'stored response');
  });

  async function conflict(reply: Reply, course: string, what: string) {
    error(reply, 409, 'revision-conflict', what);
    const stored = (await read(course)).body;
    same(reply.body.current, stored, `${what}: "current"`);
    return stored;
  }

  await check('progress.stale-revision', 'progress', 'A stale baseRevision answers 409 with current', async () => {
    const course = unique('course');
    const first = await create(course);
    status(await put(course, 5, first), 200, 'second PUT');
    const stored = await conflict(await put(course, 99, first), course, 'stale PUT');
    same(stored.progress, document(course, 5), 'stored progress after conflict');
  });

  await check('progress.missing-revision', 'progress', 'A missing baseRevision on existing progress answers 409', async () => {
    const course = unique('course');
    await create(course, 5);
    const stored = await conflict(await put(course, 99), course, 'PUT without baseRevision');
    same(stored.progress, document(course, 5), 'stored progress after conflict');
  });

  async function race(course: string, baseRevision?: string) {
    const replies = await Promise.all([1, 2, 3, 4, 5].map((n) => put(course, n, baseRevision)));
    const winners = replies.filter((r) => r.status === 200);
    same(winners.length, 1, `successful writes among ${replies.map((r) => r.status).join(', ')}`);
    for (const reply of replies) if (reply !== winners[0]) error(reply, 409, 'revision-conflict', 'losing PUT');
    same((await read(course)).body, winners[0].body, 'stored response is the winner');
  }

  await check('progress.concurrent-create', 'progress', 'Concurrent first writes have one winner', async () => {
    await race(unique('course'));
  });

  await check('progress.concurrent-update', 'progress', 'Concurrent writes on one revision have one winner', async () => {
    const course = unique('course');
    await race(course, await create(course));
  });

  await check('progress.revision-without-document', 'progress', 'A baseRevision with nothing stored creates', async () => {
    const course = unique('course');
    const reply = await put(course, 5, 'gone');
    status(reply, 200, 'PUT');
    same((await read(course)).body, { progress: document(course, 5), revision: reply.body?.revision }, 'stored response');
  });

  await check('progress.course-mismatch', 'progress', 'A body for another course answers 400', async () => {
    const course = unique('course');
    const reply = await call(ROUTES.progress(course), {
      method: 'PUT',
      user: 'a',
      body: { progress: document(unique('other')) },
    });
    error(reply, 400, 'bad-request', 'PUT');
    error(await read(course), 404, 'not-found', 'GET after rejected PUT');
  });

  await check('progress.isolation', 'progress', 'Users only see their own progress', async () => {
    const course = unique('course');
    await create(course, 5);
    error(await read(course, 'b'), 404, 'not-found', 'GET as b');
    status(await put(course, 7, undefined, 'b'), 200, 'first PUT as b');
    same((await read(course)).body?.progress, document(course, 5), 'progress of a after b wrote');
    same((await read(course, 'b')).body?.progress, document(course, 7), 'progress of b');
  });

  await check('progress.contract-header', 'progress', 'PUT needs a non-empty contract header', async () => {
    const course = unique('course');
    const body = { progress: document(course) };
    const write = (extra: Call) => call(ROUTES.progress(course), { method: 'PUT', body, ...extra });
    await rejectsWithoutHeader(write);
    error(await read(course), 404, 'not-found', 'GET after rejected PUT');
    status(await write({ user: 'a', contractHeader: '9.9' }), 200, 'PUT with another header value');
  });

  // ---- events --------------------------------------------------------------

  const event = (id = unique('event')): LearningEvent => ({
    id,
    type: 'lesson.completed',
    courseId: `${run}-events`,
    lessonSlug: 'intro',
    occurredAt: new Date().toISOString(),
  });

  const send = (events: LearningEvent[], extra: Call = { user: 'a' }) =>
    call(ROUTES.events, { method: 'POST', body: { events }, ...extra });

  const receipt = (reply: Reply, accepted: LearningEvent[], duplicated: LearningEvent[], what: string) => {
    status(reply, 202, what);
    const ids = (list: unknown) => (Array.isArray(list) ? [...list].sort(byCode) : list);
    same(ids(reply.body?.accepted), accepted.map((e) => e.id).sort(byCode), `${what}: accepted`);
    same(ids(reply.body?.duplicated), duplicated.map((e) => e.id).sort(byCode), `${what}: duplicated`);
  };

  await check('events.unauthenticated', 'events', 'Events need a session', async () => {
    error(await send([event()], {}), 401, 'unauthenticated', 'anonymous POST');
  });

  await check('events.idempotent', 'events', 'Events are accepted once per id', async () => {
    const [one, two] = [event(), event()];
    receipt(await send([one]), [one], [], 'first POST');
    receipt(await send([one, two]), [two], [one], 'second POST');
    receipt(await send([one, two]), [], [one, two], 'resent POST');
  });

  await check('events.same-batch', 'events', 'An id repeated in one request is accepted once', async () => {
    const one = event();
    receipt(await send([one, one]), [one], [one], 'POST');
  });

  await check('events.per-user', 'events', 'Event ids are scoped to the user', async () => {
    const one = event();
    receipt(await send([one]), [one], [], 'POST as a');
    receipt(await send([one], { user: 'b' }), [one], [], 'POST as b');
  });

  await check('events.limit', 'events', 'At most 100 events per request', async () => {
    const hundred = Array.from({ length: 100 }, () => event());
    receipt(await send(hundred), hundred, [], 'POST of 100');
    const over = Array.from({ length: 101 }, () => event());
    error(await send(over), 400, 'bad-request', 'POST of 101');
    receipt(await send([over[0]]), [over[0]], [], 'event of the rejected batch');
  });

  await check('events.contract-header', 'events', 'POST needs a non-empty contract header', async () => {
    const [one, two] = [event(), event()];
    await rejectsWithoutHeader((extra) => send([one], extra));
    receipt(await send([one]), [one], [], 'event of the rejected requests');
    receipt(await send([two], { user: 'a', contractHeader: '9.9' }), [two], [], 'POST with another header value');
  });

  // ---- attempts ------------------------------------------------------------

  type Quiz = { courseId: string; lessonSlug: string; quizId: string };

  const newQuiz = (): Quiz => ({ courseId: unique('course'), lessonSlug: 'intro', quizId: unique('quiz') });

  const attempt = ({ courseId, lessonSlug, quizId }: Quiz): AttemptWrite => ({
    id: unique('attempt'),
    courseId,
    lessonSlug,
    quizId,
    score: 50,
    passed: false,
    occurredAt: new Date().toISOString(),
  });

  const record = (body: AttemptWrite, extra: Call = { user: 'a' }) =>
    call(ROUTES.attempts, { method: 'POST', body, ...extra });

  const attemptsPath = ({ courseId, quizId }: Quiz) => `${ROUTES.attempts}?${new URLSearchParams({ courseId, quizId })}`;

  async function count(quiz: Quiz, user: TestUser = 'a') {
    const reply = await call(attemptsPath(quiz), { user });
    status(reply, 200, 'GET /attempts');
    return counters(reply.body, 'GET /attempts');
  }

  await check('attempts.unauthenticated', 'attempts', 'Attempts need a session', async () => {
    const quiz = newQuiz();
    error(await call(attemptsPath(quiz)), 401, 'unauthenticated', 'anonymous GET');
    error(await record(attempt(quiz), {}), 401, 'unauthenticated', 'anonymous POST');
  });

  await check('attempts.record', 'attempts', 'A new attempt answers 201 and is counted', async () => {
    const quiz = newQuiz();
    same((await count(quiz)).used, 0, 'used before');
    const reply = await record(attempt(quiz));
    status(reply, 201, 'POST');
    const after = counters(reply.body, 'POST');
    same(after.used, 1, 'used after');
    same(await count(quiz), after, 'GET after POST');
  });

  await check('attempts.idempotent', 'attempts', 'A repeated id answers 200 and is not counted again', async () => {
    const quiz = newQuiz();
    const body = attempt(quiz);
    const first = await record(body);
    status(first, 201, 'first POST');
    const retry = await record(body);
    status(retry, 200, 'repeated POST');
    same(counters(retry.body, 'repeated POST'), counters(first.body, 'first POST'), 'counters');
    same((await count(quiz)).used, 1, 'used');
  });

  await check('attempts.concurrent-retry', 'attempts', 'Concurrent copies of one attempt count once', async () => {
    const quiz = newQuiz();
    const body = attempt(quiz);
    const replies = await Promise.all([1, 2, 3, 4, 5].map(() => record(body)));
    for (const reply of replies) status(reply, [200, 201], 'concurrent POST');
    same(replies.filter((r) => r.status === 201).length, 1, 'number of 201 answers');
    same((await count(quiz)).used, 1, 'used');
  });

  await check('attempts.retry-other-quiz', 'attempts', 'A recorded id keeps answering for its own quiz', async () => {
    const [quiz, other] = [newQuiz(), newQuiz()];
    const body = attempt(quiz);
    const first = await record(body);
    status(first, 201, 'first POST');
    const retry = await record({ ...attempt(other), id: body.id });
    status(retry, 200, 'same id for another quiz');
    same(counters(retry.body, 'retry'), counters(first.body, 'first POST'), 'counters');
    same((await count(other)).used, 0, 'used on the other quiz');
  });

  await check('attempts.isolation', 'attempts', 'Users only see their own attempts', async () => {
    const quiz = newQuiz();
    status(await record(attempt(quiz)), 201, 'POST as a');
    same((await count(quiz, 'b')).used, 0, 'used by b');
  });

  await check('attempts.per-user-ids', 'attempts', 'Attempt ids are scoped to the user', async () => {
    const quiz = newQuiz();
    const body = attempt(quiz);
    status(await record(body), 201, 'POST as a');
    const reply = await record(body, { user: 'b' });
    status(reply, 201, 'POST of the same id as b');
    same(counters(reply.body, 'POST as b').used, 1, 'used by b');
    same((await count(quiz)).used, 1, 'used by a');
  });

  await check('attempts.concurrent-last', 'attempts', 'Concurrent attempts cannot exceed the limit', async () => {
    const quiz = need(resources.quiz, 'quiz');
    let { used, max, remaining } = await count(quiz, 'b');
    same(max, quiz.max, 'max');
    if (remaining === 0) throw new Skip('user b has no attempts left on resources.quiz; reset the test data');
    while (used < quiz.max - 1) {
      status(await record(attempt(quiz), { user: 'b' }), 201, 'POST within the limit');
      used++;
    }
    const replies = await Promise.all([1, 2, 3, 4, 5].map(() => record(attempt(quiz), { user: 'b' })));
    const winners = replies.filter((r) => r.status === 201);
    same(winners.length, 1, `recorded attempts among ${replies.map((r) => r.status).join(', ')}`);
    for (const reply of replies) if (reply !== winners[0]) error(reply, 409, 'attempts-exceeded', 'losing POST');
    same((await count(quiz, 'b')).used, quiz.max, 'used');
  });

  await check('attempts.limit', 'attempts', 'The limit answers 409, and retries still answer 200', async () => {
    const quiz = need(resources.quiz, 'quiz');
    let now = await count(quiz);
    same(now.max, quiz.max, 'max');
    if (now.remaining === 0) throw new Skip('user a has no attempts left on resources.quiz; reset the test data');
    let last: AttemptWrite | undefined;
    while (now.used < quiz.max) {
      last = attempt(quiz);
      const reply = await record(last);
      status(reply, 201, 'POST within the limit');
      const next = counters(reply.body, 'POST');
      same(next.used, now.used + 1, 'used');
      now = next;
    }
    assert(last, 'no attempt was recorded');
    error(await record(attempt(quiz)), 409, 'attempts-exceeded', 'POST over the limit');
    const retry = await record(last);
    status(retry, 200, 'retry of a recorded id after the limit');
    same(counters(retry.body, 'retry'), now, 'counters');
    same(await count(quiz), now, 'counters after rejected attempt');
  });

  await check('attempts.contract-header', 'attempts', 'POST needs a non-empty contract header', async () => {
    const quiz = newQuiz();
    const body = attempt(quiz);
    await rejectsWithoutHeader((extra) => record(body, extra));
    same((await count(quiz)).used, 0, 'used after rejected POSTs');
    status(await record(body, { user: 'a', contractHeader: '9.9' }), 201, 'POST with another header value');
  });

  // ---- CORS ----------------------------------------------------------------

  const has = (capability: Capability) => announced?.includes(capability);
  const corsTarget = () => (has('session') ? ROUTES.session : ROUTES.discovery);

  const preflight = (path: string, origin: string, method: string) =>
    call(path, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': `content-type,${CONTRACT_HEADER.toLowerCase()}`,
      },
    });

  function corsHeaders(reply: Reply, origin: string, what: string) {
    same(reply.headers.get('access-control-allow-origin'), origin, `${what}: Access-Control-Allow-Origin`);
    same(reply.headers.get('access-control-allow-credentials'), 'true', `${what}: Access-Control-Allow-Credentials`);
    const vary = (reply.headers.get('vary') ?? '').toLowerCase().split(',').map((v) => v.trim());
    assert(vary.includes('origin'), `${what}: "Vary: Origin" is missing`);
  }

  /** The state-changing operations of the announced capabilities, one per method. */
  const writes = () => {
    const list: { method: 'POST' | 'PUT'; path: string }[] = [];
    if (has('progress')) list.push({ method: 'PUT', path: ROUTES.progress(unique('course')) });
    const post = has('events') ? ROUTES.events : has('attempts') ? ROUTES.attempts : has('session') ? ROUTES.logout : '';
    if (post) list.push({ method: 'POST', path: post });
    return list;
  };

  await check('cors.allowed-origin', 'general', 'The allowed origin gets credentialed CORS headers', async () => {
    const origin = need(resources.allowedOrigin, 'allowedOrigin');
    corsHeaders(await call(corsTarget(), { headers: { Origin: origin } }), origin, 'GET');
  });

  await check('cors.preflight', 'general', 'POST and PUT preflights allow the request', async () => {
    const origin = need(resources.allowedOrigin, 'allowedOrigin');
    for (const { method, path } of writes()) {
      const reply = await preflight(path, origin, method);
      const what = `${method} preflight`;
      status(reply, [200, 204], what);
      corsHeaders(reply, origin, what);
      const list = (name: string) =>
        (reply.headers.get(name) ?? '').toLowerCase().split(',').map((v) => v.trim());
      for (const header of ['content-type', CONTRACT_HEADER.toLowerCase()]) {
        assert(list('access-control-allow-headers').includes(header), `${what} does not allow the ${header} header`);
      }
      assert(list('access-control-allow-methods').includes(method.toLowerCase()), `${what} does not allow ${method}`);
    }
  });

  await check('cors.error-response', 'general', 'Error responses carry the CORS headers', async () => {
    const origin = need(resources.allowedOrigin, 'allowedOrigin');
    const [write] = writes();
    if (!write) throw new Skip('no state-changing operation is announced');
    // no contract header, so this is a 400 whatever the session
    const reply = await call(write.path, {
      method: write.method,
      headers: { Origin: origin },
      contractHeader: false,
      body: {},
    });
    status(reply, 400, 'request without the contract header');
    corsHeaders(reply, origin, 'error response');
  });

  await check('cors.disallowed-origin', 'general', 'Other origins are not allowed, and never with *', async () => {
    const origin = need(resources.disallowedOrigin, 'disallowedOrigin');
    const refused = (reply: Reply, what: string) => {
      const allowed = reply.headers.get('access-control-allow-origin');
      assert(allowed !== origin && allowed !== '*', `${what}: Access-Control-Allow-Origin is ${allowed}`);
    };
    refused(await call(corsTarget(), { headers: { Origin: origin } }), 'GET');
    for (const { method, path } of writes()) refused(await preflight(path, origin, method), `${method} preflight`);
  });

  // ---- logout (last, because it ends a session) ----------------------------

  await check('session.logout-contract-header', 'session', 'Logout needs a non-empty contract header', async () => {
    const headers = await authenticate('a');
    for (const [credentials, value] of [[headers, false], [headers, ''], [{}, false], [{}, '']] as const) {
      const reply = await call(ROUTES.logout, { method: 'POST', headers: credentials, contractHeader: value });
      const what = `POST logout ${credentials === headers ? 'signed in' : 'anonymous'}, ${value === '' ? 'empty' : 'no'} header`;
      error(reply, 400, 'missing-contract-header', what);
    }
    same((await call(ROUTES.session, { headers })).body?.authenticated, true, 'authenticated after rejected logout');
  });

  await check('session.logout', 'session', 'Logout ends the session and is idempotent', async () => {
    const headers = await authenticate('a');
    const first = await call(ROUTES.logout, { method: 'POST', headers });
    status(first, 204, 'first logout');
    const after = await call(ROUTES.session, { headers: withCookies(headers, first.headers) });
    same(after.body?.authenticated, false, 'authenticated after logout, with its cookie changes applied');
    status(await call(ROUTES.logout, { method: 'POST', headers }), 204, 'repeated logout');
    status(await call(ROUTES.logout, { method: 'POST' }), 204, 'anonymous logout');
  });

  const total = (wanted: CheckStatus) => checks.filter((c) => c.status === wanted).length;
  return {
    contract: CONTRACT_VERSION,
    passed: total('passed'),
    failed: total('failed'),
    skipped: total('skipped'),
    checks,
  };
}
