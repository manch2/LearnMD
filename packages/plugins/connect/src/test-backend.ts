/** In-memory implementation of the contract, used by the tests only. */
import { CONTRACT_HEADER, mergeProgress, type ProgressDocument } from '@learnmd/contract';

export interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: any;
  headers: Record<string, string>;
  credentials?: RequestCredentials;
}

export function createBackend(overrides: Partial<ReturnType<typeof defaults>> = {}) {
  const state = { ...defaults(), ...overrides };
  const calls: Call[] = [];
  let revision = 0;

  const reply = (status: number, body?: unknown) =>
    ({ status, json: async () => (body === undefined ? Promise.reject(new Error('empty')) : structuredClone(body)) }) as Response;
  const error = (status: number, code: string) => reply(status, { error: { code, message: code } });

  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api/, '');
    const method = init.method ?? 'GET';
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, query: url.searchParams, body, headers, credentials: init.credentials });

    if (state.hang) {
      return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    if (state.down) throw new TypeError('Failed to fetch');
    const forced = state.fail(method, path, body);
    if (forced) return error(forced, 'internal');
    if (method !== 'GET' && !headers[CONTRACT_HEADER]) return error(400, 'missing-contract-header');

    if (path === '/.well-known/learnmd.json') {
      return reply(200, { contract: state.contract, name: 'test', capabilities: state.capabilities });
    }
    if (path === '/session') {
      return reply(200, state.user ? { authenticated: true, user: state.user } : { authenticated: false, loginUrl: state.loginUrl });
    }
    if (path === '/session/logout') {
      state.user = null;
      return reply(204);
    }
    if (path === '/access') return reply(200, state.access(url.searchParams.get('path')!));
    if (state.capabilities.includes('session') && !state.user) return error(401, 'unauthenticated');
    const userId = state.user?.id ?? '';

    if (path.startsWith('/progress/')) {
      const key = `${userId}/${decodeURIComponent(path.slice('/progress/'.length))}`;
      const stored = state.progress.get(key);
      if (method === 'GET') return stored ? reply(200, stored) : error(404, 'not-found');
      if (stored && stored.revision !== body.baseRevision) {
        return reply(409, { error: { code: 'revision-conflict', message: 'conflict' }, current: stored });
      }
      const next = { progress: body.progress as ProgressDocument, revision: `r${++revision}` };
      state.progress.set(key, next);
      return reply(200, next);
    }
    if (path === '/events') {
      const accepted: string[] = [];
      for (const event of body.events) {
        if (state.events.some((seen) => seen.id === event.id)) continue;
        state.events.push({ ...event, userId });
        accepted.push(event.id);
      }
      return reply(202, { accepted, duplicated: [] });
    }
    if (path === '/attempts') {
      const courseId = body?.courseId ?? url.searchParams.get('courseId');
      const quizId = body?.quizId ?? url.searchParams.get('quizId');
      const counters = () => {
        const used = state.attempts.filter((a) => a.userId === userId && a.courseId === courseId && a.quizId === quizId).length;
        const max = state.maxAttempts;
        return { used, max, remaining: max === null ? null : Math.max(0, max - used) };
      };
      if (method === 'GET') return reply(200, counters());
      if (state.attempts.some((a) => a.userId === userId && a.id === body.id)) return reply(200, counters());
      if (counters().remaining === 0) return error(409, 'attempts-exceeded');
      state.attempts.push({ ...body, userId });
      return reply(201, counters());
    }
    return error(404, 'not-found');
  };

  return {
    state,
    calls,
    fetch: fetch as typeof globalThis.fetch,
    sent: (method: string, path: string) => calls.filter((c) => c.method === method && c.path.startsWith(path)),
    /** Simulate a write made from another device. */
    store(userId: string, document: ProgressDocument) {
      const key = `${userId}/${document.courseId}`;
      const current = state.progress.get(key);
      state.progress.set(key, {
        progress: current ? mergeProgress(current.progress, document) : document,
        revision: `r${++revision}`,
      });
    },
  };
}

function defaults() {
  return {
    contract: '0.1',
    capabilities: ['session', 'access', 'progress', 'events', 'attempts'],
    user: { id: 'ana', name: 'Ana', email: 'ana@example.com' } as { id: string; name?: string; email?: string } | null,
    loginUrl: 'https://login.example.com/start',
    down: false,
    hang: false,
    maxAttempts: null as number | null,
    fail: (_method: string, _path: string, _body: any): number | undefined => undefined,
    access: (_path: string): unknown => ({ allow: true }),
    progress: new Map<string, { progress: ProgressDocument; revision: string }>(),
    events: [] as any[],
    attempts: [] as any[],
  };
}
