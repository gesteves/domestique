import type { Instrumentation } from 'next';

/**
 * Next.js startup hook: runs once when the server process starts, before it
 * serves requests. Node-only modules are imported dynamically so the Edge
 * bundle never pulls them in.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { startServer } = await import('./http/startup.js');
  await startServer();
}

/**
 * Report an error that a page, a server action or a route handler threw and
 * didn't catch. Next.js shows the error page and logs it, but nothing else
 * would send it to Bugsnag. The route's pattern is logged, never the request
 * path, whose query string can carry OAuth codes.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { logError } = await import('./utils/logger.js');
  logError('Next', `${request.method} ${context.routePath} failed (${context.routeType})`, error);
};
