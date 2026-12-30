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

  it('keeps messages that arrive while no center is mounted, subscribing once', async () => {
    const config = {};
    const view = render(tree(true, config));
    view.rerender(tree(false, config));
    await notify({ level: 'warning', message: 'between layouts' });
    view.rerender(tree(true, config));
    await notify({ id: 'w', level: 'warning', message: 'just before leaving' });
    view.rerender(tree(false, config));
    view.rerender(tree(true, config));
    expect(screen.getAllByText('between layouts')).toHaveLength(1);
    expect(screen.getAllByText('just before leaving')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Dismiss notification' })).toHaveLength(2);
  });
});
