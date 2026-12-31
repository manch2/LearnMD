import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { runConformance, type ConformanceOptions, type ConformanceReport } from './conformance';
import { CONTRACT_HEADER, CONTRACT_VERSION, type Capability, type ErrorCode } from './index';

const SITE = 'https://site.example';

/** The mistake under test: `site.example.evil.test` starts with the labels of `site.example`. */
function sameFirstLabels(candidate: string, site: string): boolean {
  const labels = new URL(candidate).hostname.split('.');
  return new URL(site).hostname.split('.').every((label, i) => labels[i] === label);
}
const EVIL = 'https://evil.example';
const BASE = 'https://api.example';

type Bug =
  | 'wrong-version'
  | 'anonymous-session-401'
  | 'open-redirect'
  | 'open-redirect-relative'
  | 'open-redirect-prefix'
  | 'auth-before-header'
  | 'empty-header-accepted'
  | 'strict-header-value'
  | 'stale-without-document'
  | 'batch-not-deduped'
  | 'retry-uses-body-quiz'
  | 'attempts-global-ids'
  | 'limit-race'
  | 'cors-no-vary'
  | 'cors-error-without-headers'
  | 'cors-preflight-reflects'
  | 'cors-no-post'
  | 'logout-sets-other-cookie'
  /** Not a bug: a stateless backend that only expires the cookie. */
  | 'stateless-logout'
  | 'access-401'
  | 'no-auth'
  | 'no-isolation'
  | 'progress-race'
  | 'no-revision-required'
  | 'conflict-without-current'
  | 'no-course-check'
  | 'events-not-deduped'
  | 'events-global-ids'
  | 'no-event-limit'
  | 'attempts-recounted'
  | 'retry-rejected-when-exhausted'
  | 'no-attempt-limit'
  | 'no-header-check'
  | 'cors-wildcard'
  | 'cors-reflects-any'
  | 'logout-not-idempotent'
  | 'logout-keeps-session'
  | 'plain-text-errors';

const resources = {
  restricted: { kind: 'course', path: '/courses/private', courseId: 'private' } as const,
  quiz: { courseId: 'exam', lessonSlug: 'final', quizId: 'q1', max: 3 },
  allowedOrigin: SITE,
  disallowedOrigin: EVIL,
};

