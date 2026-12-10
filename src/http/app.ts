import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { getConfig, rejectDisallowedOrigin, rejectInvalidToken } from '../auth/middleware.js';
import { ToolRegistry } from '../tools/index.js';
import { logMcpRequest, isMcpRequestLoggingEnabled } from '../utils/request-logger.js';
import { logInfo, logError } from '../utils/logger.js';
import { createWhoopWebhookHandler, type WhoopEventHandlers } from '../webhooks/whoop.js';
import { WorkoutAnalysisQueue } from '../webhooks/workout-analysis-queue.js';
import { WorkoutAnalysisRoutineClient } from '../clients/workout-analysis-routine.js';
import { renderPrivacyPage } from './privacy-page.js';
import { renderWhoopCallbackPage } from './callback-page.js';

const HTML_HEADERS = { 'Content-Type': 'text/html; charset=utf-8' };

/**
 * Everything the HTTP routes serve, as web-standard `Request` → `Response`
 * handlers. The Next.js route handlers under `src/app/` delegate here, so the
 * behavior can be tested without a Next.js server.
 */
export interface DomestiqueApp {
  /** `/mcp`, any method: token, then Origin, then the stateless MCP handler. */
  mcp(req: Request): Promise<Response>;
  /** `POST /webhooks/whoop`; 404 when Whoop isn't configured. */
  whoopWebhook(req: Request): Promise<Response>;
  /** `GET /health` (no auth). */
  health(): Response;
  /** `GET /`: redirect to the GitHub repository. */
  root(): Response;
  /** `GET /privacy` (no auth). */
  privacy(): Response;
  /** `GET /callback`: the Whoop OAuth redirect target (no auth). */
  callback(req: Request): Response;
  /** The workout analysis queue, when configured. The caller starts its sweep. */
  workoutAnalysisQueue: WorkoutAnalysisQueue | null;
}

/**
 * Build the app from environment configuration. The tool registry (and its
 * clients and caches) is created once here and shared by every request.
 */
export function createApp(): DomestiqueApp {
  const config = getConfig();

  const toolRegistry = new ToolRegistry({
    intervals: config.intervals,
    whoop: config.whoop,
    trainerroad: config.trainerRoad,
    googleWeather: config.googleWeather,
    googleAirQuality: config.googleAirQuality,
    googlePollen: config.googlePollen,
    googleElevation: config.googleElevation,
    googleGeocoding: config.googleGeocoding,
    googleTimezone: config.googleTimezone,
  });

  logInfo('Server', 'Tool registry created');

  // Stateless MCP handler (2026-07-28 spec: no sessions, no initialize
  // handshake). The factory runs once per request and returns a fresh
  // McpServer; the tool registry and its clients/caches are shared. 2025-era
  // clients that still send `initialize` are served statelessly by the same
  // factory (the SDK's default `legacy: 'stateless'`).
  const mcpHandler = createMcpHandler(
    () => {
      const server = new McpServer({ name: 'domestique', version: '1.0.0' });
      toolRegistry.registerTools(server);
      return server;
    },
    { onerror: (error) => logError('Server', 'MCP handler error', error) }
  );

  if (isMcpRequestLoggingEnabled()) {
    logInfo('MCP Request', 'Logging enabled (LOG_MCP_REQUESTS=true)');
  }

  // Whoop webhook receiver; the analysis queue is fed by workout.updated.
  const whoopClient = toolRegistry.getWhoopClient();
  let workoutAnalysisQueue: WorkoutAnalysisQueue | null = null;
  let whoopWebhookHandler: ((req: Request) => Promise<Response>) | null = null;
  if (whoopClient && config.whoop) {
    const handlers: WhoopEventHandlers = {};
    if (config.workoutAnalysis) {
      const queue = new WorkoutAnalysisQueue({
        whoop: whoopClient,
        intervals: toolRegistry.getIntervalsClient(),
        routine: new WorkoutAnalysisRoutineClient(config.workoutAnalysis),
      });
      workoutAnalysisQueue = queue;
      handlers['workout.updated'] = [
        async (payload) => {
          await queue.enqueue(payload.id);
          queue.kick();
        },
      ];
    }
    whoopWebhookHandler = createWhoopWebhookHandler({
      whoop: whoopClient,
      clientSecret: config.whoop.clientSecret,
      handlers,
    });
  }

  return {
    async mcp(req) {
      const rejected = rejectInvalidToken(req) ?? rejectDisallowedOrigin(req, config.mcpAllowedOrigins);
      if (rejected) return rejected;

      try {
        // Optional: log the JSON-RPC request (tool calls, discover, etc.)
        // including any client-supplied `_meta` field. Controlled by LOG_MCP_REQUESTS.
        if (isMcpRequestLoggingEnabled() && req.method === 'POST') {
          logMcpRequest(await req.clone().json().catch(() => undefined));
        }
        return await mcpHandler.fetch(req);
      } catch (error) {
        logError('Server', 'Error handling MCP request', error);
        return Response.json({ error: 'Internal server error' }, { status: 500 });
      }
    },

    async whoopWebhook(req) {
      if (!whoopWebhookHandler) return Response.json({ error: 'Not found' }, { status: 404 });
      try {
        return await whoopWebhookHandler(req);
      } catch (error) {
        logError('Server', 'Unhandled Whoop webhook error', error);
        return Response.json({ error: 'Internal server error' }, { status: 500 });
      }
    },

    health() {
      return Response.json({ status: 'healthy', timestamp: new Date().toISOString() });
    },

    root() {
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://github.com/gesteves/domestique' },
      });
    },

    privacy() {
      return new Response(renderPrivacyPage(), { headers: HTML_HEADERS });
    },

    callback(req) {
      return new Response(renderWhoopCallbackPage(new URL(req.url).searchParams), { headers: HTML_HEADERS });
    },

    workoutAnalysisQueue,
  };
}

const APP_KEY = Symbol.for('domestique.app');

/**
 * The process-wide app, created on first use. Kept on `globalThis` so that
 * Next.js, which can load route modules in separate bundles (and reloads them
 * in development), still shares one tool registry and one queue.
 */
export function getApp(): DomestiqueApp {
  const holder = globalThis as unknown as Record<symbol, DomestiqueApp | undefined>;
  holder[APP_KEY] ??= createApp();
  return holder[APP_KEY];
}
