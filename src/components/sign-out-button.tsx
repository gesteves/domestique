'use client';

import { useState } from 'react';
import { authClient } from '../web/auth-client.js';
import { Button } from './ui.js';
import { toast } from './wa.js';

/** Signs out and returns to the home page. */
export function SignOutButton() {
  const [pending, setPending] = useState(false);
  return (
    <Button
      appearance="plain"
      size="s"
      loading={pending}
      onClick={async () => {
        setPending(true);
        const { error } = await authClient.signOut().catch(() => ({ error: true }));
        if (error) {
          setPending(false);
          toast("Couldn't sign you out. Check your connection, then try again.", 'danger');
          return;
        }
        window.location.href = '/';
      }}
    >
      Sign out
    </Button>
  );
}
