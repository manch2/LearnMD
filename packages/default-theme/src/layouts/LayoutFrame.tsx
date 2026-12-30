import React, { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { getTranslatedString, useLearnMD } from '@learnmd/core';
import { useI18n } from '../hooks/useI18n';
import { NotificationOutlet } from '../components/NotificationCenter';
import { focusRing, primaryFill } from '../components/themeClasses';

const FramedContext = createContext(false);

function SkipLink({ frame }: { frame: React.RefObject<HTMLDivElement> }) {
  const { translate } = useI18n();

  const [targetId, setTargetId] = useState('main-content');

  const findTarget = () => {
    const root = frame.current;
    return (root?.querySelector('main') ?? root?.querySelector('header')?.nextElementSibling) as
      | HTMLElement
      | null
      | undefined;
  };

  // The link must point at something that exists and can take focus.
  useEffect(() => {
    const prepare = () => {
      const target = findTarget();
      if (!target) return;
      if (!target.id) target.id = 'main-content';
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      setTargetId(target.id);
    };
    prepare();
    if (!frame.current) return;
    const observer = new MutationObserver(prepare);
    observer.observe(frame.current, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  // Focus is moved by hand: changing the hash would break a hash router.
  const skip = (event: React.MouseEvent) => {
    event.preventDefault();
    const target = findTarget();
    target?.focus();
    target?.scrollIntoView?.();
  };

  return (
    <a
      href={`#${targetId}`}
      onClick={skip}
      className={`sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:px-4 focus:py-2 focus:rounded-lg ${primaryFill} ${focusRing}`}
    >
      {translate('nav.skip_to_content')}
    </a>
  );
}

function SiteFooter() {
  const { config } = useLearnMD() as any;
  const { currentLanguage } = useI18n();
  const footer = config?.theme?.footer;
  if (!footer) return null;

  return (
    <footer className="border-t border-[rgb(var(--border-color))] px-4 py-6 text-center text-sm text-[rgb(var(--text-secondary))]">
      {getTranslatedString(footer, currentLanguage)}
    </footer>
  );
}

/** Root of a layout. The skip link, footer and notifications appear once, however deeply layouts nest. */
export function LayoutFrame({ className, children }: { className: string; children: ReactNode }) {
  const nested = useContext(FramedContext);
  const frame = useRef<HTMLDivElement>(null);

  return (
    <NotificationOutlet>
      <FramedContext.Provider value={true}>
        <div ref={frame} className={className}>
          {!nested && <SkipLink frame={frame} />}
          {children}
          {!nested && (
            <div className="mt-auto">
              <SiteFooter />
            </div>
          )}
        </div>
      </FramedContext.Provider>
    </NotificationOutlet>
  );
}
