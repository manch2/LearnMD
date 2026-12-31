import { CONTRACT_HEADER, CONTRACT_VERSION } from '@learnmd/contract';
import { trimSlashes } from './util.js';

export interface HttpResult {
  status: number;
  body: unknown;
}

/** Status 0 means the backend could not be reached (network error or timeout). */
export type HttpRequest = (path: string, init?: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown }) => Promise<HttpResult>;

export const isOk = (status: number) => status >= 200 && status < 300;

/** Worth sending again later. */
export const isTransient = (status: number) => status === 0 || status === 408 || status === 429 || status >= 500;

export function createClient(baseUrl: string, timeoutMs: number, fetchImpl?: typeof fetch): HttpRequest {
  const root = trimSlashes(baseUrl);
  return async (path, init = {}) => {
    const method = init.method ?? 'GET';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (method !== 'GET') headers[CONTRACT_HEADER] = CONTRACT_VERSION;
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const send = fetchImpl ?? globalThis.fetch.bind(globalThis);
      const response = await send(root + path, {
        method,
        headers,
        credentials: 'include',
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: controller.signal,
      });
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        // Empty or non-JSON body; the status is enough.
      }
      return { status: response.status, body };
    } catch {
      return { status: 0, body: null };
    } finally {
      clearTimeout(timer);
    }
  };
}
