export function createId(): string {
  const source = globalThis.crypto;
  if (typeof source?.randomUUID === 'function') return source.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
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

const normalizePath = (path: string) => path.split(/[?#]/)[0].replace(/\/+$/, '') || '/';

export function matchPath(pattern: string, path: string): boolean {
  const subtree = /\/\*{1,2}$/.test(pattern);
  const base = subtree ? pattern.replace(/\/\*{1,2}$/, '') : normalizePath(pattern);
  const source = base
    .split('**')
    .map((part) => part.split('*').map((text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
    .join('.*');
  return new RegExp(`^${source}${subtree ? '(/.*)?' : ''}$`, 'i').test(normalizePath(path));
}
