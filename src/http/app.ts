import { createMcpHandler, McpServer, type AuthInfo } from '@modelcontextprotocol/server';
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from '@better-auth/oauth-provider';
import { oauthProviderResourceClient } from '@better-auth/oauth-provider/resource-client';
import { getConfig, rejectDisallowedOrigin, rejectInvalidToken, secureCompare } from '../auth/middleware.js';
import { createAuth, mcpResourceUrl, type Auth } from '../auth/better-auth.js';
import { normalizeAthleteId } from '../auth/allowlist.js';
import { migrateDatabase, openDatabaseFile, type Database } from '../db/index.js';
import { ToolRegistry, type ToolsConfig } from '../tools/index.js';
import { RegistryCache } from '../users/registry-cache.js';
import { UserDirectory, redisScope, type Principal } from '../users/directory.js';
import { UserSettingsStore, type UserSettings } from '../users/settings.js';
import { createWhoopConnect, type WhoopConnect } from './whoop-connect.js';
import { logMcpRequest, isMcpRequestLoggingEnabled } from '../utils/request-logger.js';
import { logInfo, logError } from '../utils/logger.js';
import { createWhoopWebhookHandler, type WhoopEventHandlers, type WhoopWebhookPayload } from '../webhooks/whoop.js';
import { createIntervalsWebhookHandler } from '../webhooks/intervals.js';
import {
  OWNER_PRINCIPAL_KEY,
  WorkoutAnalysisQueue,
  type AnalysisTarget,
} from '../webhooks/workout-analysis-queue.js';
import { WorkoutAnalysisRoutineClient } from '../clients/workout-analysis-routine.js';
import { WhoopSyncQueue } from '../webhooks/whoop-sync-queue.js';
import type { WhoopSyncTarget } from '../webhooks/whoop-intervals-sync.js';
import { renderPrivacyPage } from './privacy-page.js';
import { renderWhoopCallbackPage } from './callback-page.js';

const HTML_HEADERS = { 'Content-Type': 'text/html; charset=utf-8' };
const notFound = () => Response.json({ error: 'Not found' }, { status: 404 });

/** Tool registries are kept for this many athletes at once... */
const REGISTRY_CACHE_SIZE = 20;
/** ...and dropped after sitting unused this long. */
const REGISTRY_IDLE_MS = 15 * 60 * 1000;

/**
 * The signed-in web app: present once `INTERVALS_CLIENT_ID` is set. The
 * pages under `src/app/` use it for sessions, users and invites.
 */
export interface WebServices {
  auth: Auth;
  db: Database;
  directory: UserDirectory;
  settings: UserSettingsStore;
  /** Linking Whoop from the settings page; null without `WHOOP_CLIENT_ID`. */
  whoopConnect: WhoopConnect | null;
  /** Drop a principal's cached tool registry after their token or settings change. */
  invalidate(principalKey: string): void;
}

/**
 * Everything the HTTP routes serve, as web-standard `Request` → `Response`
 * handlers. The Next.js route handlers under `src/app/` delegate here, so the
 * behavior can be tested without a Next.js server.
 */
export interface DomestiqueApp {
  /**
   * `/mcp`, any method. Authenticates with `MCP_AUTH_TOKEN` (the owner) or,
   * once sign-in is enabled, an OAuth access token; then checks the Origin
   * and serves the stateless MCP handler with that athlete's tools.
   */
  mcp(req: Request): Promise<Response>;
  /** `POST /webhooks/whoop`; 404 when Whoop isn't configured. */
  whoopWebhook(req: Request): Promise<Response>;
  /** `POST /webhooks/intervals`; 404 until `INTERVALS_WEBHOOK_SECRET` is set. */
  intervalsWebhook(req: Request): Promise<Response>;
  /** `/api/auth/*`: Better Auth; 404 until sign-in is enabled. */
  auth(req: Request): Promise<Response>;
  /** `GET /.well-known/oauth-protected-resource[/mcp]` (RFC 9728); 404 until sign-in is enabled. */
  protectedResourceMetadata(req: Request): Promise<Response>;
  /** `GET /.well-known/oauth-authorization-server[/api/auth]` (RFC 8414); 404 until sign-in is enabled. */
  authorizationServerMetadata(req: Request): Promise<Response>;
  /** `GET /.well-known/openid-configuration[/api/auth]`; 404 until sign-in is enabled. */
  openIdConfiguration(req: Request): Promise<Response>;
  /** `GET /health` (no auth). */
  health(): Response;
  /** `GET /privacy` (no auth). */
  privacy(): Response;
  /** `GET /callback`: the Whoop OAuth redirect target for `npm run whoop:auth` (no auth). */
  callback(req: Request): Response;
  /** `GET /api/connect/whoop/start`: send the signed-in athlete to Whoop; 404 without sign-in and Whoop. */
  whoopConnectStart(req: Request): Promise<Response>;
  /** `GET /api/connect/whoop/callback`: Whoop's redirect back; 404 without sign-in and Whoop. */
  whoopConnectCallback(req: Request): Promise<Response>;
  /** The workout analysis queue, when configured. The caller starts its sweep. */
  workoutAnalysisQueue: WorkoutAnalysisQueue | null;
  /** The Whoop → Intervals.icu sync queue, when Whoop is configured. The caller starts its sweep. */
  whoopSyncQueue: WhoopSyncQueue | null;
  /** Sign-in, users and invites; null until `INTERVALS_CLIENT_ID` is set. */
  web: WebServices | null;
  /** Startup work that must finish before serving: database migrations. */
  ready(): Promise<void>;
}

