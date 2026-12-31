import React, { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LearnMDProvider, type GuardDecision, type PluginContext } from '@learnmd/core';
import { GuardedPage, safeLoginUrl } from './AccessGate';

const plugin = (onLoad: (ctx: PluginContext) => void | Promise<void>) => ({
  plugins: [{ name: 'test', version: '1', onLoad }],
});

const guard = (canAccess: (path: string) => GuardDecision | Promise<GuardDecision>) =>
  plugin(async (ctx) => {
    await Promise.resolve();
    ctx.registerGuard!({ name: 'g', canAccess: (request) => canAccess(request.path) });
  });

const mounted = vi.fn();
function Secret() {
  mounted();
  return <div>secret</div>;
}

const renderPage = (config: any, strict = false) => {
  const tree = (
    <LearnMDProvider config={config}>
      <MemoryRouter>
        <GuardedPage path="/a">
          <Secret />
        </GuardedPage>
      </MemoryRouter>
    </LearnMDProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
};

beforeEach(() => mounted.mockClear());

describe('GuardedPage', () => {
  it('shows content immediately when there are no plugins', () => {
    renderPage({});
    expect(screen.getByText('secret')).toBeInTheDocument();
  });

  it('waits for async plugins and shows content when no guard appears', async () => {
    renderPage(plugin(async () => {}), true);
    expect(mounted).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe('');
    expect(await screen.findByText('secret')).toBeInTheDocument();
  });

  it.each([
    ['unauthenticated', 'Sign in required'],
    ['forbidden', 'Access denied'],
    ['attempts-exceeded', 'No attempts left'],
    ['unavailable', 'Content unavailable'],
  ] as const)('shows the %s view without mounting the content', async (reason, title) => {
    renderPage(guard(() => ({ allow: false, reason, loginUrl: '/login' })), true);
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(mounted).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: 'Sign in' }) !== null).toBe(reason === 'unauthenticated');
    expect(screen.queryByRole('button', { name: 'Try again' }) !== null).toBe(reason === 'unavailable');
  });

  it('retries after an unavailable decision', async () => {
    let up = false;
    renderPage(guard(() => (up ? { allow: true } : { allow: false, reason: 'unavailable' })));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    up = true;
    fireEvent.click(retry);
    expect(await screen.findByText('secret')).toBeInTheDocument();
  });

  it('ignores a stale result after the route changes', async () => {
    const resolvers: Record<string, (d: GuardDecision) => void> = {};
    const config = guard((path) => new Promise((resolve) => (resolvers[path] = resolve)));
    render(
      <LearnMDProvider config={config}>
        <MemoryRouter initialEntries={['/a']}>
          <Link to="/b">go</Link>
          <Routes>
            <Route path="/a" element={<GuardedPage path="/a">page a</GuardedPage>} />
            <Route path="/b" element={<GuardedPage path="/b">page b</GuardedPage>} />
          </Routes>
        </MemoryRouter>
      </LearnMDProvider>
    );
    await waitFor(() => expect(resolvers['/a']).toBeDefined());
    fireEvent.click(screen.getByText('go'));
    await waitFor(() => expect(resolvers['/b']).toBeDefined());
    await act(async () => resolvers['/a']({ allow: true }));
    expect(screen.queryByText('page a')).toBeNull();
    expect(screen.queryByText('page b')).toBeNull();
    await act(async () => resolvers['/b']({ allow: false, reason: 'forbidden' }));
    expect(screen.getByText('Access denied')).toBeInTheDocument();
  });

  it('only accepts relative or http(s) login URLs', () => {
    expect(safeLoginUrl('/login')).toBe('/login');
    expect(safeLoginUrl('https://id.example.test/x')).toBe('https://id.example.test/x');
    expect(safeLoginUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeLoginUrl(' JaVa\tScript:alert(1)')).toBeUndefined();
    expect(safeLoginUrl('data:text/html,x')).toBeUndefined();
  });
});
