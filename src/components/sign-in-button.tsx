'use client';

import { useState } from 'react';
import { authClient } from '../web/auth-client.js';
import { buttonClass } from './ui.js';

/**
 * Starts sign-in with Intervals.icu. When the page was opened by an MCP
 * connector's authorization request (its URL carries the signed OAuth
 * query), sign-in returns to that authorization; otherwise to `callbackURL`.
 */
export function SignInButton({ callbackURL = '/settings' }: { callbackURL?: string }) {
  const [pending, setPending] = useState(false);

  const signIn = async () => {
    setPending(true);
    const search = window.location.search;
    const resumesAuthorization = new URLSearchParams(search).has('sig');
    const { error } = await authClient.signIn.social({
      provider: 'intervals',
      callbackURL: resumesAuthorization ? `/api/auth/oauth2/authorize${search}` : callbackURL,
      errorCallbackURL: '/login',
    });
    if (error) setPending(false);
  };

  return (
    <button type="button" onClick={signIn} disabled={pending} className={`${buttonClass('primary')} px-6 text-base`}>
      {pending ? 'Opening Intervals.icu…' : 'Sign in with Intervals.icu'}
    </button>
  );
}
