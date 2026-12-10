'use client';

import { useState } from 'react';
import { authClient } from '../web/auth-client.js';

/**
 * Allow or deny an MCP connector's access. The OAuth query on the page URL
 * identifies the request; Better Auth answers with where to send the browser
 * (back to the connector, with a code or an error).
 */
export function ConsentButtons() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decide = async (accept: boolean) => {
    setPending(true);
    setError(null);
    const { data, error } = await authClient.oauth2.consent({ accept });
    const url = (data as { url?: string } | null)?.url;
    if (error || !url) {
      setError(error?.message ?? 'Something went wrong. Please try connecting again.');
      setPending(false);
      return;
    }
    window.location.href = url;
  };

  return (
    <div className="mt-6">
      {error && <p className="mb-4 rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => decide(true)}
          disabled={pending}
          className="rounded-md bg-red-600 px-4 py-2 font-medium text-white shadow-sm hover:bg-red-700 disabled:opacity-60"
        >
          Allow
        </button>
        <button
          type="button"
          onClick={() => decide(false)}
          disabled={pending}
          className="rounded-md border border-gray-300 bg-white px-4 py-2 font-medium text-gray-700 shadow-sm hover:bg-gray-50 disabled:opacity-60"
        >
          Deny
        </button>
      </div>
    </div>
  );
}
