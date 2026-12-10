import type { DomestiqueApp } from '../../src/http/app.js';

/**
 * A `fetch` that dispatches to the app's handlers the way the Next.js route
 * files under `src/app/` do, without starting a server. Unknown paths answer
 * 404 and unsupported methods 405, like Next.js.
 */
export function createAppFetch(app: DomestiqueApp) {
  const routes: Record<string, Partial<Record<string, (req: Request) => Response | Promise<Response>>>> = {
    '/': { GET: () => app.root() },
    '/health': { GET: () => app.health() },
    '/privacy': { GET: () => app.privacy() },
    '/callback': { GET: (req) => app.callback(req) },
    '/mcp': { GET: (req) => app.mcp(req), POST: (req) => app.mcp(req), DELETE: (req) => app.mcp(req) },
    '/webhooks/whoop': { POST: (req) => app.whoopWebhook(req) },
  };

  return async (input: string, init?: RequestInit): Promise<Response> => {
    const req = new Request(new URL(input, 'http://localhost'), init);
    const route = routes[new URL(req.url).pathname];
    if (!route) return new Response('Not found', { status: 404 });
    const handler = route[req.method];
    if (!handler) return new Response(null, { status: 405 });
    return handler(req);
  };
}
