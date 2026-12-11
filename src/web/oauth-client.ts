import { headers } from 'next/headers.js';
import type { WebServices } from '../http/app.js';

/**
 * The display name of the OAuth client (Claude, ChatGPT, …) behind an
 * authorization request, or null when it's unknown.
 */
export async function oauthClientName(web: WebServices, clientId: string | undefined): Promise<string | null> {
  if (!clientId) return null;
  try {
    const client = await web.auth.api.getOAuthClientPublic({
      query: { client_id: clientId },
      headers: await headers(),
    });
    return client.client_name || null;
  } catch {
    return null;
  }
}

/** The host an authorization request sends the browser back to, e.g. claude.ai. */
export function redirectHost(redirectUri: string | undefined): string | null {
  if (!redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.host : null;
  } catch {
    return null;
  }
}
