export interface GuardRule {
  /** Glob over the route path. `*` is one segment, `**` any depth; a trailing `/*` covers the whole subtree. */
  match: string;
  /** `session`: signed in. `access`: the backend decides through `GET /access`. */
  require: 'session' | 'access';
}

export interface ConnectOptions {
  baseUrl: string;
  guards?: GuardRule[];
  attempts?: boolean;
  events?: boolean;
  progress?: boolean;
  timeoutMs?: number;
  fetch?: typeof fetch;
  notifications?: boolean;
}
