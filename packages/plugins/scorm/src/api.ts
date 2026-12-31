/** Access to the SCORM run-time API offered by an LMS window. */

export type ScormVersion = '1.2' | '2004';

type ApiObject = Record<string, unknown>;

export interface FoundApi {
  api: ApiObject;
  version: ScormVersion;
}

const MAX_DEPTH = 10;

/** Reading a property of a cross-origin window throws. */
function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function windowChain(start: unknown): unknown[] {
  const chain: unknown[] = [];
  let current = start as { parent?: unknown } | null | undefined;
  for (let depth = 0; current && depth <= MAX_DEPTH; depth++) {
    chain.push(current);
    const parent: unknown = attempt(() => current!.parent);
    if (!parent || parent === current) break;
    current = parent as { parent?: unknown };
  }
  return chain;
}

/**
 * Look in the window and its parents, then in their openers and the openers' parents.
 * The nearest window wins; `prefer` decides only when one window offers both APIs.
 */
export function findApi(start: unknown, prefer: ScormVersion = '2004'): FoundApi | null {
  const chain = windowChain(start);
  const windows = [...chain];
  for (const item of chain) {
    const opener = attempt(() => (item as { opener?: unknown }).opener);
    if (opener && !windows.includes(opener)) windows.push(...windowChain(opener));
  }
  const targets: Array<[string, ScormVersion, string]> = [
    ['API_1484_11', '2004', 'Initialize'],
    ['API', '1.2', 'LMSInitialize'],
  ];
  if (prefer === '1.2') targets.reverse();
  for (const item of windows) {
    for (const [name, version, probe] of targets) {
      const api = attempt(() => {
        const candidate = (item as Record<string, unknown>)[name] as ApiObject | undefined;
        return candidate && typeof candidate[probe] === 'function' ? candidate : undefined;
      });
      if (api) return { api, version };
    }
  }
  return null;
}

const isTrue = (value: unknown) => value === true || value === 'true';

/** One LMS communication session with error checking. */
export class ScormConnection {
  private open = false;
  /** Review and browse: nothing is written to the LMS. */
  readOnly = false;

  constructor(private readonly found: FoundApi) {}

  get version(): ScormVersion {
    return this.found.version;
  }

  get isOpen(): boolean {
    return this.open;
  }

  private call(name: string, ...args: string[]): unknown {
    const method = this.found.version === '1.2' ? `LMS${name}` : name === 'Finish' ? 'Terminate' : name;
    try {
      return (this.found.api[method] as (...a: string[]) => unknown).apply(this.found.api, args);
    } catch (error) {
      console.warn(`[scorm] ${method} threw:`, error);
      return undefined;
    }
  }

  private lastError(): string {
    return String(this.call('GetLastError') ?? '');
  }

  private warn(action: string): void {
    const code = this.lastError();
    const text = this.call('GetErrorString', code);
    console.warn(`[scorm] ${action} failed (${code}${text && text !== 'false' ? `: ${text}` : ''})`);
  }

  initialize(): boolean {
    if (this.open) return true;
    if (isTrue(this.call('Initialize', ''))) {
      this.open = true;
      return true;
    }
    // "Already initialized" (101 in 1.2, 103 in 2004): usable if a read succeeds.
    const code = this.lastError();
    if (code === '101' || code === '103') {
      this.call('GetValue', this.version === '1.2' ? 'cmi.core.lesson_status' : 'cmi.completion_status');
      if (['0', '401', '403'].includes(this.lastError())) {
        this.open = true;
        return true;
      }
    }
    this.warn('Initialize');
    return false;
  }

  get(element: string): string {
    if (!this.open) return '';
    const value = this.call('GetValue', element);
    return value === undefined || value === null || value === false ? '' : String(value);
  }

  set(element: string, value: string): boolean {
    if (!this.open || this.readOnly) return false;
    if (isTrue(this.call('SetValue', element, value))) return true;
    this.warn(`SetValue ${element}`);
    return false;
  }

  commit(): void {
    if (this.open && !this.readOnly && !isTrue(this.call('Commit', ''))) this.warn('Commit');
  }

  finish(): void {
    if (!this.open) return;
    if (!isTrue(this.call('Finish', ''))) this.warn('Finish');
    this.open = false;
  }
}