/** A minimal correct backend; `bug` breaks exactly one rule. */
function backend(bug?: Bug, capabilities: Capability[] = ['session', 'access', 'progress', 'events', 'attempts']) {
  const sessions = new Map<string, string>();
  const progress = new Map<string, { progress: unknown; revision: string }>();
  const events = new Set<string>();
  const attempts = new Map<string, Set<string>>();
  const attemptQuiz = new Map<string, string>();
  let serial = 0;

  const authenticate = (user: string) => {
    const token = `${user}-${++serial}`;
    sessions.set(token, user);
    return { cookie: `learnmd_session=${token}` };
  };

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    const cors: Record<string, string> = {};
    if (bug === 'cors-wildcard') cors['access-control-allow-origin'] = '*';
    else if (
      origin &&
      (origin === SITE ||
        bug === 'cors-reflects-any' ||
        (bug === 'cors-preflight-reflects' && request.headers.has('access-control-request-method')))
    ) {
      cors['access-control-allow-origin'] = origin;
      cors['access-control-allow-credentials'] = 'true';
      cors['access-control-allow-methods'] = bug === 'cors-no-post' ? 'GET, PUT' : 'GET, POST, PUT';
      if (bug !== 'cors-no-vary') cors.vary = 'Origin';
      cors['access-control-allow-headers'] = `Content-Type, ${CONTRACT_HEADER}`;
    }
    const json = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
      new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { ...cors, ...headers } });
    const fail = (status: number, code: ErrorCode, extra: object = {}) =>
      bug === 'cors-error-without-headers'
        ? Response.json({ error: { code, message: code }, ...extra }, { status })
        : bug === 'plain-text-errors'
        ? new Response(code, { status, headers: cors })
        : json(status, { error: { code, message: code }, ...extra });

    if (request.method === 'OPTIONS') return json(204);

    const token = /learnmd_session=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1];
    const user = token ? sessions.get(token) : undefined;
    const path = url.pathname;
    const body: any = request.method === 'GET' ? undefined : await request.text().then((t) => (t ? JSON.parse(t) : undefined));
    const version = request.headers.get(CONTRACT_HEADER);
    const headerMissing =
      request.method !== 'GET' &&
      bug !== 'no-header-check' &&
      (bug === 'empty-header-accepted'
        ? version === null
        : bug === 'strict-header-value'
          ? version !== CONTRACT_VERSION
          : !version);

    if (path === '/.well-known/learnmd.json') {
      return json(200, { contract: bug === 'wrong-version' ? '0.2' : CONTRACT_VERSION, name: 'Test', capabilities });
    }
    if (path === '/session') {
      if (user) return json(200, { authenticated: true, user: { id: user } });
      if (bug === 'anonymous-session-401') return fail(401, 'unauthenticated');
      return json(200, { authenticated: false, loginUrl: `${BASE}/login` });
    }
    if (path === '/login') {
      const returnTo = url.searchParams.get('returnTo')!;
      const allowed =
        bug === 'open-redirect' ||
        (bug === 'open-redirect-relative' && returnTo.startsWith('/')) ||
        (bug === 'open-redirect-prefix' && URL.canParse(returnTo) && sameFirstLabels(returnTo, SITE)) ||
        (URL.canParse(returnTo) && new URL(returnTo).origin === SITE);
      if (!allowed) return fail(400, 'bad-request');
      return json(302, undefined, { location: returnTo });
    }
    if (path === '/session/logout') {
      if (bug === 'auth-before-header' && !user) return json(204);
      if (headerMissing) return fail(400, 'missing-contract-header');
      if (bug === 'logout-not-idempotent' && !user) return fail(401, 'unauthenticated');
      if (bug === 'logout-keeps-session') return json(204);
      const expire = { 'set-cookie': 'learnmd_session=; Max-Age=0; Path=/; HttpOnly' };
      if (bug === 'logout-sets-other-cookie') return json(204, undefined, { 'set-cookie': 'theme=dark; Path=/' });
      if (bug === 'stateless-logout') return json(204, undefined, expire);
      if (token) sessions.delete(token);
      return json(204, undefined, expire);
    }
    if (path === '/access') {
      const restricted = url.searchParams.get('path')!.startsWith('/courses/private');
      if (restricted && !user) {
        return bug === 'access-401' ? fail(401, 'unauthenticated') : json(200, { allow: false, reason: 'unauthenticated' });
      }
      return json(200, { allow: true });
    }

    const anonymous = !user && bug !== 'no-auth';
    if (anonymous && bug === 'auth-before-header') return fail(401, 'unauthenticated');
    if (headerMissing) return fail(400, 'missing-contract-header');
    if (anonymous) return fail(401, 'unauthenticated');
    const owner = bug === 'no-isolation' ? 'all' : (user ?? 'nobody');

    if (path.startsWith('/progress/')) {
      const courseId = decodeURIComponent(path.slice('/progress/'.length));
      const key = JSON.stringify([owner, courseId]);
      const stored = progress.get(key);
      if (request.method === 'GET') return stored ? json(200, stored) : fail(404, 'not-found');
      if (body.progress.courseId !== courseId && bug !== 'no-course-check') return fail(400, 'bad-request');
      if (bug === 'progress-race') await new Promise((done) => setTimeout(done, 5));
      const stale =
        !!stored && (body.baseRevision ? body.baseRevision !== stored.revision : bug !== 'no-revision-required');
      if (stale || (bug === 'stale-without-document' && body.baseRevision && !stored)) return fail(409, 'revision-conflict', bug === 'conflict-without-current' ? {} : { current: stored });
      const next = { progress: body.progress, revision: String(++serial) };
      progress.set(key, next);
      return json(200, next);
    }

    if (path === '/events') {
      if (body.events.length > 100 && bug !== 'no-event-limit') return fail(400, 'bad-request');
      const accepted: string[] = [];
      const duplicated: string[] = [];
      const before = new Set(events);
      for (const { id } of body.events) {
        const key = JSON.stringify([bug === 'events-global-ids' ? '' : owner, id]);
        const seen = bug === 'batch-not-deduped' ? before : events;
        (seen.has(key) && bug !== 'events-not-deduped' ? duplicated : accepted).push(id);
        events.add(key);
      }
      return json(202, { accepted, duplicated });
    }

    if (path === '/attempts') {
      const source = body ?? Object.fromEntries(url.searchParams);
      const idKey = JSON.stringify([bug === 'attempts-global-ids' ? '' : owner, body?.id]);
      const recorded = body && bug !== 'retry-uses-body-quiz' ? attemptQuiz.get(idKey) : undefined;
      const key = recorded ?? JSON.stringify([owner, source.courseId, source.quizId]);
      const ids = attempts.get(key) ?? new Set<string>();
      attempts.set(key, ids);
      const max = JSON.parse(key)[2] === resources.quiz.quizId ? resources.quiz.max : null;
      const counters = () => ({ used: ids.size, max, remaining: max === null ? null : Math.max(0, max - ids.size) });
      if (request.method === 'GET') return json(200, counters());
      const exhausted = max !== null && ids.size >= max && bug !== 'no-attempt-limit';
      if (exhausted && bug === 'retry-rejected-when-exhausted') return fail(409, 'attempts-exceeded');
      if (recorded || ids.has(body.id)) {
        if (bug !== 'attempts-recounted') return json(200, counters());
        ids.add(`${body.id}-${++serial}`);
        return json(201, counters());
      }
      if (exhausted) return fail(409, 'attempts-exceeded');
      if (bug === 'limit-race') await new Promise((done) => setTimeout(done, 5));
      attemptQuiz.set(idKey, key);
      ids.add(body.id);
      return json(201, counters());
    }

    return fail(404, 'not-found');
  }

  const fetch = ((input: string, init?: RequestInit) => handle(new Request(input, init))) as typeof globalThis.fetch;
  return { fetch, authenticate, handle };
}

