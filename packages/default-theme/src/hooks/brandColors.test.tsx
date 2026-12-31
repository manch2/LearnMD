import React from 'react';
import { render, act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LearnMDProvider } from '@learnmd/core';
import { ThemeProvider } from './useTheme';
import { contrast, parseRgb, type RGB } from './brandColors';

const root = document.documentElement;
const read = (name: string) => parseRgb(root.style.getPropertyValue(name)) as RGB;

afterEach(() => {
  cleanup();
  root.removeAttribute('style');
  root.classList.remove('dark');
  localStorage.clear();
  document.head.querySelectorAll('style').forEach((node) => node.remove());
});

const mount = (theme: object | undefined, mode: 'light' | 'dark') => {
  localStorage.setItem('learnmd-theme', mode);
  return render(
    <LearnMDProvider config={{ theme }}>
      <ThemeProvider>x</ThemeProvider>
    </LearnMDProvider>
  );
};

const corporate = { primaryColor: '#153257', secondaryColor: '#6BCFFF' };
const palettes = [
  corporate,
  { primaryColor: '#FDC800', secondaryColor: '#153257' },
  { primaryColor: '#6BCFFF', secondaryColor: '#FDC800' },
  { primaryColor: '#3b82f6', secondaryColor: '#14b8a6' },
  { ...corporate, darkMode: { primaryColor: '#6BCFFF', backgroundColor: '#0f172a', surfaceColor: '#1e293b' } },
];

describe('brand colours', () => {
  it.each(palettes.flatMap((theme) => [['light', theme] as const, ['dark', theme] as const]))(
    'keep 4.5:1 in %s mode for %o',
    async (mode, theme) => {
      mount(theme, mode);
      await act(async () => {});
      const page: RGB =
        read('--bg-primary') ?? (mode === 'dark' ? [17, 24, 39] : [255, 255, 255]);
      for (const brand of ['primary', 'secondary']) {
        expect(contrast(read(`--color-${brand}-solid`), read(`--color-on-${brand}`))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(read(`--color-${brand}-solid-hover`), read(`--color-on-${brand}`))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(read(`--color-${brand}-accent`), page)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(read(`--color-${brand}-600`), page)).toBeGreaterThanOrEqual(4.5);
      }
    }
  );

  it('derives them from a palette set only in CSS, and respects explicit overrides', async () => {
    const style = document.createElement('style');
    style.textContent = ':root { --color-primary-500: 253 200 0; --color-on-secondary: 1 2 3; --color-secondary-500: 21 50 87; }';
    document.head.append(style);
    mount(undefined, 'light');
    await act(async () => {});
    const styles = getComputedStyle(root);
    expect(styles.getPropertyValue('--color-primary-500').trim()).toBe('253 200 0');
    expect(contrast(read('--color-primary-solid'), read('--color-on-primary'))).toBeGreaterThanOrEqual(4.5);
    expect(root.style.getPropertyValue('--color-on-secondary')).toBe('');
  });
});
