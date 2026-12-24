import { subscribe } from 'node:diagnostics_channel';
import type { Server } from 'node:http';
import { logInfo, logWarn } from '../utils/logger.js';
import { pendingWork } from '../utils/pending-work.js';

/** How long to wait for work to finish; under `kill_timeout` in fly.toml. */
const SHUTDOWN_TIMEOUT_MS = 25_000;
const EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;

export interface ShutdownDeps {
  /** Stop taking queued work, resolving when what's running is done. */
  stopQueues(): Promise<unknown>;
  /** The HTTP servers to close. */
  servers: Iterable<Pick<Server, 'close'>>;
  timeoutMs?: number;
}

/**
 * Finish what's running before the process exits: requests, the queues'
 * current attempts, then token refreshes. Gives up after the timeout.
 * @returns whether everything finished.
 */
export async function drain({ stopQueues, servers, timeoutMs = SHUTDOWN_TIMEOUT_MS }: ShutdownDeps): Promise<boolean> {
  const closed = [...servers].map((server) => new Promise<void>((resolve) => server.close(() => resolve())));
  const work = Promise.allSettled([stopQueues(), ...closed]).then(pendingWork).then(() => true);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Shut down gracefully on SIGTERM and SIGINT (a deploy or a restart). Next.js
 * exits as soon as requests are done, which would cut off queued work, so
 * this only applies when NEXT_MANUAL_SIG_HANDLE hands the signals to the app,
 * as the Dockerfile does.
 */
export function installGracefulShutdown(stopQueues: () => Promise<unknown>): void {
  if (!process.env.NEXT_MANUAL_SIG_HANDLE) return;
  // Next.js doesn't expose its HTTP server; Node names it with each request.
  const servers = new Set<Server>();
  subscribe('http.server.request.start', (message) => {
    servers.add((message as { server: Server }).server);
  });

  let started = false;
  const shutDown = async (signal: keyof typeof EXIT_CODES) => {
    if (started) return;
    started = true;
    logInfo('Server', `${signal} received; finishing work in progress`);
    if (!(await drain({ stopQueues, servers }))) logWarn('Server', 'Shutting down with work still running');
    process.exit(EXIT_CODES[signal]);
  };
  process.on('SIGTERM', () => void shutDown('SIGTERM'));
  process.on('SIGINT', () => void shutDown('SIGINT'));
}