function conform(bug?: Bug, over: Partial<ConformanceOptions> = {}, capabilities?: Capability[]) {
  const { fetch, authenticate } = backend(bug, capabilities);
  return runConformance({ baseUrl: BASE, fetch, authenticate, resources, ...over });
}

const withStatus = (report: ConformanceReport, status: string) =>
  report.checks.filter((c) => c.status === status).map((c) => c.id);

describe('runConformance', () => {
  it('passes every check against a correct backend', async () => {
    const report = await conform();
    expect(report.checks.filter((c) => c.status !== 'passed')).toEqual([]);
    expect(report).toMatchObject({ contract: CONTRACT_VERSION, failed: 0, skipped: 0 });
    expect(report.passed).toBe(report.checks.length);
    expect(new Set(report.checks.map((c) => c.id)).size).toBe(report.checks.length);
  });

  it('works over real HTTP with the global fetch', async () => {
    const { handle, authenticate } = backend();
    const server = createServer(async (incoming, outgoing) => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const response = await handle(
        new Request(`${BASE}${incoming.url}`, {
          method: incoming.method,
          headers: incoming.headers as Record<string, string>,
          body: chunks.length ? Buffer.concat(chunks).toString() : undefined,
        }),
      );
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(await response.text());
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      // the fake login page lives on BASE, so the return-to check does not apply here
      const report = await runConformance({ baseUrl, authenticate, resources: { ...resources, disallowedOrigin: undefined } });
      expect(report.checks.filter((c) => c.status === 'failed')).toEqual([]);
      expect(withStatus(report, 'skipped')).toEqual(['session.return-to', 'cors.disallowed-origin']);
    } finally {
      server.close();
    }
  });

  it('accepts a logout that only expires the cookie', async () => {
    const report = await conform('stateless-logout');
    expect(withStatus(report, 'failed')).toEqual([]);
  });

  it('skips the checks that need resources', async () => {
    const report = await conform(undefined, { resources: undefined });
    expect(report.failed).toBe(0);
    expect(withStatus(report, 'skipped')).toEqual([
      'session.return-to',
      'access.anonymous-restricted',
      'attempts.concurrent-last',
      'attempts.limit',
      'cors.allowed-origin',
      'cors.preflight',
      'cors.error-response',
      'cors.disallowed-origin',
    ]);
  });

  it('skips capabilities that are not announced', async () => {
    const report = await conform(undefined, {}, ['progress']);
    expect(report.failed).toBe(0);
    const ran = report.checks.filter((c) => c.status === 'passed').map((c) => c.capability);
    expect(new Set(ran)).toEqual(new Set(['discovery', 'progress', 'general']));
  });

  it('runs only what "only" selects, plus discovery', async () => {
    const report = await conform(undefined, { only: ['events', 'progress.update'] });
    expect(new Set(report.checks.map((c) => c.id.split('.')[0]))).toEqual(new Set(['discovery', 'events', 'progress']));
    expect(report.checks.filter((c) => c.capability === 'progress').map((c) => c.id)).toEqual(['progress.update']);
  });

  it('reports an unreachable backend without throwing', async () => {
    const report = await conform(undefined, {
      fetch: () => Promise.reject(new Error('connection refused')),
    });
    expect(report.passed).toBe(0);
    expect(withStatus(report, 'failed')).toEqual(['discovery.document', 'discovery.version']);
    expect(report.skipped).toBe(report.checks.length - 2);
  });

  it.each<[Bug, string[]]>([
    ['wrong-version', ['discovery.version']],
    ['anonymous-session-401', ['session.anonymous']],
    ['open-redirect', ['session.return-to']],
    ['open-redirect-relative', ['session.return-to']],
    ['open-redirect-prefix', ['session.return-to']],
    [
      'auth-before-header',
      ['progress.contract-header', 'events.contract-header', 'attempts.contract-header', 'session.logout-contract-header'],
    ],
    [
      'empty-header-accepted',
      ['progress.contract-header', 'events.contract-header', 'attempts.contract-header', 'session.logout-contract-header'],
    ],
    ['strict-header-value', ['progress.contract-header', 'events.contract-header', 'attempts.contract-header']],
    ['stale-without-document', ['progress.revision-without-document']],
    ['batch-not-deduped', ['events.same-batch']],
    ['retry-uses-body-quiz', ['attempts.retry-other-quiz']],
    ['attempts-global-ids', ['attempts.per-user-ids']],
    ['limit-race', ['attempts.concurrent-last']],
    ['cors-no-vary', ['cors.allowed-origin', 'cors.preflight']],
    ['cors-error-without-headers', ['cors.error-response']],
    ['cors-preflight-reflects', ['cors.disallowed-origin']],
    ['cors-no-post', ['cors.preflight']],
    ['logout-sets-other-cookie', ['session.logout']],
    ['access-401', ['access.anonymous-restricted']],
    ['no-auth', ['progress.unauthenticated', 'events.unauthenticated', 'attempts.unauthenticated']],
    ['no-isolation', ['progress.isolation', 'attempts.isolation', 'events.per-user']],
    ['progress-race', ['progress.concurrent-create', 'progress.concurrent-update']],
    ['no-revision-required', ['progress.missing-revision', 'progress.concurrent-create']],
    ['conflict-without-current', ['progress.stale-revision', 'progress.missing-revision']],
    ['no-course-check', ['progress.course-mismatch']],
    ['events-not-deduped', ['events.idempotent']],
    ['events-global-ids', ['events.per-user']],
    ['no-event-limit', ['events.limit']],
    ['attempts-recounted', ['attempts.idempotent', 'attempts.concurrent-retry']],
    ['retry-rejected-when-exhausted', ['attempts.limit']],
    ['no-attempt-limit', ['attempts.limit']],
    [
      'no-header-check',
      ['progress.contract-header', 'events.contract-header', 'attempts.contract-header', 'session.logout-contract-header'],
    ],
    ['cors-wildcard', ['cors.allowed-origin', 'cors.disallowed-origin']],
    ['cors-reflects-any', ['cors.disallowed-origin']],
    ['logout-not-idempotent', ['session.logout']],
    ['logout-keeps-session', ['session.logout']],
    ['plain-text-errors', ['progress.not-found', 'progress.stale-revision']],
  ])('catches %s', async (bug, expected) => {
    const report = await conform(bug);
    expect(withStatus(report, 'failed')).toEqual(expect.arrayContaining(expected));
  });
});
