// Types
export type * from './types/index.js';

// Parser
export * from './parser/index.js';

// i18n
export * from './i18n/index.js';

// Router
export * from './router/index.js';

// Storage
export * from './storage/index.js';

// Gamification
export * from './gamification/index.js';

// Plugins
export * from './plugins/index.js';

// Course plan
export * from './plan/index.js';

// MDX
export * from './mdx/index.js';

// LearnMD Context
export * from './components/LearnMDProvider.js';

import type { Config as LearnMDConfig, GuardRequest, LearnMDStorage } from './types/index.js';
export type { LearnMDConfig };
export type {
  PluginSlotName,
  PluginSlotComponentRegistration,
  ThemeConfig,
  GamificationConfig,
} from './types/index.js';

// Import class implementations for createLearnMD
import { initializeI18n } from './i18n/index.js';
import { StorageManager } from './storage/index.js';
import { GamificationPlugin } from './gamification/index.js';
import { RouterManager } from './router/index.js';
import { PluginRegistry, createDefaultPluginContext, HOOKS } from './plugins/index.js';

/**
 * LearnMD Core - Main entry point
 *
 * @example
 * ```typescript
 * import {
 *   parseLesson,
 *   createI18n,
 *   createStorageManager,
 *   createGamificationManager,
 *   createRouterManager
 * } from '@learnmd/core';
 * ```
 */

/**
 * Core version
 */
export const VERSION = '0.0.4-beta.1';

const PLUGIN_LOAD_TIMEOUT_MS = 10_000;
const MAX_EARLY_NOTIFICATIONS = 20;

export interface CompleteLessonOptions {
  /** Slugs that count towards the course today. Preferred over totalLessons. */
  lessons?: string[];
  totalLessons?: number;
  score?: number;
  passed?: boolean;
}

export function defineConfig(config: LearnMDConfig): LearnMDConfig {
  return config;
}

