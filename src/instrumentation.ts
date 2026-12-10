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
