'use client';

import { createAuthClient } from 'better-auth/react';
import { oauthProviderClient } from '@better-auth/oauth-provider/client';

/**
 * Better Auth's browser client. `oauthProviderClient` adds the signed OAuth
 * query from the page URL to requests made on the login and consent pages, so
 * an MCP connector's authorization can continue.
 */
export const authClient = createAuthClient({
  plugins: [oauthProviderClient()],
});