export function createLearnMD(config: LearnMDConfig = {}) {
  const {
    defaultLanguage = 'en',
    basePath = '',
    storagePrefix = 'learnmd',
    enableAnalytics = false,
    navigation = [],
    customPages = [],
    plugins = [],
  } = config;

  // Initialize i18n
  const i18n = initializeI18n(defaultLanguage, config.availableLanguages);

  // Initialize gamification
  const gamificationPlugin =
    config.gamification === false ? null : new GamificationPlugin(config.gamification);
  const gamification = gamificationPlugin?.manager || null;

  // Initialize router
  const router = new RouterManager();

  // Initialize plugins
  const pluginsRegistry = new PluginRegistry();

  const activePlugins = plugins.map((p) => (typeof p === 'function' ? p() : p));

  if (gamificationPlugin) {
    activePlugins.unshift(gamificationPlugin);
  }

  // Initialize storage: configured or default, then wrapped by plugins in order
  const baseStorage: LearnMDStorage =
    typeof config.storage === 'function'
      ? config.storage(storagePrefix)
      : config.storage ?? new StorageManager(storagePrefix);
  const storage = activePlugins.reduce<LearnMDStorage>(
    (current, plugin) => plugin.createStorage?.(current) ?? current,
    baseStorage
  );

  // Notifications sent before the theme is listening wait here instead of being lost
  const earlyNotifications: unknown[] = [];
  const emit = async (hook: string, ...args: unknown[]): Promise<unknown[]> => {
    if (hook === HOOKS.NOTIFY && !pluginsRegistry.hasHook(HOOKS.NOTIFY)) {
      if (earlyNotifications.length < MAX_EARLY_NOTIFICATIONS) earlyNotifications.push(args[0]);
      return [];
    }
    return pluginsRegistry.executeHook(hook, ...args);
  };
  const on = (hook: string, fn: (...args: unknown[]) => unknown) => {
    const off = pluginsRegistry.registerHook(hook, fn);
    if (hook === HOOKS.NOTIFY) {
      earlyNotifications.splice(0).forEach((item) => {
        Promise.resolve(item).then(fn).catch(console.error);
      });
    }
    return off;
  };

  const ctx = createDefaultPluginContext({} as any, storage, i18n, config as Record<string, unknown>);
  // Bind context hooks to the actual registry so plugins can fire local hooks natively
  ctx.registerHook = (hook, fn) => pluginsRegistry.registerHook(hook, fn);
  ctx.registerComponent = (name, comp) => pluginsRegistry.registerComponent(name, comp);
  ctx.registerGuard = (guard) => pluginsRegistry.registerGuard(guard);
  ctx.emit = emit;
  (ctx as any).executeHook = emit;

  // Same lifetime as the app instance, like the i18n manager itself
  i18n.onLanguageChange((language) => void emit(HOOKS.LANGUAGE_CHANGE, { language }));

  // Every onLoad starts now, so synchronous registrations are visible on first render.
  // `ready` resolves once the asynchronous ones finish; a plugin that fails or hangs does not
  // stop the rest, so guards must be registered before the first `await` of onLoad.
  const loading = activePlugins.map((plugin) => {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.warn(`Plugin "${plugin.name}" is taking too long to load; continuing without it`);
        resolve();
      }, PLUGIN_LOAD_TIMEOUT_MS);
    });
    const load = pluginsRegistry
      .register(plugin, ctx)
      .catch(console.error)
      .finally(() => clearTimeout(timer));
    return Promise.race([load, timeout]);
  });
  const loaded = Promise.all(loading);
  const ready: Promise<void> = loaded.then(async () => {
    await emit(HOOKS.APP_INIT);
  });

  // Waits for plugins to load: a guard that is not registered yet must not count as an open door
  const checkAccess = async (request: GuardRequest) => {
    await loaded;
    return pluginsRegistry.evaluateGuards(request);
  };

  /**
   * Marks a course as finished when every current lesson is done but nobody said so:
   * two devices that each completed a part, or a pending lesson that left the course.
   * Themes call it after reading progress. Returns true when it changed something.
   */
  const reconcileCompletion = async (courseId: string, lessons: string[]): Promise<boolean> => {
    if (lessons.length === 0) return false;
    const progress = await storage.getCourseProgress(courseId);
    if (!progress || progress.completedAt) return false;
    if (!lessons.every((slug) => progress.completedLessons.includes(slug))) return false;

    // Same value on every device, so merging copies of the progress stays stable
    const finished = lessons.map((slug) => progress.lessons[slug]?.completedAt ?? 0);
    progress.completedAt = Math.max(...finished) || Date.now();
    progress.totalLessons = lessons.length;
    progress.progressPercentage = 100;
    await storage.saveCourseProgress(progress);
    await emit(HOOKS.PROGRESS_UPDATE, progress);
    await emit(HOOKS.COURSE_COMPLETE, { courseId });
    return true;
  };

  // Unified orchestration method
  const completeLesson = async (courseId: string, lessonSlug: string, options?: CompleteLessonOptions) => {
     await storage.completeLesson(courseId, lessonSlug, options?.score, options?.passed);
     
     // 1. Notify listeners so GamificationPlugin can award points and badges
     await pluginsRegistry.executeHook(HOOKS.LESSON_COMPLETE, { courseId, lessonSlug, score: options?.score, passed: options?.passed });

     // 2. Refresh progress (which now has points)
     let courseCompleted = false;
     const progress = await storage.getCourseProgress(courseId);
     if (progress) {
       // Counting only the lessons the course has today: one that was removed or went back
       // to draft must not make up for another that is still missing.
       const total = options?.lessons?.length ?? options?.totalLessons;
       const completed = options?.lessons
         ? options.lessons.filter((slug) => progress.completedLessons.includes(slug)).length
         : progress.completedLessons.length;
       if (total) {
          progress.progressPercentage = Math.min(100, Math.round((Math.max(1, completed) / total) * 100));
          progress.totalLessons = total;
       }
       if (total && completed >= total && !progress.completedAt) {
          progress.completedAt = Date.now();
          courseCompleted = true;
       }
       await storage.saveCourseProgress(progress);
       
       // 3. Notify that the unified progress block has updated
       await pluginsRegistry.executeHook(HOOKS.PROGRESS_UPDATE, progress);

       if (courseCompleted) {
         await pluginsRegistry.executeHook(HOOKS.COURSE_COMPLETE, { courseId });
       }
     }
  };

  return {
    i18n,
    storage,
    gamification,
    router,
    plugins: pluginsRegistry,
    completeLesson,
    reconcileCompletion,
    ready,
    emit,
    on,
    checkAccess,
    config: {
      defaultLanguage,
      basePath,
      storagePrefix,
      enableAnalytics,
      gamification: config.gamification ?? {},
      navigation,
      customPages,
      plugins,
      theme: config.theme,
      title: config.title,
      description: config.description,
      availableLanguages: config.availableLanguages,
    },
  };
}

/**
 * Default export
 */
export default {
  createLearnMD,
  VERSION,
};

