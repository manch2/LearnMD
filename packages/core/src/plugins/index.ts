import type {
  Plugin,
  PluginContext,
  PluginConfig,
  PluginSlotComponentRegistration,
  PluginSlotName,
  Course,
  LearnMDStorage,
  I18nAdapter,
  GuardDecision,
  GuardRequest,
  RouteGuard,
} from '../types';

/**
 * Plugin registry
 */
export class PluginRegistry {
  private readonly plugins: Map<string, Plugin> = new Map();
  private readonly components: Map<string, unknown> = new Map();
  private readonly slotComponents: Map<PluginSlotName, PluginSlotComponentRegistration[]> = new Map();
  private readonly hooks: Map<string, Array<(...args: unknown[]) => unknown>> = new Map();
  private readonly guards: RouteGuard[] = [];
  private readonly loading: Set<string> = new Set();

  /**
   * Register a plugin
   */
  async register(plugin: Plugin, context: PluginContext): Promise<void> {
    if (this.plugins.has(plugin.name) || this.loading.has(plugin.name)) {
      console.warn(`Plugin "${plugin.name}" is already registered`);
      return;
    }

    this.loading.add(plugin.name);
    try {
      await plugin.onLoad(context);
      this.plugins.set(plugin.name, plugin);
      console.log(`Plugin "${plugin.name}" loaded successfully`);
    } catch (error) {
      console.error(`Failed to load plugin "${plugin.name}":`, error);
      throw error;
    } finally {
      this.loading.delete(plugin.name);
    }
  }

  /**
   * Unregister a plugin
   */
  async unregister(pluginName: string, context: PluginContext): Promise<void> {
    const plugin = this.plugins.get(pluginName);
    if (!plugin) {
      console.warn(`Plugin "${pluginName}" is not registered`);
      return;
    }

    try {
      if (plugin.onUnload) {
        await plugin.onUnload(context);
      }
      this.plugins.delete(pluginName);
      console.log(`Plugin "${pluginName}" unloaded successfully`);
    } catch (error) {
      console.error(`Failed to unload plugin "${pluginName}":`, error);
      throw error;
    }
  }

  /**
   * Get a registered plugin
   */
  getPlugin(name: string): Plugin | undefined {
    return this.plugins.get(name);
  }

  /**
   * Get all registered plugins
   */
  getAllPlugins(): Plugin[] {
    return Array.from(this.plugins.values());
  }

  /**
   * Register a component from a plugin
   */
  registerComponent(
    nameOrRegistration: string | PluginSlotComponentRegistration,
    component?: unknown
  ): void {
    if (typeof nameOrRegistration === 'string') {
      this.components.set(nameOrRegistration, component);
      return;
    }

    const registration = nameOrRegistration;
    const existing = this.slotComponents.get(registration.slot) || [];
    existing.push(registration);
    existing.sort((left, right) => (left.order || 0) - (right.order || 0));
    this.slotComponents.set(registration.slot, existing);
  }

  /**
   * Get a registered component
   */
  getComponent(name: string): unknown {
    return this.components.get(name);
  }

  /**
   * Get all registered components
   */
  getAllComponents(): Map<string, unknown> {
    return this.components;
  }

  getSlotComponents(slot: PluginSlotName): PluginSlotComponentRegistration[] {
    return this.slotComponents.get(slot) || [];
  }

  /**
   * Register a hook
   */
  registerHook(hook: string, fn: (...args: unknown[]) => unknown): () => void {
    if (!this.hooks.has(hook)) {
      this.hooks.set(hook, []);
    }
    this.hooks.get(hook)!.push(fn);

    return () => {
      const remaining = (this.hooks.get(hook) || []).filter((registered) => registered !== fn);
      this.hooks.set(hook, remaining);
    };
  }

  /**
   * Register a route guard
   */
  registerGuard(guard: RouteGuard): void {
    this.guards.push(guard);
    this.guards.sort((left, right) => (left.order || 0) - (right.order || 0));
  }

