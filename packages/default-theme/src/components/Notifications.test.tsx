import React, { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOOKS, LearnMDProvider, useLearnMD } from '@learnmd/core';
import { NotificationCenter } from './NotificationCenter';

let learnmd: any;
function Grab() {
  learnmd = useLearnMD();
  return null;
}
const notify = (payload: unknown) => act(async () => void (await learnmd.emit(HOOKS.NOTIFY, payload)));

const tree = (show: boolean, config = {}) => (
  <StrictMode>
    <LearnMDProvider config={config}>
      <Grab />
      {show && <NotificationCenter />}
    </LearnMDProvider>
  </StrictMode>
);

afterEach(() => vi.useRealTimers());

describe('NotificationCenter', () => {
  it('dedupes by id, auto-dismisses info, keeps errors and can be dismissed', async () => {
    vi.useFakeTimers();
    const { container } = render(tree(true));
    expect(container.querySelector('[aria-live="polite"]')).not.toBeNull();
    await notify({ id: 'a', level: 'info', message: 'first' });
    await notify({ id: 'a', level: 'info', message: 'second' });
    await notify({ level: 'error', message: 'broken' });
    expect(screen.queryByText('first')).toBeNull();
    expect(screen.getAllByText('second')).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(6000));
    expect(screen.queryByText('second')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('broken');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('broken')).toBeNull();
  });

  it('unsubscribes on unmount', async () => {
    const config = {};
    const off = vi.fn();
    const view = render(tree(false, config));
    const on = learnmd.on;
    learnmd.on = (hook: string, fn: () => void) => {
      const unsubscribe = on(hook, fn);
      return () => (off(), unsubscribe());
    };
    view.rerender(tree(true, config));
    off.mockClear();
    view.rerender(tree(false, config));
    expect(off).toHaveBeenCalledTimes(1);
    expect(learnmd.plugins.hasHook(HOOKS.NOTIFY)).toBe(false);
  });
});
