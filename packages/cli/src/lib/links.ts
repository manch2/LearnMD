import { lineAt } from './mdx.js';

export interface ExternalLink {
  url: string;
  line: number;
}

export interface LinkVerdict {
  code: 'LINK_NOT_FOUND' | 'LINK_HOST_NOT_FOUND' | 'LINK_UNVERIFIED';
  severity: 'error' | 'warning';
  detail: string;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<{ status: number; body?: ReadableStream | null }>;

export const LINK_TIMEOUT_MS = 8000;
export const LINK_CONCURRENCY = 6;

/** Every http(s) address written in masked source, so examples inside code are ignored. */
export function externalLinks(masked: string): ExternalLink[] {
  const links: ExternalLink[] = [];
  for (const match of masked.matchAll(/https?:\/\/(?:[^\s<>()"'`[\]{}]|\([^\s<>()"']*\))+/g)) {
    // Punctuation that ends the sentence is not part of the address
    let end = match[0].length;
    while (end > 0 && '.,;:!?*_'.includes(match[0][end - 1])) end--;
    links.push({ url: match[0].slice(0, end), line: lineAt(masked, match.index!) });
  }
  return links;
}

async function checkLink(url: string, fetcher: Fetcher, timeout: number): Promise<LinkVerdict | null> {
  const request = async (method: 'HEAD' | 'GET') => {
    const response = await fetcher(url, {
      method,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeout),
      headers: { 'user-agent': 'learnmd-link-check' },
    });
    // Only the status matters; do not download the page.
    await response.body?.cancel().catch(() => {});
    return response.status;
  };
  try {
    let status = await request('HEAD');
    // Many servers answer HEAD wrongly, so a failure is confirmed with GET.
    if (status >= 400) status = await request('GET');
    if (status < 400) return null;
    if (status === 404 || status === 410) return { code: 'LINK_NOT_FOUND', severity: 'error', detail: `HTTP ${status}` };
    return { code: 'LINK_UNVERIFIED', severity: 'warning', detail: `HTTP ${status}` };
  } catch (error) {
    const failure = error as Error & { cause?: { code?: string } };
    const code = failure.cause?.code;
    if (code === 'ENOTFOUND') return { code: 'LINK_HOST_NOT_FOUND', severity: 'error', detail: 'DNS lookup failed' };
    return { code: 'LINK_UNVERIFIED', severity: 'warning', detail: code ?? failure.name };
  }
}

/** Check each distinct address once, a few at a time. Only failures are returned. */
export async function checkLinksStatus(
  urls: string[],
  fetcher: Fetcher = fetch,
  { timeout = LINK_TIMEOUT_MS, concurrency = LINK_CONCURRENCY } = {}
): Promise<Map<string, LinkVerdict>> {
  const queue = [...new Set(urls)];
  const failures = new Map<string, LinkVerdict>();
  const worker = async () => {
    for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
      const verdict = await checkLink(url, fetcher, timeout);
      if (verdict) failures.set(url, verdict);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return failures;
}