  hasGuards(): boolean {
    return this.guards.length > 0;
  }

  /**
   * Ask every guard in order. The first denial wins, and a guard that fails
   * denies: an outage must not open restricted content.
   */
  async evaluateGuards(request: GuardRequest): Promise<GuardDecision> {
    for (const guard of this.guards) {
      try {
        const decision = await guard.canAccess(request);
        if (!decision.allow) return decision;
      } catch (error) {
        console.error(`Guard "${guard.name}" failed:`, error);
        return { allow: false, reason: 'unavailable' };
      }
    }
    return { allow: true };
  }

  /**
   * Execute all hooks for a given event
   */
  async executeHook<T>(hook: string, ...args: unknown[]): Promise<T[]> {
    const hookFunctions = [...(this.hooks.get(hook) || [])];
    const results: T[] = [];

    for (const fn of hookFunctions) {
      try {
        const result = await fn(...args);
        if (result !== undefined) {
          results.push(result as T);
        }
      } catch (error) {
        console.error(`Hook "${hook}" failed:`, error);
      }
    }

    return results;
  }

  /**
   * Check if a hook exists
   */
  hasHook(hook: string): boolean {
    return this.hooks.has(hook) && this.hooks.get(hook)!.length > 0;
  }

  /**
   * Clear all plugins and hooks
   */
  clear(): void {
    this.plugins.clear();
    this.components.clear();
    this.slotComponents.clear();
    this.hooks.clear();
    this.guards.length = 0;
  }
}

/**
 * Create plugin context
 */
export function createPluginContext(
  course: Course,
  storage: LearnMDStorage,
  i18n: I18nAdapter,
  registry: PluginRegistry,
  config: PluginConfig = {}
): PluginContext {
  return {
    course,
    storage,
    i18n,
    registerComponent: (nameOrRegistration, component) =>
      registry.registerComponent(nameOrRegistration, component),
    registerHook: (hook, fn) => registry.registerHook(hook, fn),
    registerGuard: (guard) => registry.registerGuard(guard),
    emit: (hook, ...args) => registry.executeHook(hook, ...args),
    config,
  };
}

/**
 * Base plugin class for extending
 */
export abstract class BasePlugin implements Plugin {
  name: string;
  version: string;
  config?: PluginConfig;

  constructor(name: string, version: string, config?: PluginConfig) {
    this.name = name;
    this.version = version;
    this.config = config;
  }

  abstract onLoad(ctx: PluginContext): void | Promise<void>;
  onUnload?(ctx: PluginContext): void | Promise<void>;
}

/**
 * Analytics plugin interface
 */
export interface AnalyticsPlugin extends Plugin {
  trackEvent(event: string, properties?: Record<string, unknown>): void;
  trackPageView(page: string): void;
}

/**
 * Auth plugin interface
 */
export interface AuthPlugin extends Plugin {
  isAuthenticated(): boolean;
  getUser(): unknown | null;
  login(): Promise<void>;
  logout(): Promise<void>;
}

/**
 * Available hooks for plugins
 */
