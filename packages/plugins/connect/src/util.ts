export function createId(): string {
  // `randomUUID` needs HTTPS or localhost; `getRandomValues` works everywhere
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const parts = Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36));
  return [Date.now().toString(36), ...parts].join('-');
}

const chains = new Map<string, Promise<unknown>>();

/** Run `task` alone: across tabs with Web Locks, within this tab otherwise. */
export function withLock<T>(name: string, task: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;
  if (locks) return locks.request(name, task) as Promise<T>;
  const result = (chains.get(name) ?? Promise.resolve()).then(task);
  chains.set(name, result.catch(() => undefined));
  return result;
}

/** JSON with sorted keys, to compare documents regardless of key order. */
export function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item as object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item
  );
}

export function trimSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === '/') end--;
  return text.slice(0, end);
}

const normalizePath = (path: string) => trimSlashes(path.split(/[?#]/)[0]) || '/';

export function matchPath(pattern: string, path: string): boolean {
  const subtree = /\/\*{1,2}$/.test(pattern);
  const base = subtree ? pattern.replace(/\/\*{1,2}$/, '') : normalizePath(pattern);
  const source = base
    .split('**')
    .map((part) => part.split('*').map((text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
    .join('.*');
  return new RegExp(`^${source}${subtree ? '(/.*)?' : ''}$`, 'i').test(normalizePath(path));
}
