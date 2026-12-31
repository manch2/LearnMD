/**
 * Everything that talks to the backend. One engine per plugin instance, shared
 * by every LearnMD app built from the same configuration.
 */
import {
  CONTRACT_VERSION,
  ROUTES,
  mergeProgress,
  type AccessResponse,
  type AttemptsQuery,
  type AttemptsResponse,
  type Capability,
  type Discovery,
  type ProgressDocument,
  type ProgressResponse,
  type RevisionConflictResponse,
  type SessionResponse,
  type SessionUser,
} from '@learnmd/contract';
import {
  HOOKS,
  createDefaultUserProfile,
  type AppNotification,
  type GuardDecision,
  type GuardRequest,
  type LearnMDStorage,
  type PluginContext,
} from '@learnmd/core';
import { getOwner, switchOwner } from './accounts.js';
import { createClient, isOk, isTransient, type HttpRequest } from './client.js';
import type { HeaderModel, HeaderState } from './header.js';
import { translate, type MessageKey } from './messages.js';
import { adoptOutbox, enqueue, readOutbox, type OutboxEntry, type OutboxItem } from './outbox.js';
import type { ConnectOptions, GuardRule } from './types.js';
import { matchPath, stable, withLock } from './util.js';

const DATA_LOCK = 'learnmd-connect:data';
const FLUSH_LOCK = 'learnmd-connect:flush';
const DEFAULT_TIMEOUT_MS = 8_000;
const CACHE_MS = 30_000;
const SYNC_DELAY_MS = 20;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 5 * 60_000;
const EVENT_BATCH = 20;
const OUTAGE = 'connect:outage'; // Set while the user has been told about an outage.
const CONFLICT_ROUNDS = 3;

export interface QuizRef {
  courseId: string;
  lessonSlug: string;
  quizId: string;
}

type SyncResult = 'done' | 'retry' | 'stop';

const isCompatible = (version: string) => {
  const [major, minor] = String(version).split('.');
  const [ownMajor, ownMinor] = CONTRACT_VERSION.split('.');
  return major === ownMajor && (ownMajor !== '0' || minor === ownMinor);
};

const asStored = (body: unknown): ProgressResponse | null => {
  const value = body as Partial<ProgressResponse> | null | undefined;
  const document = value?.progress;
  return document && typeof document.lessons === 'object' && Array.isArray(document.completedLessons) &&
    Array.isArray(document.badges) && typeof value?.revision === 'string'
    ? (value as ProgressResponse)
    : null;
};

export class Engine {
  private readonly http: HttpRequest;
  private readonly contexts = new Set<PluginContext>();
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly timers = new Map<ReturnType<typeof setTimeout>, () => void>();
  private readonly wanted = new Set<string>();
  private readonly scheduled = new Set<string>();
  private readonly running = new Set<string>();
  private readonly pulled = new Set<string>();
  private readonly decisions = new Map<string, { at: number; decision: GuardDecision }>();
  private discovery: Discovery | null = null;
  private incompatible = false;
  private session: SessionResponse | null = null;
  private sessionAt = 0;
  private identifying: Promise<boolean> | null = null;
  private flushing: Promise<void> | null = null;
  private flushAgain = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelay = FIRST_RETRY_MS;
  private offline = false;
  private expiredNotified = false;
  private rejected = false; // A request answered 401; send nothing until the next attempt.
  private deniedUnavailable = false; // A guard said no only because the backend did not answer.
  private announcing = false;
  private departed = false; // Somebody signed out during this page load.
  private started = false;
  private disposed = false;
  private removeListeners: (() => void) | null = null;

  constructor(private readonly options: ConnectOptions, readonly storage: LearnMDStorage) {
    this.http = createClient(options.baseUrl, options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.fetch);
  }

  // Lifecycle

  attach(context: PluginContext): void {
    this.contexts.add(context);
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    if (typeof window !== 'undefined') {
      const online = () => {
        this.retryDelay = FIRST_RETRY_MS;
        void this.connect(true);
      };
      const storage = (event: StorageEvent) => {
        // Another tab signed in or out.
        if (event.key?.endsWith('connect:owner')) {
          if (event.newValue === null) this.departed = true;
          this.decisions.clear();
          this.pulled.clear();
          this.dataChanged();
          void this.track(this.identify(true));
        }
      };
      window.addEventListener('online', online);
      window.addEventListener('storage', storage);
      this.removeListeners = () => {
        window.removeEventListener('online', online);
        window.removeEventListener('storage', storage);
      };
    }
    void this.connect(false);
  }

