'use client';

import { authClient } from '../web/auth-client.js';

/** Signs out and returns to the home page. */
export function SignOutButton() {
  return (
    <button
      type="button"
      onClick={async () => {
        await authClient.signOut();
        window.location.href = '/';
      }}
      className="text-sm text-gray-600 underline hover:text-gray-900"
    >
      Sign out
    </button>
  );
}
