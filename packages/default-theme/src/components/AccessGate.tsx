import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import type { GuardRequest } from '@learnmd/core';
import { useAccess, type DeniedDecision } from '../hooks/useAccess';
import { useI18n } from '../hooks/useI18n';
import { NotificationOutlet } from './NotificationCenter';
import { primaryButton } from './themeClasses';

/** Delay before the loading indicator becomes visible, to avoid a flash. */
const LOADING_DELAY_MS = 200;

const TEXT_KEYS: Record<DeniedDecision['reason'], string> = {
  unauthenticated: 'access.unauthenticated',
  forbidden: 'access.forbidden',
  'attempts-exceeded': 'access.attempts_exceeded',
  unavailable: 'access.unavailable',
};

/** Returns the URL only when it is relative or uses http(s). */
export function safeLoginUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const { protocol } = new URL(url, window.location.href);
    return protocol === 'http:' || protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

function AccessLoading() {
  const { translate } = useI18n();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), LOADING_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div role="status" className="text-center p-8 text-[rgb(var(--text-muted))]">
      {visible ? translate('access.loading') : null}
    </div>
  );
}

export interface AccessDeniedProps {
  decision: DeniedDecision;
  onRetry?: () => void;
}

export function AccessDenied({ decision, onRetry }: AccessDeniedProps) {
  const { translate } = useI18n();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const key = TEXT_KEYS[decision.reason] ?? TEXT_KEYS.forbidden;
  const loginUrl = decision.reason === 'unauthenticated' ? safeLoginUrl(decision.loginUrl) : undefined;
  const buttonClass =
    `inline-block mt-6 px-6 py-3 ${primaryButton} font-bold rounded-lg`;

  useEffect(() => {
    headingRef.current?.focus();
  }, [decision.reason]);

  return (
    <section aria-labelledby="learnmd-access-title" className="not-prose text-center px-4 py-16 max-w-xl mx-auto">
      <h1
        id="learnmd-access-title"
        ref={headingRef}
        tabIndex={-1}
        className="text-2xl font-bold mb-3 text-[rgb(var(--text-primary))]"
      >
        {translate(`${key}_title`)}
      </h1>
      <p className="text-[rgb(var(--text-secondary))]">{decision.message || translate(`${key}_message`)}</p>
      {loginUrl && (
        <a href={loginUrl} className={buttonClass}>
          {translate('access.sign_in')}
        </a>
      )}
      {decision.reason === 'unavailable' && onRetry && (
        <button type="button" onClick={onRetry} className={buttonClass}>
          {translate('access.retry')}
        </button>
      )}
    </section>
  );
}

export interface AccessGateProps {
  request: GuardRequest;
  children: ReactNode;
  /** Wraps the access-denied view, for example in a page layout. */
  deniedFrame?: (view: ReactNode) => ReactNode;
}

/** Mounts its children only after every route guard has allowed the request. */
export function AccessGate({ request, children, deniedFrame }: AccessGateProps) {
  const access = useAccess(request);

  if (access.status === 'allowed') return <>{children}</>;
  if (access.status === 'loading') {
    return (
      <NotificationOutlet>
        <AccessLoading />
      </NotificationOutlet>
    );
  }
  const view = <AccessDenied decision={access.decision} onRetry={access.retry} />;
  return <>{deniedFrame ? deniedFrame(view) : view}</>;
}

export interface GuardedPageProps {
  path: string;
  children: ReactNode;
}

export function GuardedPage({ path, children }: GuardedPageProps) {
  return <AccessGate request={{ kind: 'page', path }}>{children}</AccessGate>;
}
