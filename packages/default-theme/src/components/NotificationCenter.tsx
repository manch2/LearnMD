import React, { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { HOOKS, useLearnMD, type AppNotification } from '@learnmd/core';
import { useI18n } from '../hooks/useI18n';

const AUTO_DISMISS_MS = 5000;

type Item = AppNotification & { id: string };

const MAX_ITEMS = 20;
let sequence = 0;

/**
 * The messages of one LearnMD instance. They live outside React, so one that
 * arrives while layouts are being swapped is not lost.
 */
function createStore(learnmd: any) {
  let items: Item[] = [];
  let connected = false;
  const listeners = new Set<() => void>();
  const update = (next: Item[]) => {
    items = next;
    listeners.forEach((listener) => listener());
  };

  return {
    get: () => items,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Starts listening to plugins, once, for as long as the instance lives. */
    connect() {
      if (connected || typeof learnmd.on !== 'function') return;
      connected = true;
      learnmd.on(HOOKS.NOTIFY, (payload: unknown) => {
        const notification = payload as AppNotification | undefined;
        if (!notification?.message) return;
        const item: Item = { ...notification, id: notification.id ?? `learnmd-${++sequence}` };
        update(
          items.some((existing) => existing.id === item.id)
            ? items.map((existing) => (existing.id === item.id ? item : existing))
            : [...items, item].slice(-MAX_ITEMS)
        );
      });
    },
    dismiss: (id: string) => update(items.filter((item) => item.id !== id)),
  };
}

const stores = new WeakMap<object, ReturnType<typeof createStore>>();

function storeFor(learnmd: object) {
  let store = stores.get(learnmd);
  if (!store) {
    store = createStore(learnmd);
    stores.set(learnmd, store);
  }
  return store;
}

const LEVEL_CLASSES: Record<AppNotification['level'], string> = {
  info: 'border-[rgb(var(--color-primary-accent,var(--color-primary-500)))]',
  success: 'border-emerald-500',
  warning: 'border-amber-500',
  error: 'border-rose-500',
};

function NotificationItem({ item, onDismiss }: { item: Item; onDismiss: (id: string) => void }) {
  const { translate } = useI18n();
  const [paused, setPaused] = useState(false);
  const transient = item.level === 'info' || item.level === 'success';

  useEffect(() => {
    if (!transient || paused) return;
    const timer = setTimeout(() => onDismiss(item.id), AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
    // `item` restarts the timer when a notification with the same id arrives.
  }, [item, transient, paused, onDismiss]);

  return (
    <div
      role={item.level === 'error' ? 'alert' : undefined}
      data-level={item.level}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`pointer-events-auto flex items-start gap-3 p-4 rounded-lg shadow-lg border-l-4 ${LEVEL_CLASSES[item.level] ?? LEVEL_CLASSES.info} bg-[rgb(var(--bg-secondary))] text-[rgb(var(--text-primary))]`}
    >
      <p className="flex-1 text-sm">{item.message}</p>
      <button
        type="button"
        onClick={() => onDismiss(item.id)}
        aria-label={translate('notifications.dismiss')}
        className="rounded px-1 focus-visible:ring-2 focus-visible:ring-[rgb(var(--color-primary-accent,var(--color-primary-500)))]"
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}

/** Shows the messages plugins send through `HOOKS.NOTIFY`. */
export function NotificationCenter() {
  const learnmd = useLearnMD() as any;
  const { translate } = useI18n();
  const store = storeFor(learnmd);
  const items = useSyncExternalStore(store.subscribe, store.get, store.get);

  useEffect(() => store.connect(), [store]);

  return (
    <div
      aria-live="polite"
      aria-label={translate('notifications.label')}
      role="region"
      className="not-prose fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-80 max-w-[calc(100vw-2rem)] pointer-events-none"
    >
      {items.map((item) => (
        <NotificationItem key={item.id} item={item} onDismiss={store.dismiss} />
      ))}
    </div>
  );
}

const OutletContext = createContext(false);

/** Mounts one NotificationCenter, however deeply layouts are nested. */
export function NotificationOutlet({ children }: { children: ReactNode }) {
  const mounted = useContext(OutletContext);
  if (mounted) return <>{children}</>;
  return (
    <OutletContext.Provider value={true}>
      {children}
      <NotificationCenter />
    </OutletContext.Provider>
  );
}
