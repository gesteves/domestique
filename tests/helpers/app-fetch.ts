import type { DomestiqueApp } from '../../src/http/app.js';

/**
 * A `fetch` that dispatches to the app's route handlers the way the Next.js
 * route files under `src/app/` do, without starting a server. Unknown paths
 * (and the React pages, which these tests don't render) answer 404 and
 * unsupported methods 405, like Next.js.
 */
export function createAppFetch(app: DomestiqueApp) {
  type Handler = (req: Request) => Response | Promise<Response>;
  const routes: Record<string, Partial<Record<string, Handler>>> = {
    '/health': { GET: () => app.health() },
    '/callback': { GET: (req) => app.callback(req) },
    '/mcp': { GET: (req) => app.mcp(req), POST: (req) => app.mcp(req), DELETE: (req) => app.mcp(req) },
    '/webhooks/whoop': { POST: (req) => app.whoopWebhook(req) },
    '/webhooks/intervals': { POST: (req) => app.intervalsWebhook(req) },
    '/webhooks/stride': { GET: (req) => app.strideWebhook(req), POST: (req) => app.strideWebhook(req) },
    '/api/connect/whoop/start': { GET: (req) => app.whoopConnectStart(req) },
    '/api/connect/whoop/callback': { GET: (req) => app.whoopConnectCallback(req) },
    '/api/connect/stride/start': { GET: (req) => app.strideConnectStart(req) },
    '/api/connect/stride/callback': { GET: (req) => app.strideConnectCallback(req) },
  };
  // Catch-all and optional catch-all segments, as their folder names say.
  const prefixes: Array<[string, Partial<Record<string, Handler>>]> = [
    ['/api/auth/', { GET: (req) => app.auth(req), POST: (req) => app.auth(req) }],
    ['/.well-known/oauth-protected-resource', { GET: (req) => app.protectedResourceMetadata(req) }],
    ['/.well-known/oauth-authorization-server', { GET: (req) => app.authorizationServerMetadata(req) }],
    ['/.well-known/openid-configuration', { GET: (req) => app.openIdConfiguration(req) }],
  ];
  const match = (path: string) =>
    routes[path] ?? prefixes.find(([prefix]) => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`))?.[1];

  return async (input: string, init?: RequestInit): Promise<Response> => {
    const req = new Request(new URL(input, 'http://localhost'), init);
    const route = match(new URL(req.url).pathname);
    if (!route) return new Response('Not found', { status: 404 });
    const handler = route[req.method];
    if (!handler) return new Response(null, { status: 405 });
    return handler(req);
  };
}
