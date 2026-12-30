import React from 'react';
import { render, screen } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LearnMDRouter } from './LearnMDRouter';

function Where() {
  return <div>path:{useLocation().pathname}</div>;
}

afterEach(() => {
  vi.unstubAllEnvs();
  window.history.replaceState(null, '', '/');
});

describe('LearnMDRouter', () => {
  it('uses BrowserRouter with the basename by default', () => {
    window.history.replaceState(null, '', '/base/x#/y');
    render(<LearnMDRouter basename="/base/"><Where /></LearnMDRouter>);
    expect(screen.getByText('path:/x')).toBeInTheDocument();
  });

  it('uses HashRouter with mode="hash"', () => {
    window.history.replaceState(null, '', '/base/#/y');
    render(<LearnMDRouter mode="hash" basename="/base/"><Where /></LearnMDRouter>);
    expect(screen.getByText('path:/y')).toBeInTheDocument();
  });

  it('uses HashRouter when the environment asks for it', () => {
    vi.stubEnv('VITE_LEARNMD_ROUTER', 'hash');
    window.history.replaceState(null, '', '/#/z');
    render(<LearnMDRouter><Where /></LearnMDRouter>);
    expect(screen.getByText('path:/z')).toBeInTheDocument();
  });
});