export const HOOKS = {
  /**
   * Called once, after every plugin has finished loading
   */
  APP_INIT: 'app:init',

  /**
   * Called with an AppNotification when something should be shown to the user
   */
  NOTIFY: 'app:notify',

  /**
   * Emitted by a plugin when its guards may answer differently, for example
   * after signing in or out
   */
  ACCESS_CHANGED: 'access:changed',

  /**
   * Emitted by a plugin when stored data was replaced from outside the current
   * page, for example after a sync or a change of user. Screens must read again
   */
  DATA_CHANGED: 'data:changed',

  /**
   * Called with { courseId } the first time a course is opened in a visit
   */
  COURSE_START: 'course:start',

  /**
   * Called with { courseId } when every lesson is completed for the first time
   */
  COURSE_COMPLETE: 'course:complete',

  /**
   * Called with { courseId, lessonSlug } when a lesson is opened
   */
  LESSON_START: 'lesson:start',

  /**
   * Called before a lesson is rendered
   */
  BEFORE_LESSON_RENDER: 'before:lesson:render',

  /**
   * Called after a lesson is rendered
   */
  AFTER_LESSON_RENDER: 'after:lesson:render',

  /**
   * Called with { courseId, lessonSlug, quizId } before an attempt. Return
   * { allow: false, message } to block it
   */
  BEFORE_QUIZ_SUBMIT: 'before:quiz:submit',

  /**
   * Called with { courseId, lessonSlug, quizId, score, passed } after an attempt
   */
  AFTER_QUIZ_SUBMIT: 'after:quiz:submit',

  /**
   * Called when a lesson is completed
   */
  LESSON_COMPLETE: 'lesson:complete',

  /**
   * Called when course progress is updated
   */
  PROGRESS_UPDATE: 'progress:update',

  /**
   * Called with { language } when language is changed
   */
  LANGUAGE_CHANGE: 'language:change',

  /**
   * Called before build starts
   */
  BEFORE_BUILD: 'before:build',

  /**
   * Called after build completes
   */
  AFTER_BUILD: 'after:build',
};

/**
 * Example: Analytics plugin implementation
 */
export class AnalyticsPluginImpl extends BasePlugin implements AnalyticsPlugin {
  constructor(config?: PluginConfig) {
    super('analytics', '1.0.0', config);
  }

  onLoad(ctx: PluginContext): void {
    ctx.registerHook(HOOKS.LESSON_COMPLETE, async (data) => {
      this.trackEvent('lesson_completed', data as Record<string, unknown>);
    });

    ctx.registerHook(HOOKS.AFTER_QUIZ_SUBMIT, async (data) => {
      this.trackEvent('quiz_submitted', data as Record<string, unknown>);
    });
  }

  trackEvent(event: string, properties?: Record<string, unknown>): void {
    const analyticsConfig = this.config as { trackingId?: string } | undefined;

    // Google Analytics example
    if (typeof window !== 'undefined' && analyticsConfig?.trackingId) {
      const win = window as unknown as Record<string, unknown>;
      win[`ga-${analyticsConfig.trackingId}`] = win[`ga-${analyticsConfig.trackingId}`] || [];
      (win[`ga-${analyticsConfig.trackingId}`] as unknown[]).push(['event', event, properties]);
    }

    console.log(`[Analytics] ${event}:`, properties);
  }

  trackPageView(page: string): void {
    this.trackEvent('page_view', { page });
  }
}

/**
 * Example: Search plugin implementation
 */
export class SearchPluginImpl extends BasePlugin {
  constructor(config?: PluginConfig) {
    super('search', '1.0.0', config);
  }

  onLoad(ctx: PluginContext): void {
    // Register search component
    ctx.registerComponent('SearchBar', SearchBarComponent);
  }
}

/**
 * Placeholder search bar component
 */
function SearchBarComponent(): unknown {
  return { type: 'component', name: 'SearchBar' };
}

/**
 * Load plugins from configuration
 */
export async function loadPlugins(
  plugins: Array<Plugin | (() => Plugin)>,
  context: PluginContext
): Promise<PluginRegistry> {
  const registry = new PluginRegistry();

  for (const plugin of plugins) {
    const p = typeof plugin === 'function' ? plugin() : plugin;
    await registry.register(p, context);
  }

  return registry;
}

/**
 * Create default plugin context with common utilities
 */
export function createDefaultPluginContext(
  course: Course,
  storage: LearnMDStorage,
  i18n: I18nAdapter,
  config: PluginConfig = {}
): PluginContext {
  const registry = new PluginRegistry();

  return {
    course,
    storage,
    i18n,
    registerComponent: (nameOrRegistration, component) =>
      registry.registerComponent(nameOrRegistration, component),
    registerHook: (hook, fn) => registry.registerHook(hook, fn),
    registerGuard: (guard) => registry.registerGuard(guard),
    emit: (hook, ...args) => registry.executeHook(hook, ...args),
    config,
  };
}
