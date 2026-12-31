import { useState, useEffect, useCallback, useContext } from 'react';
import type React from 'react';
// @ts-ignore - This will be resolved at runtime
import { initializeI18n, LearnMDContext } from '@learnmd/core';

type I18n = ReturnType<typeof initializeI18n>;

/** Used by components rendered without a LearnMDProvider. */
let standalone: I18n | null = null;
/** The translator of the app being rendered, if there is one. */
let active: I18n | null = null;

function getStandalone(): I18n {
  if (!standalone) {
    standalone = initializeI18n();
  }
  return standalone as I18n;
}

export function useI18n() {
  // Inside a provider the configured language applies from the first render.
  const learnmd = useContext(LearnMDContext as React.Context<{ i18n?: I18n } | null>);
  const i18n: I18n = learnmd?.i18n ?? getStandalone();
  if (learnmd?.i18n) active = learnmd.i18n;

  const [, setLanguageSeen] = useState(i18n.currentLanguage);
  const currentLanguage = i18n.currentLanguage;
  const availableLanguages = i18n.availableLanguages;

  useEffect(() => i18n.onLanguageChange(() => setLanguageSeen(i18n.currentLanguage)), [i18n]);

  const setLanguage = useCallback(
    (lang: string) => {
      i18n.setLanguage(lang);
      setLanguageSeen(i18n.currentLanguage);
    },
    [i18n]
  );

  const translate = useCallback((key: string) => i18n.translate(key), [i18n]);

  const t = translate;

  return {
    currentLanguage,
    availableLanguages,
    setLanguage,
    t,
    translate,
    i18n,
  };
}

export function i18nInstance(): I18n {
  return active ?? getStandalone();
}
