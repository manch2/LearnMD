// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { createLearnMD, HOOKS } from './index';

it('tells plugins that the language changed', async () => {
  const app = createLearnMD({ gamification: false, availableLanguages: ['en', 'es'] });
  const changed = vi.fn();
  app.on(HOOKS.LANGUAGE_CHANGE, changed);
  app.i18n.setLanguage('es');
  await Promise.resolve();
  expect(changed.mock.calls).toEqual([[{ language: 'es' }]]);
});