export interface CreateAppOptions {
  /** Database to use instead of opening `DATABASE_PATH` (tests). */
  database?: Database;
}

/**
 * Build the app from environment configuration. Tool registries (and their
 * clients and caches) are built per athlete on first use and kept in a small
 * cache shared by every request.
 */
export function createApp(options: CreateAppOptions = {}): DomestiqueApp {
  const config = getConfig();
  const registries = new RegistryCache<ToolRegistry>({ maxEntries: REGISTRY_CACHE_SIZE, idleMs: REGISTRY_IDLE_MS });

  // --- Sign-in, users, MCP OAuth (only with INTERVALS_CLIENT_ID) ---------
  let web: WebServices | null = null;
  if (config.auth) {
    const db = options.database ?? openDatabaseFile(config.auth.databasePath);
    const ownerAthleteId = normalizeAthleteId(config.intervals.athleteId);
    let directory: UserDirectory | null = null;
    const auth = createAuth({
      baseUrl: config.auth.baseUrl,
      secret: config.auth.secret,
      db,
      intervals: config.auth.intervals,
      ownerAthleteId,
      // A new or changed Intervals.icu token: rebuild that athlete's tools.
      onIntervalsAccountChanged: (athleteId) => {
        if (normalizeAthleteId(athleteId) === ownerAthleteId) {
          registries.invalidate(OWNER_PRINCIPAL_KEY);
          return;
        }
        void directory
          ?.principalForAthlete(athleteId)
          .then((principal) => principal && registries.invalidate(principal.key))
          .catch((error) => logError('Auth', 'Failed to refresh tools after sign-in', error));
      },
    });
    directory = new UserDirectory(db, auth, ownerAthleteId);
    const settings = new UserSettingsStore(db, config.auth.secret);
    const invalidate = (key: string) => registries.invalidate(key);
    const whoopConnect = config.whoop
      ? createWhoopConnect({
          auth,
          directory,
          settings,
          baseUrl: config.auth.baseUrl,
          clientId: config.whoop.clientId,
          clientSecret: config.whoop.clientSecret,
          onChanged: invalidate,
        })
      : null;
    web = { auth, db, directory, settings, whoopConnect, invalidate };
  }
  const mcpResource = config.auth ? mcpResourceUrl(config.auth.baseUrl) : null;
  const resourceClient = web ? oauthProviderResourceClient(web.auth).getActions() : null;

  /** The owner, before or after they've signed in. */
  const ownerPrincipal = async (): Promise<Principal> =>
    web
      ? web.directory.ownerPrincipal()
      : { key: OWNER_PRINCIPAL_KEY, userId: null, athleteId: config.intervals.athleteId, isOwner: true };

  /** A principal by key, or null when that athlete is gone or no longer invited. */
  const principalForKey = async (principalKey: string): Promise<Principal | null> =>
    web
      ? web.directory.principalForKey(principalKey)
      : principalKey === OWNER_PRINCIPAL_KEY
        ? ownerPrincipal()
        : null;

  /** The athlete's saved settings; none for the owner before they've signed in. */
  const settingsFor = async (principal: Principal): Promise<UserSettings> =>
    web && principal.userId
      ? web.settings.get(principal.userId)
      : { trainerroadCalendarUrl: null, analysisRoutine: null };

  /**
   * The tools configuration for an athlete. Intervals.icu uses their OAuth
   * token once they've signed in; until then the owner uses the API key.
   * TrainerRoad and Whoop come from the athlete's settings; the owner falls
   * back to the environment for both. Google is shared, on the owner's key.
   */
  const toolsConfigFor = async (principal: Principal): Promise<ToolsConfig> => {
    const token = web ? await web.directory.intervalsAccessToken(principal.athleteId) : null;
    let intervals: ToolsConfig['intervals'];
    if (token) {
      intervals = { athleteId: principal.athleteId, accessToken: token };
    } else if (principal.isOwner) {
      intervals = config.intervals;
    } else {
      throw new Error(`No Intervals.icu token for athlete ${principal.athleteId}`);
    }
    const settings = await settingsFor(principal);
    const scope = redisScope(principal);

    const calendarUrl = settings.trainerroadCalendarUrl ?? (principal.isOwner ? config.trainerRoad?.calendarUrl : null);
    let whoop: ToolsConfig['whoop'] = null;
    if (config.whoop) {
      // The owner's Whoop is set up from the environment (npm run whoop:auth);
      // anyone else's once they've linked it on the settings page.
      const linked = principal.isOwner || (web && principal.userId ? (await web.settings.whoopUserId(principal.userId)) !== null : false);
      if (linked) whoop = { ...config.whoop, tokenScope: scope };
    }
    return {
      intervals,
      whoop,
      trainerroad: calendarUrl ? { calendarUrl, cacheScope: scope } : null,
      googleWeather: config.googleWeather,
      googleAirQuality: config.googleAirQuality,
      googlePollen: config.googlePollen,
      googleElevation: config.googleElevation,
      googleGeocoding: config.googleGeocoding,
      googleTimezone: config.googleTimezone,
    };
  };

  /** The athlete's analysis routine; the owner falls back to the environment. */
  const routineFor = async (principal: Principal) =>
    (await settingsFor(principal)).analysisRoutine ?? (principal.isOwner ? config.workoutAnalysis : null);

  const registryFor = (principal: Principal): Promise<ToolRegistry> =>
    registries.get(principal.key, async () => {
      const registry = new ToolRegistry(await toolsConfigFor(principal));
      logInfo('Server', `Tool registry created for ${principal.isOwner ? 'the owner' : `athlete ${principal.athleteId}`}`);
      return registry;
    });

  // Stateless MCP handler (2026-07-28 spec: no sessions, no initialize
  // handshake). The factory runs once per request and returns a fresh
  // McpServer with the authenticated athlete's tools; registries and their
  // clients/caches are reused across requests. 2025-era clients that still
  // send `initialize` are served statelessly by the same factory (the SDK's
  // default `legacy: 'stateless'`).
  const mcpHandler = createMcpHandler(
    async (ctx) => {
      const principal = ctx.authInfo?.extra?.principal as Principal | undefined;
      if (!principal) throw new Error('MCP request without an authenticated principal');
      const server = new McpServer({ name: 'domestique', version: '1.0.0' });
      (await registryFor(principal)).registerTools(server);
      return server;
    },
    { onerror: (error) => logError('Server', 'MCP handler error', error) }
  );

  if (isMcpRequestLoggingEnabled()) {
    logInfo('MCP Request', 'Logging enabled (LOG_MCP_REQUESTS=true)');
  }

  /**
   * Authenticate an MCP request: `MCP_AUTH_TOKEN` (as a bearer token or
   * `?token=`) is the owner; any other bearer token must be an access token
   * Domestique issued for `/mcp`, held by an athlete who's still invited.
   */
  const authenticateMcp = async (req: Request): Promise<{ principal: Principal } | { response: Response }> => {
    if (!web || !resourceClient || !mcpResource) {
      const rejected = rejectInvalidToken(req);
      return rejected ? { response: rejected } : { principal: await ownerPrincipal() };
    }

    const bearer = req.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
    const queryToken = new URL(req.url).searchParams.get('token');
    const isLegacyToken = (value: string | null | undefined) =>
      Boolean(value && config.mcpAuthToken && secureCompare(value, config.mcpAuthToken));
    if (isLegacyToken(bearer) || (!bearer && isLegacyToken(queryToken))) {
      return { principal: await ownerPrincipal() };
    }
    if (!bearer && queryToken) {
      return { response: Response.json({ error: 'Invalid authentication token' }, { status: 403 }) };
    }

    let payload;
    try {
      payload = await resourceClient.verifyAccessTokenRequest(req, { verifyOptions: { audience: mcpResource } });
    } catch (error) {
      return { response: challengeResponse(error) };
    }
    const principal = typeof payload.sub === 'string' ? await web.directory.principalForUser(payload.sub) : null;
    if (!principal) {
      return { response: Response.json({ error: 'Access to Domestique has been withdrawn' }, { status: 403 }) };
    }
    return { principal };
  };

  // --- Workout analysis ----------------------------------------------------
  // Each athlete's own routine (the owner's may come from the environment).
  // The queue runs when something can start an analysis: the Whoop webhook
  // with the owner's routine, or the Intervals.icu webhook for anyone.
  const useIntervalsWebhook = Boolean(web && config.intervalsWebhookSecret);
  let workoutAnalysisQueue: WorkoutAnalysisQueue | null = null;
  if ((config.workoutAnalysis && config.whoop) || useIntervalsWebhook) {
    workoutAnalysisQueue = new WorkoutAnalysisQueue({
      resolveTarget: async (principalKey): Promise<AnalysisTarget | null> => {
        const principal = await principalForKey(principalKey);
        if (!principal) return null;
        const routine = await routineFor(principal);
        if (!routine) return null;
        const registry = await registryFor(principal);
        return {
          intervals: registry.getIntervalsClient(),
          whoop: registry.getWhoopClient(),
          routine: new WorkoutAnalysisRoutineClient(routine),
        };
      },
    });
  }

  // --- Whoop ---------------------------------------------------------------
  // Every Whoop event of the owner or of an athlete who linked Whoop is
  // copied into their Intervals.icu custom fields.
  let whoopSyncQueue: WhoopSyncQueue | null = null;
  let whoopWebhookHandler: ((req: Request) => Promise<Response>) | null = null;
  if (config.whoop) {
    const syncQueue = new WhoopSyncQueue({
      resolveTarget: async (principalKey): Promise<WhoopSyncTarget | null> => {
        const principal = await principalForKey(principalKey);
        if (!principal) return null;
        const registry = await registryFor(principal);
        const whoop = registry.getWhoopClient();
        return whoop ? { intervals: registry.getIntervalsClient(), whoop } : null;
      },
    });
    whoopSyncQueue = syncQueue;

    const sync = async (payload: WhoopWebhookPayload, principalKey: string) => {
      await syncQueue.enqueue(principalKey, payload.type, payload.id);
      syncQueue.kick();
    };
    const handlers: WhoopEventHandlers = {
      'workout.updated': [sync],
      'workout.deleted': [sync],
      'sleep.updated': [sync],
      'sleep.deleted': [sync],
      'recovery.updated': [sync],
      'recovery.deleted': [sync],
    };
    // The owner's analysis starts from workout.updated until the
    // Intervals.icu webhook takes over.
    const analysisQueue = workoutAnalysisQueue;
    if (analysisQueue && !useIntervalsWebhook) {
      handlers['workout.updated']!.push(async (payload, principalKey) => {
        if (principalKey !== OWNER_PRINCIPAL_KEY) return;
        await analysisQueue.enqueue(payload.id);
        analysisQueue.kick();
      });
    }

    whoopWebhookHandler = createWhoopWebhookHandler({
      resolvePrincipalKey: async (whoopUserId) => {
        if (web) {
          const userId = await web.settings.userForWhoopUser(whoopUserId);
          const principal = userId ? await web.directory.principalForUser(userId) : null;
          if (principal) return principal.key;
        }
        // The owner's Whoop may be linked only through npm run whoop:auth.
        const ownerWhoop = (await registryFor(await ownerPrincipal())).getWhoopClient();
        if (ownerWhoop && (await ownerWhoop.getUserId()) === whoopUserId) return OWNER_PRINCIPAL_KEY;
        return null;
      },
      clientSecret: config.whoop.clientSecret,
      handlers,
    });
  }

  // Intervals.icu webhook receiver: ACTIVITY_UPLOADED starts the analysis.
  let intervalsWebhookHandler: ((req: Request) => Promise<Response>) | null = null;
  if (web && config.intervalsWebhookSecret) {
    const { directory } = web;
    const queue = workoutAnalysisQueue;
    intervalsWebhookHandler = createIntervalsWebhookHandler({
      secret: config.intervalsWebhookSecret,
      onEvent: async (event) => {
        if (event.type !== 'ACTIVITY_UPLOADED') return;
        const activityId = event.activity?.id;
        if (activityId === undefined || activityId === null) return;
        const principal = await directory.principalForAthlete(event.athlete_id);
        if (!principal) {
          logInfo('IntervalsWebhook', `Ignoring athlete ${event.athlete_id}: not signed in or not invited`);
          return;
        }
        if (!queue || !(await routineFor(principal))) return;
        await queue.enqueueActivity(principal.key, String(activityId));
        queue.kick();
      },
    });
  }

  const authServerMetadata = web ? oauthProviderAuthServerMetadata(web.auth) : null;
  const openIdMetadata = web ? oauthProviderOpenIdConfigMetadata(web.auth) : null;

  return {
    async mcp(req) {
      const authenticated = await authenticateMcp(req);
      if ('response' in authenticated) return authenticated.response;
      const rejected = rejectDisallowedOrigin(req, config.mcpAllowedOrigins);
      if (rejected) return rejected;

      try {
        // Optional: log the JSON-RPC request (tool calls, discover, etc.)
        // including any client-supplied `_meta` field. Controlled by LOG_MCP_REQUESTS.
        if (isMcpRequestLoggingEnabled() && req.method === 'POST') {
          logMcpRequest(await req.clone().json().catch(() => undefined));
        }
        // The principal rides along to the server factory in authInfo.
        const authInfo: AuthInfo = {
          token: '',
          clientId: authenticated.principal.key,
          scopes: [],
          extra: { principal: authenticated.principal },
        };
        return await mcpHandler.fetch(req, { authInfo });
      } catch (error) {
        logError('Server', 'Error handling MCP request', error);
        return Response.json({ error: 'Internal server error' }, { status: 500 });
      }
    },

    async whoopWebhook(req) {
      if (!whoopWebhookHandler) return notFound();
      try {
        return await whoopWebhookHandler(req);
      } catch (error) {
        logError('Server', 'Unhandled Whoop webhook error', error);
        return Response.json({ error: 'Internal server error' }, { status: 500 });
      }
    },

    async intervalsWebhook(req) {
      if (!intervalsWebhookHandler) return notFound();
      try {
        return await intervalsWebhookHandler(req);
      } catch (error) {
        logError('Server', 'Unhandled Intervals.icu webhook error', error);
        return Response.json({ error: 'Internal server error' }, { status: 500 });
      }
    },

    async auth(req) {
      if (!web) return notFound();
      return web.auth.handler(req);
    },

    async protectedResourceMetadata() {
      if (!resourceClient || !mcpResource) return notFound();
      const metadata = await resourceClient.getProtectedResourceMetadata({
        resource: mcpResource,
        resource_name: 'Domestique',
        scopes_supported: ['offline_access'],
        bearer_methods_supported: ['header'],
      });
      return Response.json(metadata, { headers: { 'Access-Control-Allow-Origin': '*' } });
    },

    async authorizationServerMetadata(req) {
      return authServerMetadata ? authServerMetadata(req) : notFound();
    },

    async openIdConfiguration(req) {
      return openIdMetadata ? openIdMetadata(req) : notFound();
    },

    health() {
      return Response.json({ status: 'healthy', timestamp: new Date().toISOString() });
    },

    privacy() {
      return new Response(renderPrivacyPage(), { headers: HTML_HEADERS });
    },

    callback(req) {
      return new Response(renderWhoopCallbackPage(new URL(req.url).searchParams), { headers: HTML_HEADERS });
    },

    async whoopConnectStart(req) {
      return web?.whoopConnect ? web.whoopConnect.start(req) : notFound();
    },

    async whoopConnectCallback(req) {
      return web?.whoopConnect ? web.whoopConnect.callback(req) : notFound();
    },

    workoutAnalysisQueue,
    whoopSyncQueue,
    web,

    async ready() {
      if (web) await migrateDatabase(web.db);
    },
  };
}

/**
 * Turn a failed access-token check into its response: Better Auth throws an
 * error carrying the RFC 6750/9728 `WWW-Authenticate` challenge that points
 * clients at the protected resource metadata.
 */
function challengeResponse(error: unknown): Response {
  const e = error as { statusCode?: number; headers?: Record<string, string>; body?: unknown };
  if (typeof e?.statusCode === 'number' && e.headers) {
    return Response.json(e.body ?? { error: 'invalid_token' }, { status: e.statusCode, headers: e.headers });
  }
  logError('Auth', 'Access token verification failed', error);
  return Response.json({ error: 'Internal server error' }, { status: 500 });
}

const APP_KEY = Symbol.for('domestique.app');

/**
 * The process-wide app, created on first use. Kept on `globalThis` so that
 * Next.js, which can load route modules in separate bundles (and reloads them
 * in development), still shares one set of registries, one database and one
 * queue.
 */
export function getApp(): DomestiqueApp {
  const holder = globalThis as unknown as Record<symbol, DomestiqueApp | undefined>;
  holder[APP_KEY] ??= createApp();
  return holder[APP_KEY];
}
