import type { EventType, LearningEvent } from '@learnmd/contract';
import { BasePlugin, HOOKS, type LearnMDStorage, type PluginContext } from '@learnmd/core';
import { Engine, type QuizRef } from './engine.js';
import { createHeader } from './header.js';
import { wrapStorage } from './storage.js';
import type { ConnectOptions } from './types.js';
import { createId } from './util.js';

export type { ConnectOptions, GuardRule } from './types.js';

interface HookPayload extends QuizRef {
  score: number;
  passed: boolean;
}

export class ConnectPlugin extends BasePlugin {
  private engine: Engine | null = null;
  private header: unknown;
  private unsubscribers: Array<() => void> = [];

  constructor(private readonly options: ConnectOptions) {
    super('connect', '0.0.4-beta.1');
  }

  createStorage(base: LearnMDStorage): LearnMDStorage {
    this.engine ??= new Engine(this.options, base);
    return wrapStorage(base, this.engine);
  }

  onLoad(ctx: PluginContext): void {
    const engine = (this.engine ??= new Engine(this.options, ctx.storage));
    engine.attach(ctx);
    this.header ??= createHeader(engine.headerModel());

    ctx.registerComponent({ slot: 'header:actions', name: 'connect:account', component: this.header });
    if (this.options.guards?.length) {
      ctx.registerGuard?.({ name: 'connect', canAccess: (request) => engine.canAccess(request) });
    }

    const on = (hook: string, handle: (payload: HookPayload) => unknown) => {
      const off = ctx.registerHook(hook, (payload) => handle(payload as HookPayload));
      if (off) this.unsubscribers.push(off);
    };
    const event = (type: EventType, payload: HookPayload, data?: Record<string, unknown>, fixed?: Partial<LearningEvent>) => {
      const entry: LearningEvent = {
        id: createId(),
        type,
        courseId: payload.courseId,
        occurredAt: new Date().toISOString(),
        ...(payload.lessonSlug && { lessonSlug: payload.lessonSlug }),
        ...(data && { data }),
        ...fixed,
      };
      return engine.record({ kind: 'event', payload: entry });
    };

    on(HOOKS.COURSE_START, (payload) => {
      engine.pull(payload.courseId);
      return event('course.started', payload);
    });
    on(HOOKS.COURSE_COMPLETE, async (payload) => {
      // Two devices may both report it: same id for a course and day, stored once per user.
      const completedAt = (await engine.storage.getCourseProgress(payload.courseId))?.completedAt ?? Date.now();
      const occurredAt = new Date(completedAt).toISOString();
      const id = `course.completed:${payload.courseId}:${occurredAt.slice(0, 10)}`;
      await event('course.completed', payload, undefined, { id, occurredAt });
    });
    on(HOOKS.LESSON_START, (payload) => {
      engine.pull(payload.courseId);
      return event('lesson.started', payload);
    });
    on(HOOKS.LESSON_COMPLETE, (payload) => event('lesson.completed', payload));
    on(HOOKS.AFTER_QUIZ_SUBMIT, async (payload) => {
      const { courseId, lessonSlug, quizId, score, passed } = payload;
      await event('quiz.submitted', payload, { quizId, score, passed });
      await engine.record({
        kind: 'attempt',
        payload: { id: createId(), courseId, lessonSlug, quizId, score, passed, occurredAt: new Date().toISOString() },
      });
    });
    on(HOOKS.BEFORE_QUIZ_SUBMIT, (payload) => engine.beforeQuiz(payload));
    on(HOOKS.LANGUAGE_CHANGE, () => engine.changed());

    engine.start();
  }

  onUnload(): void {
    this.unsubscribers.splice(0).forEach((off) => off());
    this.engine?.dispose();
    this.engine = null;
    this.header = undefined;
  }

  /** Ends the session. The signed-in user's data is parked until they return. */
  async signOut(): Promise<void> {
    await this.engine?.signOut();
  }

  /** Resolves when no synchronization is in progress (scheduled retries excluded). */
  async whenIdle(): Promise<void> {
    await this.engine?.whenIdle();
  }
}
