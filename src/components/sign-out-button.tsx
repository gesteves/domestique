'use client';

import { useState } from 'react';
import { authClient } from '../web/auth-client.js';
import { Button } from './ui.js';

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
        await authClient.signOut();
        window.location.href = '/';
      }}
    >
      Sign out
    </Button>
  );
}
