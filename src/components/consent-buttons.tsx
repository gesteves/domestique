'use client';

import { useState } from 'react';
import { authClient } from '../web/auth-client.js';
import { Button, Notice } from './ui.js';

/**
 * Allow or deny an MCP connector's access. The OAuth query on the page URL
 * identifies the request; Better Auth answers with where to send the browser
 * (back to the connector, with a code or an error).
 */
export function ConsentButtons({ clientName }: { clientName: string }) {
  const [pending, setPending] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (accept: boolean) => {
    setPending(accept ? 'allow' : 'deny');
    setError(null);
    const { data, error } = await authClient.oauth2.consent({ accept });
    const url = (data as { url?: string } | null)?.url;
    if (error || !url) {
      setError(`Couldn't finish connecting. Start again from ${clientName}.`);
      setPending(null);
      return;
    }
    window.location.href = url;
  };

  return (
    <div className="mt-8 space-y-4">
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap gap-3">
        <Button variant="brand" size="l" onClick={() => decide(true)} loading={pending === 'allow'} disabled={pending === 'deny'}>
          Allow
        </Button>
        <Button size="l" onClick={() => decide(false)} loading={pending === 'deny'} disabled={pending === 'allow'}>
          Don't allow
        </Button>
      </div>
    </div>
  );
}
