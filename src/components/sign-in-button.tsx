'use client';

import { useState } from 'react';
import { authClient } from '../web/auth-client.js';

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
    <button
      type="button"
      onClick={signIn}
      disabled={pending}
      className="rounded-md bg-red-600 px-4 py-2 font-medium text-white shadow-sm hover:bg-red-700 disabled:opacity-60"
    >
      {pending ? 'Redirecting…' : 'Sign in with Intervals.icu'}
    </button>
  );
}
