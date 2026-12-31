// @ts-ignore -- typed when @types/react is installed; React is a peer dependency.
import { createElement, useEffect, useState } from 'react';
import type { MessageKey } from './messages.js';

export interface HeaderState {
  /** `hidden` while there is nothing truthful to show. */
  status: 'hidden' | 'signed-out' | 'signed-in';
  name?: string;
  loginUrl?: string;
}

export interface HeaderModel {
  getState(): HeaderState;
  subscribe(listener: () => void): () => void;
  text(key: MessageKey): string;
  loginHref(loginUrl: string): string;
  signOut(): void;
}

export function createHeader(model: HeaderModel) {
  return function ConnectAccount(): any {
    const [, setVersion] = useState(0);
    useEffect(() => {
      const update = () => setVersion((version: number) => version + 1);
      const unsubscribe = model.subscribe(update);
      update(); // The state may have changed between render and subscription.
      return unsubscribe;
    }, []);

    const state = model.getState();
    if (state.status === 'hidden') return null;

    const children =
      state.status === 'signed-out'
        ? [
            createElement(
              'a',
              {
                key: 'in',
                href: model.loginHref(state.loginUrl!),
                // The route may have changed since the last render.
                onClick: (event: { currentTarget: { href: string } }) => {
                  event.currentTarget.href = model.loginHref(state.loginUrl!);
                },
              },
              model.text('signIn')
            ),
          ]
        : [
            createElement('span', { key: 'name' }, state.name || model.text('signedIn')),
            createElement('button', { key: 'out', type: 'button', onClick: () => model.signOut() }, model.text('signOut')),
          ];

    return createElement(
      'div',
      { role: 'group', 'aria-label': model.text('account'), className: 'learnmd-connect-account' },
      ...children
    );
  };
}
