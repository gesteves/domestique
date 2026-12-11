'use client';

import { useState } from 'react';
import { authClient } from '../web/auth-client.js';

/** Signs out and returns to the home page. */
export function SignOutButton() {
  const [pending, setPending] = useState(false);
  return (
    <button
      type="button"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        await authClient.signOut();
        window.location.href = '/';
      }}
      className="rounded-sm py-2 text-muted hover:text-ink disabled:opacity-60"
    >
      {pending ? 'Signing out…' : 'Sign out'}
    </button>
  );
}
