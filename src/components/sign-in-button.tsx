'use client';

import { useState } from 'react';
import { authClient } from '../web/auth-client.js';
import { Button } from './ui.js';

/**
 * Starts sign-in with Intervals.icu. When the page was opened by an MCP
 * connector's authorization request (its URL carries the signed OAuth
 * query), sign-in returns to that authorization; otherwise to `callbackURL`.
 * Signing in again also renews Domestique's access to Intervals.icu, so
 * `/settings` uses it, labelled "Reconnect", when that access stops working.
 */
export function SignInButton({
  callbackURL = '/settings',
  label = 'Sign in with Intervals.icu',
  large = true,
}: {
  callbackURL?: string;
  label?: string;
  large?: boolean;
}) {
  const [pending, setPending] = useState(false);

  const signIn = async () => {
    setPending(true);
    const search = window.location.search;
    const resumesAuthorization = new URLSearchParams(search).has('sig');
    const { error } = await authClient.signIn.social({
      provider: 'intervals',
      callbackURL: resumesAuthorization ? `/api/auth/oauth2/authorize${search}` : callbackURL,
      // An error comes back to the login page, still on its way to the same place.
      errorCallbackURL: callbackURL === '/settings' ? '/login' : `/login?next=${encodeURIComponent(callbackURL)}`,
    });
    if (error) setPending(false);
  };

  return (
    <Button variant="brand" size={large ? 'l' : undefined} icon={large ? undefined : 'rotate'} loading={pending} onClick={signIn}>
      {label}
    </Button>
  );
}
