/**
 * @learnmd/plugin-scorm: runs a LearnMD course inside an LMS through SCORM 1.2 or
 * 2004. Without an LMS API the plugin does nothing.
 */
import { BasePlugin, HOOKS, type LearnMDStorage, type PluginContext } from '@learnmd/core';
import { findApi, ScormConnection, type ScormVersion } from './api.js';
import { browser } from './browser.js';
import { ScormRuntime, type ScormOptions } from './runtime.js';
import { LmsStorage } from './storage.js';
import { validScore } from './encoding.js';

export type { ScormOptions } from './runtime.js';
export type { ScormVersion } from './api.js';

// One session per LMS API object: React StrictMode creates LearnMD twice.
interface Session {
  /** Null when the LMS is there but the session could not start. */
  runtime: ScormRuntime | null;
  storage: LmsStorage;
}

const sessions = new WeakMap<object, Session>();

const UNAVAILABLE = {
  en: 'The connection with the LMS could not be started: your progress will not be recorded. Close the course and open it again.',
  es: 'No se pudo iniciar la conexión con el LMS: tu avance no quedará registrado. Cierra el curso y ábrelo de nuevo.',
};

const REVIEW = {
  en: 'You are reviewing the course: this visit is not recorded. To take it again, start a new attempt in the learning platform.',
  es: 'Estás repasando el curso: esta visita no queda registrada. Para repetirlo, inicia un nuevo intento en la plataforma.',
};

function launchCourseId(): string | undefined {
  const match = /^#\/courses\/([^/?#]+)/.exec(window.location?.hash ?? '');
  try {
    return match ? decodeURIComponent(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

/** The packager's launch page says which SCORM version was packaged. */
function packagedVersion(): ScormVersion | undefined {
  const value = new URLSearchParams(window.location?.search ?? '').get('learnmdScorm');
  return value === '1.2' || value === '2004' ? value : undefined;
}

function start(connection: ScormConnection, options: ScormOptions): ScormRuntime | null {
  try {
    if (!connection.initialize()) return null;
    const runtime = new ScormRuntime(connection, options, launchCourseId());
    runtime.resume();
    window.addEventListener('pagehide', () => runtime.leave());
    // The session ended on pagehide: a page brought back from the cache starts over.
    window.addEventListener('pageshow', (event) => {
      if ((event as PageTransitionEvent).persisted) browser.reload();
    });
    return runtime;
  } catch (error) {
    console.warn('[scorm] could not start the LMS session:', error);
    connection.finish();
    return null;
  }
}

export class ScormPlugin extends BasePlugin {
  private readonly options: ScormOptions;

  constructor(options: ScormOptions = {}) {
    super('scorm', '0.0.4-beta.1');
    this.options = options;
  }

  private connect(): Session | null {
    if (typeof window === 'undefined') return null;
    const found = findApi(window, packagedVersion());
    if (!found) return null;
    let session = sessions.get(found.api);
    if (!session) {
      const runtime = start(new ScormConnection(found), this.options);
      // Without a session nothing is kept: the browser may be shared by several learners.
      session = { runtime, storage: runtime?.storage ?? new LmsStorage(() => null, () => false) };
      sessions.set(found.api, session);
    }
    return session;
  }

  /** Inside an LMS the browser storage is replaced: the LMS holds the learner's data. */
  createStorage(base: LearnMDStorage): LearnMDStorage {
    return this.connect()?.storage ?? base;
  }

  onLoad(ctx: PluginContext): void {
    const session = this.connect();
    if (!session) return;
    const { runtime } = session;
    const notify = (id: string, level: 'info' | 'warning', text: { en: string; es: string }) =>
      void ctx.emit?.(HOOKS.NOTIFY, {
        id,
        level,
        message: ctx.i18n.currentLanguage.startsWith('es') ? text.es : text.en,
      });
    if (!runtime) {
      notify('scorm-unavailable', 'warning', UNAVAILABLE);
      return;
    }
    if (runtime.review) notify('scorm-review', 'info', REVIEW);

    ctx.registerHook(HOOKS.LESSON_START, (data) => {
      const { courseId, lessonSlug } = data as { courseId: string; lessonSlug: string };
      runtime.visit(courseId, lessonSlug);
    });

    ctx.registerHook(HOOKS.AFTER_QUIZ_SUBMIT, async (data) => {
      const { courseId, lessonSlug, score, passed } = data as {
        courseId?: string;
        lessonSlug?: string;
        score?: number;
        passed?: boolean;
      };
      const valid = validScore(score);
      if (!courseId || !lessonSlug || valid === undefined) return;
      const previous = await ctx.storage.getLessonProgress(courseId, lessonSlug);
      // The best attempt counts.
      if (previous?.quizScore !== undefined && previous.quizScore >= valid) return;
      await ctx.storage.updateLessonProgress(courseId, lessonSlug, { quizScore: valid, quizPassed: passed });
    });

    ctx.registerHook(HOOKS.LESSON_COMPLETE, (data) => {
      const { courseId, lessonSlug } = data as { courseId: string; lessonSlug: string };
      runtime.visit(courseId, lessonSlug);
    });
  }
}