  dispose(): void {
    this.disposed = true;
    this.removeListeners?.();
    for (const [timer, release] of this.timers) {
      clearTimeout(timer);
      release();
    }
    this.timers.clear();
    this.retryTimer = null;
    this.listeners.clear();
    this.contexts.clear();
  }

  /** Resolves when no request or queued work is in progress (retries excluded). */
  async whenIdle(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  private track<T>(work: Promise<T>): Promise<T> {
    const settled: Promise<unknown> = work
      .catch((error) => console.error('[connect]', error))
      .finally(() => this.pending.delete(settled));
    this.pending.add(settled);
    return work;
  }

  connect(refresh: boolean): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.rejected = false;
    return this.track(
      (async () => {
        if (await this.identify(refresh)) await this.syncAndFlush();
        else if (!this.incompatible) this.scheduleRetry();
      })()
    );
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.disposed) return;
    this.retryTimer = setTimeout(() => {
      this.timers.delete(this.retryTimer!);
      this.retryTimer = null;
      void this.connect(true);
    }, this.retryDelay);
    this.timers.set(this.retryTimer, () => undefined);
    this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_MS);
  }

  private async syncAndFlush(): Promise<void> {
    if (this.uses('progress')) {
      const local = await this.withData(() => this.storage.getAllCourseProgress());
      for (const courseId of new Set([...Object.keys(local), ...this.wanted])) this.requestSync(courseId);
    }
    await this.flush();
  }

  // Capabilities and session

  private uses(capability: Capability): boolean {
    if (this.disposed || this.incompatible || !this.discovery) return false;
    const option = (this.options as unknown as Record<string, unknown>)[capability];
    return option !== false && this.discovery.capabilities.includes(capability);
  }

  /** Discovery and session. False when the backend cannot be reached or cannot be used. */
  identify(refresh: boolean): Promise<boolean> {
    this.identifying ??= this.track(this.runIdentify(refresh)).finally(() => (this.identifying = null));
    return this.identifying;
  }

  private async runIdentify(refresh: boolean): Promise<boolean> {
    if (this.disposed || this.incompatible) return false;
    const discovering = !this.discovery;
    if (!this.discovery) {
      const { status, body } = await this.http(ROUTES.discovery);
      const found = body as Discovery | null;
      if (!isOk(status) || !found?.contract || !Array.isArray(found.capabilities)) {
        if (isTransient(status)) this.markOffline();
        return false;
      }
      if (!isCompatible(found.contract)) {
        this.incompatible = true;
        this.notify('error', 'incompatible');
        this.changed();
        return false;
      }
      this.discovery = found;
    }
    if (!this.discovery.capabilities.includes('session')) {
      return refresh || discovering ? this.reached() : true; // Only when the backend did answer.
    }
    if (!refresh && this.session && Date.now() - this.sessionAt < CACHE_MS) return true;

    const { status, body } = await this.http(ROUTES.session);
    const session = body as SessionResponse | null;
    if (isOk(status) && typeof session?.authenticated === 'boolean') {
      if (session.authenticated && !session.user?.id) return false;
      await this.applySession(session);
      return this.reached();
    }
    if (isTransient(status)) this.markOffline();
    return false;
  }

  private reached(): boolean {
    if (this.deniedUnavailable) {
      this.deniedUnavailable = false;
      this.accessChanged();
    }
    return true;
  }

  /** Stored data was replaced from outside the page, so screens must read it again. */
  private dataChanged(courseId?: string): void {
    void this.emit(HOOKS.DATA_CHANGED, courseId ? { courseId } : {});
  }

  /** Tells the theme to ask the guards again. Never awaited: the handlers call back into us. */
  private accessChanged(): void {
    void this.emit(HOOKS.ACCESS_CHANGED, undefined);
  }

  private async applySession(next: SessionResponse): Promise<void> {
    const before = this.session?.authenticated ? this.session.user.id : null;
    const after = next.authenticated ? next.user.id : null;
    const first = this.session === null; // Guards asked until now waited for this answer.
    if (next.authenticated) this.departed = false;
    let replaced = false;
    if (next.authenticated) {
      replaced = await this.withData(async () => {
        const previous = await switchOwner(this.storage, next.user.id);
        await adoptOutbox(this.storage, next.user.id);
        const filled = await this.fillProfile(next.user);
        return filled || previous !== next.user.id;
      });
      this.expiredNotified = false;
    } else if ((await getOwner(this.storage)) !== null && !this.expiredNotified) {
      this.expiredNotified = true;
      this.notify('warning', 'expired');
    }
    this.session = next;
    this.sessionAt = Date.now();
    if (before !== after) this.decisions.clear();
    if (before !== after) this.pulled.clear();
    this.changed();
    if (replaced) this.dataChanged(); // Before ACCESS_CHANGED.
    if (before === after) return;
    this.rejected = false;
    if (!first) this.accessChanged();
    if (after !== null) void this.track(this.syncAndFlush());
  }

  /** True when it wrote something. */
  private async fillProfile(user: SessionUser): Promise<boolean> {
    if (!user.name && !user.email) return false;
    const profile = (await this.storage.getUserProfile()) ?? createDefaultUserProfile();
    const name = profile.name || user.name;
    const email = profile.email || user.email;
    if (name === profile.name && email === profile.email) return false;
    await this.storage.saveUserProfile({ ...profile, name, email });
    return true;
  }

  private sessionLost(): void {
    this.rejected = true;
    this.decisions.clear();
    void this.track(
      this.identify(true).then(() => {
        // Still signed in according to the backend: try again later, not in a loop.
        if (this.session?.authenticated) this.scheduleRetry();
      })
    );
  }

  /** Whose data may be sent now; `undefined` when nothing may be sent. */
  private async sender(): Promise<string | null | undefined> {
    if (this.disposed || this.incompatible || this.rejected || !this.discovery) return undefined;
    const owner = await getOwner(this.storage);
    if (!this.discovery.capabilities.includes('session')) return owner;
    return this.session?.authenticated && this.session.user.id === owner ? owner : undefined;
  }

  async signOut(): Promise<void> {
    await this.pushNow();
    const { status } = await this.http(ROUTES.logout, { method: 'POST' });
    if (!isOk(status) && status !== 401) {
      this.notify('error', 'logoutFailed');
      return;
    }
    await this.withData(async () => {
      this.departed = true;
      await switchOwner(this.storage, null);
      // Anything still without owner predates this sign out and is not for the next user.
      for (const entry of await readOutbox(this.storage)) {
        if (entry.owner === null) await this.storage.remove(entry.key);
      }
    });
    this.session = null;
    this.decisions.clear();
    this.pulled.clear();
    this.wanted.clear();
    this.dataChanged(); // Before ACCESS_CHANGED.
    await this.identify(true);
    this.changed();
    this.accessChanged();
  }

  /** Best effort before signing out; what cannot be sent stays parked for the next sign-in. */
  private async pushNow(): Promise<void> {
    if (this.uses('progress')) {
      const local = await this.withData(() => this.storage.getAllCourseProgress());
      for (const courseId of Object.keys(local)) {
        const user = await this.sender();
        if (user === undefined || (await this.syncCourse(courseId, user)) !== 'done') break;
      }
    }
    await this.flush();
  }

  // Progress

  withData<T>(task: () => Promise<T>): Promise<T> {
    return withLock(DATA_LOCK, task);
  }

  /** Pull a course once per visit, the first time somebody reads it. */
  pull(courseId: string): void {
    if (this.pulled.has(courseId)) return;
    this.pulled.add(courseId);
    this.requestSync(courseId);
  }

  requestSync(courseId: string): void {
    if (this.disposed || this.incompatible || this.options.progress === false) return;
    this.wanted.add(courseId);
    if (this.offline) void this.track(this.announceOutage());
    if (this.scheduled.has(courseId)) return;
    this.scheduled.add(courseId);
    // A lesson completion is several writes in a row; send them together.
    void this.track(
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.timers.delete(timer);
          this.scheduled.delete(courseId);
          void this.drain(courseId).finally(resolve);
        }, SYNC_DELAY_MS);
        this.timers.set(timer, resolve);
      })
    );
  }

  private async drain(courseId: string): Promise<void> {
    if (this.running.has(courseId)) return; // The running loop picks up `wanted`.
    this.running.add(courseId);
    try {
      while (this.wanted.has(courseId) && this.uses('progress')) {
        const user = await this.sender();
        if (user === undefined) break;
        this.wanted.delete(courseId);
        const result = await this.syncCourse(courseId, user);
        if (result === 'done') continue;
        this.wanted.add(courseId);
        if (result === 'retry') this.scheduleRetry();
        break;
      }
    } catch (error) {
      console.error('[connect] progress sync failed:', error);
    } finally {
      this.running.delete(courseId);
    }
    await this.settled();
  }

  private async syncCourse(courseId: string, user: string | null): Promise<SyncResult> {
    const route = ROUTES.progress(courseId);
    let current: ProgressResponse | null = null;

    for (let round = 0; round < CONFLICT_ROUNDS; round++) {
      // Always read before writing, so a write never drops what another device saved.
      if (!current) {
        const { status, body } = await this.http(route);
        if (status !== 404 && !isOk(status)) return this.failed(status);
        current = status === 404 ? null : asStored(body);
        if (status !== 404 && !current) return 'done';
      }

      const remote: ProgressDocument | null = current ? mergeProgress(current.progress, current.progress) : null;
      const merged = await this.withData(() => this.mergeLocal(courseId, user, remote));
      if (!merged) return 'done';
      if (merged.changed) {
        this.dataChanged(courseId);
        await this.emit(HOOKS.PROGRESS_UPDATE, merged.document);
      }
      if (remote && stable(merged.document) === stable(remote)) {
        this.succeeded();
        return 'done';
      }

      const { status, body } = await this.http(route, {
        method: 'PUT',
        body: { progress: merged.document, ...(current && { baseRevision: current.revision }) },
      });
      if (isOk(status)) {
        this.succeeded();
        return 'done';
      }
      if (status !== 409) return this.failed(status);
      current = asStored((body as RevisionConflictResponse | null)?.current);
    }
    return 'retry';
  }

  private async mergeLocal(courseId: string, user: string | null, remote: ProgressDocument | null) {
    if ((await getOwner(this.storage)) !== user) return null; // Somebody else signed in meanwhile.
    const local = await this.storage.getCourseProgress(courseId);
    const own = local ? mergeProgress(local, local) : null;
    const source = own && remote ? mergeProgress(own, remote) : (own ?? remote);
    if (!source) return null;
    const document: ProgressDocument = { ...source, courseId };
    const changed = !own || stable(own) !== stable(document);
    if (changed) {
      await this.storage.saveCourseProgress({ ...local, ...document });
      const profile = await this.storage.getUserProfile();
      if (profile) {
        await this.storage.saveUserProfile({
          ...profile,
          coursesProgress: { ...profile.coursesProgress, [courseId]: document },
        });
      }
    }
    return { document, changed };
  }

  private failed(status: number): SyncResult {
    if (status === 401) {
      this.sessionLost();
      return 'stop';
    }
    if (isTransient(status)) {
      this.markOffline();
      return 'retry';
    }
    return 'done';
  }

  private succeeded(): void {
    this.retryDelay = FIRST_RETRY_MS;
  }

  private markOffline(): void {
    this.offline = true;
    void this.track(this.announceOutage());
  }

  /** Whether the current user has work the backend has not received. */
  private async hasUnsent(): Promise<boolean> {
    if (this.wanted.size) return true;
    const owner = await getOwner(this.storage);
    return (await readOutbox(this.storage)).some((entry) => entry.owner === owner);
  }

  /** Once per outage, and only to somebody with something to send. */
  private async announceOutage(): Promise<void> {
    if (this.announcing || !this.offline || this.disposed) return;
    this.announcing = true;
    try {
      const sessionless = this.discovery && !this.discovery.capabilities.includes('session');
      if ((await getOwner(this.storage)) === null && !sessionless) return; // Anonymous visitor.
      if (!(await this.hasUnsent()) || (await this.storage.get(OUTAGE))) return;
      await this.storage.set(OUTAGE, true);
      this.notify('info', 'offline');
    } finally {
      this.announcing = false;
    }
  }

  /** "Back online" once everything has arrived, also after a reload during the outage. */
  private async settled(): Promise<void> {
    if (this.disposed || (!this.offline && !(await this.storage.get(OUTAGE)))) return;
    if ((await this.sender()) === undefined || (await this.hasUnsent())) return;
    if (!this.offline && !(await this.storage.get(OUTAGE))) return; // Announced meanwhile.
    this.offline = false;
    await this.storage.remove(OUTAGE);
    this.notify('success', 'resynced');
  }

  // Events and attempts

  async record(item: OutboxItem): Promise<void> {
    const capability = item.kind === 'event' ? 'events' : 'attempts';
    if (this.disposed || this.incompatible || this.options[capability] === false) return;
    if (this.discovery && !this.uses(capability)) return;
    const queued = await this.withData(async () => {
      const owner = await getOwner(this.storage);
      // Pages that were already open report being viewed again after a sign out.
      const passive = item.kind === 'event' && (item.payload.type === 'course.started' || item.payload.type === 'lesson.started');
      if (owner === null && this.departed && passive) return false;
      await enqueue(this.storage, owner, item);
      return true;
    });
    if (!queued) return;
    if (this.offline) void this.track(this.announceOutage());
    void this.track(this.flush());
  }

  flush(): Promise<void> {
    if (this.flushing) {
      this.flushAgain = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      do {
        this.flushAgain = false;
        await withLock(FLUSH_LOCK, () => this.send());
      } while (this.flushAgain);
    })().finally(() => {
      this.flushing = null;
      if (this.flushAgain) void this.track(this.flush()); // Asked for while finishing.
    });
    return this.flushing;
  }

  private async send(): Promise<void> {
    let single = false;
    for (;;) {
      const user = await this.sender();
      if (user === undefined) return;
      const mine = (await readOutbox(this.storage)).filter((entry) => entry.owner === user);
      const head = mine[0];
      if (!head) return this.settled();
      if (!this.uses(head.kind === 'event' ? 'events' : 'attempts')) {
        await this.storage.remove(head.key);
        continue;
      }

      let batch: OutboxEntry[] = [head];
      if (head.kind === 'event' && !single) {
        const end = mine.findIndex((entry) => entry.kind !== 'event');
        batch = mine.slice(0, Math.min(end === -1 ? mine.length : end, EVENT_BATCH));
      }

      const { status, body } =
        head.kind === 'event'
          ? await this.http(ROUTES.events, { method: 'POST', body: { events: batch.map((entry) => entry.payload) } })
          : await this.http(ROUTES.attempts, { method: 'POST', body: head.payload });

      if (isOk(status)) {
        const quota = body as AttemptsResponse | null;
        if (head.kind === 'attempt' && quota && quota.remaining !== undefined) {
          await this.saveQuota(user, head.payload, quota.remaining);
        }
        this.succeeded();
      } else if (status === 401 || isTransient(status)) {
        this.failed(status);
        if (status !== 401) this.scheduleRetry();
        return;
      } else if (batch.length > 1) {
        single = true; // Find the entry the backend rejects instead of dropping them all.
        continue;
      } else if (head.kind === 'attempt' && status === 409) {
        await this.saveQuota(user, head.payload, 0);
      }
      for (const entry of batch) await this.storage.remove(entry.key);
    }
  }

  /** Last known number of attempts left; `null` means unlimited. */
  private quotaKey(user: string | null, quiz: AttemptsQuery): string {
    return `connect:attempts:${[user ?? '', quiz.courseId, quiz.quizId].map(encodeURIComponent).join(':')}`;
  }

  private async saveQuota(user: string | null, quiz: AttemptsQuery, remaining: number | null): Promise<void> {
    await this.storage.set(this.quotaKey(user, quiz), { remaining });
    if (remaining === 0) this.notify('warning', 'exhausted');
  }

  private async refreshQuota(user: string | null, { courseId, quizId }: AttemptsQuery): Promise<void> {
    const query = new URLSearchParams({ courseId, quizId });
    const { status, body } = await this.http(`${ROUTES.attempts}?${query}`);
    const remaining = (body as AttemptsResponse | null)?.remaining;
    if (isOk(status) && remaining !== undefined) {
      await this.storage.set(this.quotaKey(user, { courseId, quizId }), { remaining });
    } else if (status === 401) this.sessionLost();
  }

  async beforeQuiz(quiz: QuizRef): Promise<{ allow: false; message: string } | undefined> {
    if (this.disposed || this.incompatible || this.options.attempts === false) return undefined;
    if (this.discovery && !this.uses('attempts')) return undefined;
    const sender = await this.sender();
    if (sender !== undefined) {
      await this.flush(); // So the backend has counted everything it can.
      await this.refreshQuota(sender, quiz);
    }
    const user = await getOwner(this.storage);
    const quota = await this.storage.get<{ remaining: number | null }>(this.quotaKey(user, quiz));
    if (!quota || quota.remaining === null) return undefined;
    const queued = (await readOutbox(this.storage)).filter(
      (entry) =>
        entry.kind === 'attempt' && entry.owner === user &&
        entry.payload.courseId === quiz.courseId && entry.payload.quizId === quiz.quizId
    ).length;
    if (quota.remaining - queued > 0) return undefined;
    this.notify('warning', 'exhausted');
    return { allow: false, message: this.text('exhausted') };
  }

  // Guards

  async canAccess(request: GuardRequest): Promise<GuardDecision> {
    const rules: GuardRule[] = (this.options.guards ?? []).filter((rule) => matchPath(rule.match, request.path));
    if (!rules.length) return { allow: true };
    const unavailable: GuardDecision = { allow: false, reason: 'unavailable' };
    if (!(await this.identifyInTime()) || !this.discovery) {
      if (!this.incompatible && !this.disposed) {
        this.deniedUnavailable = true;
        this.scheduleRetry();
      }
      return unavailable;
    }

    if (rules.some((rule) => rule.require === 'session')) {
      if (!this.discovery.capabilities.includes('session') || !this.session) return unavailable;
      if (!this.session.authenticated) return this.signInRequired();
    }
    if (!rules.some((rule) => rule.require === 'access')) return { allow: true };
    if (!this.discovery.capabilities.includes('access')) return unavailable;

    const { kind, path, courseId, lessonSlug } = request;
    const query = new URLSearchParams({ kind, path });
    if (courseId) query.set('courseId', courseId);
    if (lessonSlug) query.set('lessonSlug', lessonSlug);
    const key = `${await getOwner(this.storage)}?${query}`;
    const cached = this.decisions.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) return this.withLogin(cached.decision);

    const { status, body } = await this.http(`${ROUTES.access}?${query}`);
    let decision: GuardDecision;
    if (status === 401) return this.signInRequired();
    else if (status === 403) decision = { allow: false, reason: 'forbidden' };
    else if (isOk(status) && typeof (body as AccessResponse | null)?.allow === 'boolean') {
      decision = body as AccessResponse;
    } else {
      this.deniedUnavailable = true;
      if (isTransient(status)) this.markOffline();
      this.scheduleRetry();
      return unavailable;
    }
    this.decisions.set(key, { at: Date.now(), decision });
    return this.withLogin(decision);
  }

  /** Discovery and session together must not outlast one request timeout. */
  private identifyInTime(): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (value: boolean) => {
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => resolve(false), this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      this.identify(false).then(done, () => done(false));
    });
  }

  private signInRequired(): GuardDecision {
    return this.withLogin({ allow: false, reason: 'unauthenticated' });
  }

  private withLogin(decision: GuardDecision): GuardDecision {
    if (decision.allow || decision.reason !== 'unauthenticated') return decision;
    if (!this.session || this.session.authenticated) return decision;
    return { ...decision, loginUrl: this.loginHref(this.session.loginUrl) };
  }

  private loginHref(loginUrl: string): string {
    const here = typeof window === 'undefined' ? undefined : window.location.href;
    try {
      const url = new URL(loginUrl, new URL(this.options.baseUrl, here));
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return '#';
      if (here) url.searchParams.set('returnTo', here);
      return url.toString();
    } catch {
      return '#';
    }
  }

  // UI

  private text(key: MessageKey): string {
    const context = [...this.contexts].pop();
    return translate(context?.i18n?.currentLanguage, key);
  }

  private notify(level: AppNotification['level'], key: MessageKey): void {
    if (this.options.notifications === false) return;
    void this.emit(HOOKS.NOTIFY, { id: `connect:${key}`, level, message: this.text(key) });
  }

  private async emit(hook: string, payload: unknown): Promise<void> {
    for (const context of this.contexts) await context.emit?.(hook, payload);
  }

  changed(): void {
    for (const listener of this.listeners) listener();
  }

  headerModel(): HeaderModel {
    return {
      getState: (): HeaderState => {
        const session = this.session;
        if (!session || !this.uses('session')) return { status: 'hidden' };
        if (session.authenticated) return { status: 'signed-in', name: session.user.name || session.user.email };
        return session.loginUrl ? { status: 'signed-out', loginUrl: session.loginUrl } : { status: 'hidden' };
      },
      subscribe: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      text: (key) => this.text(key),
      loginHref: (url) => this.loginHref(url),
      signOut: () => void this.track(this.signOut()),
    };
  }
}
