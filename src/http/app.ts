import { createMcpHandler, McpServer, type AuthInfo } from '@modelcontextprotocol/server';
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from '@better-auth/oauth-provider';
import { oauthProviderResourceClient } from '@better-auth/oauth-provider/resource-client';
import { getConfig, rejectDisallowedOrigin, rejectInvalidToken } from '../auth/middleware.js';
import { createAuth, mcpResourceUrl, type Auth } from '../auth/better-auth.js';
import { normalizeAthleteId } from '../auth/allowlist.js';
import { migrateDatabase, openDatabaseFile, type Database } from '../db/index.js';
import { ToolRegistry, type ToolsConfig } from '../tools/index.js';
import { publicMcpUrl, registerViewResources } from '../tools/views.js';
import { RegistryCache } from '../users/registry-cache.js';
import { UserDirectory, redisScope, type Principal } from '../users/directory.js';
import { ConnectedApps } from '../users/connected-apps.js';
import { UserSettingsStore } from '../users/settings.js';
import { DEFAULT_ROUTINE_SPORTS, RoutineStore, type ActiveRoutine, type RoutineTrigger } from '../users/routines.js';
import { RoutineManager } from '../users/routine-manager.js';
import type { WhoopClient } from '../clients/whoop.js';
import { createWhoopConnect, type WhoopConnect } from './whoop-connect.js';
import { stampPlanIntervals } from '../utils/stride-plan.js';
import { createStrideConnect, type StrideConnect } from './stride-connect.js';
import { logMcpRequest, isMcpRequestLoggingEnabled } from '../utils/request-logger.js';
import { logInfo, logError, logWarn } from '../utils/logger.js';
import { createWhoopWebhookHandler, type WhoopEventHandlers, type WhoopWebhookPayload } from '../webhooks/whoop.js';
import { createIntervalsWebhookHandler } from '../webhooks/intervals.js';
import {
  OWNER_PRINCIPAL_KEY,
  RoutineQueue,
  type RoutineTarget,
  type WhoopDailyKind,
} from '../webhooks/routine-queue.js';
import { RoutineClient } from '../clients/routine.js';
import { WhoopSyncQueue } from '../webhooks/whoop-sync-queue.js';
import { ALL_NAMES_ID, StrideSyncQueue, THRESHOLDS_ID } from '../webhooks/stride-sync-queue.js';
import { createStrideWebhookHandler, strideWebhookChallenge, type StrideEventHandler } from '../webhooks/stride.js';
import type { WhoopSyncTarget } from '../webhooks/whoop-intervals-sync.js';
import { renderWhoopCallbackPage } from './callback-page.js';

const HTML_HEADERS = { 'Content-Type': 'text/html; charset=utf-8' };
const notFound = () => Response.json({ error: 'Not found' }, { status: 404 });

/** Tool registries are kept for this many athletes at once... */
const REGISTRY_CACHE_SIZE = 20;
/** ...and dropped after sitting unused this long. */
const REGISTRY_IDLE_MS = 15 * 60 * 1000;

/**
 * The signed-in web app, in sign-in mode. The pages under `src/app/` use it
 * for sessions, users, invites and settings.
 */
export interface WebServices {
  auth: Auth;
  db: Database;
  directory: UserDirectory;
  settings: UserSettingsStore;
  /** Each athlete's Claude Code routines (tasks, on the settings page). */
  routines: RoutineStore;
  /** The MCP clients each athlete has connected through OAuth. */
  apps: ConnectedApps;
  /** Linking Whoop from the settings page; null without `WHOOP_CLIENT_ID`. */
  whoopConnect: WhoopConnect | null;
  /** Linking Stride from the settings page; null without `STRIDE_CLIENT_ID`. */
  strideConnect: StrideConnect | null;
  /** Drop a principal's cached tool registry after their token or settings change. */
  invalidate(principalKey: string): void;
  /** The athlete's Whoop client, from their cached tools; null when they haven't linked Whoop. */
  whoopFor(principal: Principal): Promise<WhoopClient | null>;
  /** Queue renames of the athlete's planned Stride sessions, after they turn renaming on. */
  renameStrideSessions(principal: Principal): Promise<void>;
}

/** What `Mode.web` builds; `createApp` adds what needs the shared registries and queues. */
type ModeWebServices = Omit<WebServices, 'whoopFor' | 'renameStrideSessions'>;

/** The owner in single-user mode: there's no sign-in, so no user ID. */
interface SingleUserOwner {
  key: typeof OWNER_PRINCIPAL_KEY;
  userId: null;
  athleteId: string;
  isOwner: true;
}

/** Who a request or webhook acts for: a signed-in athlete, or the single-user owner. */
type Athlete = Principal | SingleUserOwner;

/** A routine of an athlete, with its fire URL and token; the single-user env routine has no ID. */
type AthleteRoutine = Omit<ActiveRoutine, 'id' | 'paused' | 'tokenUnreadable' | 'needsSetup'> & { id: string | null };

/**
 * Everything the HTTP routes serve, as web-standard `Request` → `Response`
 * handlers. The Next.js route handlers under `src/app/` delegate here, so the
 * behavior can be tested without a Next.js server.
 */
export interface DomestiqueApp {
  /**
   * `/mcp`, any method. Authenticates with an OAuth access token Domestique
   * issued (sign-in mode) or `MCP_AUTH_TOKEN` (single-user mode), then checks
   * the Origin and serves the stateless MCP handler with that athlete's tools.
   */
  mcp(req: Request): Promise<Response>;
  /** `POST /webhooks/whoop`; 404 when Whoop isn't configured. */
  whoopWebhook(req: Request): Promise<Response>;
  /** `POST /webhooks/intervals`; 404 until `INTERVALS_WEBHOOK_SECRET` is set. */
  intervalsWebhook(req: Request): Promise<Response>;
  /**
   * `GET /webhooks/stride` (the subscription check) and `POST` (events; 404
   * until `STRIDE_WEBHOOK_SECRET` is set). 404 in single-user mode or without Stride.
   */
  strideWebhook(req: Request): Promise<Response>;
  /** `/api/auth/*`: Better Auth; 404 in single-user mode. */
  auth(req: Request): Promise<Response>;
  /** `GET /.well-known/oauth-protected-resource[/mcp]` (RFC 9728); 404 in single-user mode. */
  protectedResourceMetadata(req: Request): Promise<Response>;
  /** `GET /.well-known/oauth-authorization-server[/api/auth]` (RFC 8414); 404 in single-user mode. */
  authorizationServerMetadata(req: Request): Promise<Response>;
  /** `GET /.well-known/openid-configuration[/api/auth]`; 404 in single-user mode. */
  openIdConfiguration(req: Request): Promise<Response>;
  /** `GET /health` (no auth). */
  health(): Response;
  /** `GET /callback`: the Whoop redirect target for `npm run whoop:auth`; 404 in sign-in mode. */
  callback(req: Request): Response;
  /** `GET /api/connect/whoop/start`: send the signed-in athlete to Whoop; 404 in single-user mode or without Whoop. */
  whoopConnectStart(req: Request): Promise<Response>;
  /** `GET /api/connect/whoop/callback`: Whoop's redirect back; 404 in single-user mode or without Whoop. */
  whoopConnectCallback(req: Request): Promise<Response>;
  /** `GET /api/connect/stride/start`: send the signed-in athlete to Stride; 404 in single-user mode or without Stride. */
  strideConnectStart(req: Request): Promise<Response>;
  /** `GET /api/connect/stride/callback`: Stride's redirect back; 404 in single-user mode or without Stride. */
  strideConnectCallback(req: Request): Promise<Response>;
  /**
   * The routine queue, when something can start a routine: in sign-in mode,
   * `INTERVALS_WEBHOOK_SECRET` or Whoop; in single-user mode, Whoop and the
   * env routine. The caller starts its sweep.
   */
  routineQueue: RoutineQueue | null;
  /** The Whoop → Intervals.icu sync queue, when Whoop is configured. The caller starts its sweep. */
  whoopSyncQueue: WhoopSyncQueue | null;
  /** The Stride ⇄ Intervals.icu sync queue, in sign-in mode with Stride. The caller starts its sweep. */
  strideSyncQueue: StrideSyncQueue | null;
  /** Sign-in, users, invites and settings; null in single-user mode. */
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

  // Set once the Stride sync queue exists, which needs the mode first.
  const strideHooks: StrideHooks = { connected: null };
  const mode = config.auth
    ? signInMode(config, config.auth, options, registries, strideHooks)
    : singleUserMode(config, config.single!);

  const registryFor = (athlete: Athlete): Promise<ToolRegistry> =>
    registries.get(athlete.key, async () => {
      const registry = new ToolRegistry({
        ...(await mode.toolsConfigFor(athlete)),
        googleWeather: config.googleWeather,
        googleAirQuality: config.googleAirQuality,
        googlePollen: config.googlePollen,
        googleElevation: config.googleElevation,
        googleGeocoding: config.googleGeocoding,
        googleTimezone: config.googleTimezone,
      });
      logInfo('Server', `Tool registry created for ${athlete.isOwner ? 'the owner' : `athlete ${athlete.athleteId}`}`);
      return registry;
    });

  const web: WebServices | null = mode.web
    ? {
        ...mode.web,
        whoopFor: async (principal) => (await registryFor(principal)).getWhoopClient(),
        renameStrideSessions: async (principal) => {
          if (!strideSyncQueue) return;
          await strideSyncQueue.enqueue(principal.key, 'names', ALL_NAMES_ID);
          strideSyncQueue.kick();
        },
      }
    : null;

  // Stateless MCP handler (2026-07-28 spec: no sessions, no initialize
  // handshake). The factory runs once per request and returns a fresh
  // McpServer with the authenticated athlete's tools; registries and their
  // clients/caches are reused across requests. 2025-era clients that still
  // send `initialize` are served statelessly by the same factory (the SDK's
  // default `legacy: 'stateless'`).
  const mcpHandler = createMcpHandler(
    async (ctx) => {
      const athlete = ctx.authInfo?.extra?.athlete as Athlete | undefined;
      if (!athlete) throw new Error('MCP request without an authenticated athlete');
      const server = new McpServer({ name: 'domestique', version: '1.0.0' });
      // The views' sandbox origin is derived from the server's URL: the
      // configured one in sign-in mode, else the one the client connected to.
      const serverUrl = config.auth
        ? mcpResourceUrl(config.auth.baseUrl)
        : ctx.requestInfo
          ? publicMcpUrl(ctx.requestInfo)
          : undefined;
      (await registryFor(athlete)).registerTools(server);
      registerViewResources(server, { serverUrl });
      return server;
    },
    { onerror: (error) => logError('Server', 'MCP handler error', error) }
  );

  if (isMcpRequestLoggingEnabled()) {
    logInfo('MCP Request', 'Logging enabled (LOG_MCP_REQUESTS=true)');
  }

  // --- Routines -------------------------------------------------------------
  // Sign-in mode: the Intervals.icu webhook starts each athlete's activity
  // routines, and Whoop's recovery and sleep events their daily ones.
  // Single-user mode: Whoop's workout.updated starts the owner's routine from
  // the environment, since only an OAuth app gets Intervals.icu webhooks.
  const analysisFromWhoop = config.single !== null && config.single.workoutAnalysis !== null && config.whoop !== null;
  let routineQueue: RoutineQueue | null = null;
  if (web ? config.intervalsWebhookSecret || config.whoop : analysisFromWhoop) {
    routineQueue = new RoutineQueue({
      resolveTarget: async (principalKey): Promise<RoutineTarget | null> => {
        const athlete = await mode.athleteForKey(principalKey);
        if (!athlete) return null;
        const routines = await mode.routinesFor(athlete);
        const registry = await registryFor(athlete);
        // Stride only joins in sign-in mode, where Intervals.icu's upload
        // webhook brings the activities whose intervals it sets.
        const stride = web ? registry.getStrideClient() : null;
        if (routines.length === 0 && !stride) return null;
        const intervals = registry.getIntervalsClient();
        return {
          intervals,
          whoop: registry.getWhoopClient(),
          stampPlan: stride ? (activityId) => stampPlanIntervals(intervals, stride, activityId) : null,
          routines: routines.map(({ id, name, trigger, sports, waitForWhoop, quietHours, url, token }) => ({
            id,
            name,
            trigger,
            sports,
            waitForWhoop,
            quietHours,
            client: new RoutineClient({ url, token }),
          })),
        };
      },
      whoopWorkouts: analysisFromWhoop,
    });
  }

  /** Whether the athlete behind a principal key has a routine for a trigger. */
  const hasRoutine = async (principalKey: string, trigger: RoutineTrigger): Promise<boolean> => {
    const athlete = await mode.athleteForKey(principalKey);
    return athlete !== null && (await mode.routinesFor(athlete)).some((r) => r.trigger === trigger);
  };

  // --- Whoop ---------------------------------------------------------------
  // Every Whoop event of an athlete who linked Whoop (on the settings page,
  // or the single-user owner through `npm run whoop:auth`) is copied into
  // their Intervals.icu custom fields.
  let whoopSyncQueue: WhoopSyncQueue | null = null;
  let whoopWebhookHandler: ((req: Request) => Promise<Response>) | null = null;
  if (config.whoop) {
    const syncQueue = new WhoopSyncQueue({
      resolveTarget: async (principalKey): Promise<WhoopSyncTarget | null> => {
        const athlete = await mode.athleteForKey(principalKey);
        if (!athlete) return null;
        const registry = await registryFor(athlete);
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
    const analysisQueue = routineQueue;
    if (analysisQueue && analysisFromWhoop) {
      // Single-user mode: the owner's analysis starts from workout.updated.
      handlers['workout.updated']!.push(async (payload, principalKey) => {
        if (principalKey !== OWNER_PRINCIPAL_KEY) return;
        await analysisQueue.enqueue(payload.id);
        analysisQueue.kick();
      });
    } else if (analysisQueue) {
      // Sign-in mode: an uploaded activity may be waiting for Whoop to score
      // it. Best-effort: the queue checks again on its own anyway.
      handlers['workout.updated']!.push(async (_payload, principalKey) => {
        try {
          await analysisQueue.nudgeAthlete(principalKey);
        } catch (error) {
          logWarn('WhoopWebhook', `Couldn't nudge ${principalKey}'s pending routines`, error);
        }
      });
      // A scored recovery or sleep starts the athlete's daily routines.
      const daily = (kind: WhoopDailyKind) => async (payload: WhoopWebhookPayload, principalKey: string) => {
        if (!(await hasRoutine(principalKey, kind === 'recovery' ? 'whoop_recovery' : 'whoop_sleep'))) return;
        await analysisQueue.enqueueWhoop(principalKey, kind, payload.id);
        analysisQueue.kick();
      };
      handlers['recovery.updated']!.push(daily('recovery'));
      handlers['sleep.updated']!.push(daily('sleep'));
    }

    whoopWebhookHandler = createWhoopWebhookHandler({
      resolvePrincipalKey: (whoopUserId) => mode.whoopPrincipalKey(whoopUserId, registryFor),
      clientSecret: config.whoop.clientSecret,
      handlers,
    });
  }

  // --- Stride --------------------------------------------------------------
  // Sign-in mode: for athletes who connected Stride, RPE and feel and the
  // thresholds are kept in step between Stride and Intervals.icu, from both
  // apps' webhooks, and planned sessions get better names if they asked. Thresholds sync only once Stride's webhook is set up:
  // without it they would only ever go one way.
  let strideSyncQueue: StrideSyncQueue | null = null;
  let syncThresholdsFor: ((principalKey: string) => Promise<void>) | null = null;
  let strideWebhookHandler: ((req: Request) => Promise<Response>) | null = null;
  const strideLinked = async (principal: Principal): Promise<boolean> =>
    web !== null && config.stride !== null && principal.userId !== null && (await web.settings.strideAthleteId(principal.userId)) !== null;
  if (config.stride && web) {
    const { directory, settings } = web;
    const syncQueue = new StrideSyncQueue({
      resolveTarget: async (principalKey) => {
        const athlete = await mode.athleteForKey(principalKey);
        if (!athlete) return null;
        const registry = await registryFor(athlete);
        const stride = registry.getStrideClient();
        return stride ? { intervals: registry.getIntervalsClient(), stride } : null;
      },
    });
    strideSyncQueue = syncQueue;
    if (config.stride.webhookSecret) {
      const enqueueThresholds = async (principalKey: string) => {
        await syncQueue.enqueue(principalKey, 'thresholds', THRESHOLDS_ID);
        syncQueue.kick();
      };
      syncThresholdsFor = enqueueThresholds;
      // The first sync after connecting seeds the thresholds from Stride.
      strideHooks.connected = (principalKey) =>
        void enqueueThresholds(principalKey).catch((error) => logWarn('StrideSync', 'Queuing the threshold sync failed', error));
    }
    const thresholdsFromStride: StrideEventHandler = async (_event, principalKey) => {
      await syncThresholdsFor?.(principalKey);
    };
    const effortFromStride: StrideEventHandler = async (event, principalKey) => {
      if (event.object_type && event.object_type !== 'activity') return;
      await syncQueue.enqueue(principalKey, 'effort_from_stride', event.object_id);
      syncQueue.kick();
    };
    // Athletes who turned renaming on: a new or changed session may need a
    // better name. The sweep decides; this only checks the switch.
    const nameFromStride: StrideEventHandler = async (event, principalKey) => {
      if (event.object_type && event.object_type !== 'activity') return;
      const athlete = await mode.athleteForKey(principalKey);
      if (!athlete?.userId || !(await settings.strideRenameSessions(athlete.userId))) return;
      await syncQueue.enqueue(principalKey, 'name', event.object_id);
      syncQueue.kick();
    };
    strideWebhookHandler = createStrideWebhookHandler({
      secret: config.stride.webhookSecret,
      resolvePrincipalKey: async (strideAthleteId) => {
        const userId = await settings.userForStrideAthlete(strideAthleteId);
        return userId ? ((await directory.principalForUser(userId))?.key ?? null) : null;
      },
      handlers: {
        'activity.created': [effortFromStride, nameFromStride],
        'activity.updated': [effortFromStride, nameFromStride],
        'metric.created': [thresholdsFromStride],
      },
    });
  }

  // Intervals.icu webhook receiver (sign-in mode): ACTIVITY_UPLOADED takes
  // the activity's intervals from its Stride plan and starts the athlete's
  // activity routines; it and ACTIVITY_UPDATED copy RPE and feel to Stride,
  // and SPORT_SETTINGS_UPDATED syncs the thresholds. Other event types are
  // only logged.
  let intervalsWebhookHandler: ((req: Request) => Promise<Response>) | null = null;
  if (config.intervalsWebhookSecret && web) {
    const { directory } = web;
    const queue = routineQueue;
    intervalsWebhookHandler = createIntervalsWebhookHandler({
      secret: config.intervalsWebhookSecret,
      onEvent: async (event) => {
        if (event.type === 'APP_SCOPE_CHANGED') {
          // The athlete changed or removed Domestique's access in
          // Intervals.icu. Drop their cached tools so the next request reads
          // their token afresh; /settings checks the access itself.
          const principal = await directory.principalForAthlete(event.athlete_id);
          if (principal) web.invalidate(principal.key);
          return;
        }
        if (event.type === 'SPORT_SETTINGS_UPDATED') {
          if (!syncThresholdsFor) return;
          const principal = await directory.principalForAthlete(event.athlete_id);
          if (principal && (await strideLinked(principal))) await syncThresholdsFor(principal.key);
          return;
        }
        if (event.type !== 'ACTIVITY_UPLOADED' && event.type !== 'ACTIVITY_UPDATED') return;
        const activityId = event.activity?.id;
        if (activityId === undefined || activityId === null) return;
        const principal = await directory.principalForAthlete(event.athlete_id);
        if (!principal) {
          logInfo('IntervalsWebhook', `Ignoring athlete ${event.athlete_id}: not signed in or not invited`);
          return;
        }
        const withStride = await strideLinked(principal);
        if (withStride && strideSyncQueue) {
          await strideSyncQueue.enqueue(principal.key, 'effort_from_icu', String(activityId));
          strideSyncQueue.kick();
        }
        if (event.type !== 'ACTIVITY_UPLOADED' || !queue) return;
        if (!withStride && !(await hasRoutine(principal.key, 'activity_uploaded'))) return;
        await queue.enqueueActivity(principal.key, String(activityId));
        queue.kick();
      },
    });
  }

  return {
    async mcp(req) {
      const authenticated = await mode.authenticateMcp(req);
      if ('response' in authenticated) return authenticated.response;
      const rejected = rejectDisallowedOrigin(req, config.mcpAllowedOrigins);
      if (rejected) return rejected;

      try {
        // Optional: log the JSON-RPC request (tool calls, discover, etc.)
        // including any client-supplied `_meta` field. Controlled by LOG_MCP_REQUESTS.
        if (isMcpRequestLoggingEnabled() && req.method === 'POST') {
          logMcpRequest(await req.clone().json().catch(() => undefined));
        }
        // The athlete rides along to the server factory in authInfo.
        const authInfo: AuthInfo = {
          token: '',
          clientId: authenticated.athlete.key,
          scopes: [],
          extra: { athlete: authenticated.athlete },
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

    async strideWebhook(req) {
      if (!config.stride || !web) return notFound();
      if (req.method === 'GET') return strideWebhookChallenge(req);
      if (!strideWebhookHandler) return notFound();
      try {
        return await strideWebhookHandler(req);
      } catch (error) {
        logError('Server', 'Unhandled Stride webhook error', error);
        return Response.json({ error: 'Internal server error' }, { status: 500 });
      }
    },

    async auth(req) {
      return web ? web.auth.handler(req) : notFound();
    },

    async protectedResourceMetadata(req) {
      return mode.protectedResourceMetadata ? mode.protectedResourceMetadata(req) : notFound();
    },

    async authorizationServerMetadata(req) {
      return mode.authorizationServerMetadata ? mode.authorizationServerMetadata(req) : notFound();
    },

    async openIdConfiguration(req) {
      return mode.openIdConfiguration ? mode.openIdConfiguration(req) : notFound();
    },

    health() {
      return Response.json({ status: 'healthy', timestamp: new Date().toISOString() });
    },

    callback(req) {
      if (web) return notFound();
      return new Response(renderWhoopCallbackPage(new URL(req.url).searchParams), { headers: HTML_HEADERS });
    },

    async whoopConnectStart(req) {
      return web?.whoopConnect ? web.whoopConnect.start(req) : notFound();
    },

    async whoopConnectCallback(req) {
      return web?.whoopConnect ? web.whoopConnect.callback(req) : notFound();
    },

    async strideConnectStart(req) {
      return web?.strideConnect ? web.strideConnect.start(req) : notFound();
    },

    async strideConnectCallback(req) {
      return web?.strideConnect ? web.strideConnect.callback(req) : notFound();
    },

    routineQueue,
    whoopSyncQueue,
    strideSyncQueue,
    web,

    async ready() {
      if (web) await migrateDatabase(web.db);
    },
  };
}

type Config = ReturnType<typeof getConfig>;
type GoogleKeys = 'googleWeather' | 'googleAirQuality' | 'googlePollen' | 'googleElevation' | 'googleGeocoding' | 'googleTimezone';

/**
 * How the app authenticates and configures athletes. Sign-in mode and
 * single-user mode each provide one; the rest of the app is shared.
 */
/** Callbacks the sign-in mode's pieces make into the app, filled in once it exists. */
interface StrideHooks {
  /** An athlete connected Stride. */
  connected: ((principalKey: string) => void) | null;
}

interface Mode {
  /** Sign-in, users, invites and settings; null in single-user mode. */
  web: ModeWebServices | null;
  /** Who an `/mcp` request acts for, or the response that refuses it. */
  authenticateMcp(req: Request): Promise<{ athlete: Athlete } | { response: Response }>;
  /** An athlete by principal key (queue entries), or null when they're gone. */
  athleteForKey(key: string): Promise<Athlete | null>;
  /** The athlete's tools configuration, without the shared Google keys. */
  toolsConfigFor(athlete: Athlete): Promise<Omit<ToolsConfig, GoogleKeys>>;
  /** The athlete's routines that triggers start (paused ones left out). */
  routinesFor(athlete: Athlete): Promise<AthleteRoutine[]>;
  /** The principal key for a Whoop user, or null for a Whoop user nobody linked. */
  whoopPrincipalKey(whoopUserId: number, registryFor: (athlete: Athlete) => Promise<ToolRegistry>): Promise<string | null>;
  /** OAuth discovery metadata; absent in single-user mode. */
  protectedResourceMetadata?(req: Request): Promise<Response>;
  authorizationServerMetadata?(req: Request): Promise<Response>;
  openIdConfiguration?(req: Request): Promise<Response>;
}

/** A signed-in athlete's principal; the single-user owner has none. */
function requireSignedIn(athlete: Athlete): Principal {
  if (athlete.userId === null) throw new Error('Expected a signed-in athlete');
  return athlete;
}

/**
 * Sign-in mode: every athlete, the owner included, signs in with
 * Intervals.icu. `/mcp` takes only access tokens Domestique issued, and
 * everything else comes from the athlete's own settings. Nothing here reads
 * the single-user environment variables.
 */
function signInMode(
  config: Config,
  authConfig: NonNullable<Config['auth']>,
  options: CreateAppOptions,
  registries: RegistryCache<ToolRegistry>,
  strideHooks: StrideHooks
): Mode {
  const db = options.database ?? openDatabaseFile(authConfig.databasePath);
  const ownerAthleteId = normalizeAthleteId(config.ownerAthleteId);
  let directory: UserDirectory | null = null;
  const auth = createAuth({
    baseUrl: authConfig.baseUrl,
    secret: authConfig.secret,
    db,
    intervals: authConfig.intervals,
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
  const users = directory;
  const settings = new UserSettingsStore(db, authConfig.secret);
  const routines = new RoutineStore(db, authConfig.secret);
  const invalidate = (key: string) => registries.invalidate(key);
  const whoopConnect = config.whoop
    ? createWhoopConnect({
        auth,
        directory,
        settings,
        baseUrl: authConfig.baseUrl,
        clientId: config.whoop.clientId,
        clientSecret: config.whoop.clientSecret,
        onChanged: invalidate,
      })
    : null;
  const strideConnect = config.stride
    ? createStrideConnect({
        auth,
        directory,
        settings,
        baseUrl: authConfig.baseUrl,
        clientId: config.stride.clientId,
        clientSecret: config.stride.clientSecret,
        onChanged: invalidate,
        onConnected: (key) => strideHooks.connected?.(key),
      })
    : null;
  const mcpResource = mcpResourceUrl(authConfig.baseUrl);
  const resourceClient = oauthProviderResourceClient(auth).getActions();
  const authServerMetadata = oauthProviderAuthServerMetadata(auth);
  const openIdMetadata = oauthProviderOpenIdConfigMetadata(auth);

  return {
    web: { auth, db, directory, settings, routines, apps: new ConnectedApps(db), whoopConnect, strideConnect, invalidate },

    /**
     * The bearer token must be an access token Domestique issued for `/mcp`,
     * held by an athlete who's still invited. Anything else, including a
     * `?token=` or `MCP_AUTH_TOKEN`, gets the 401 challenge that starts the
     * OAuth flow.
     */
    async authenticateMcp(req) {
      let payload;
      try {
        payload = await resourceClient.verifyAccessTokenRequest(req, { verifyOptions: { audience: mcpResource } });
      } catch (error) {
        return { response: challengeResponse(error) };
      }
      const principal = typeof payload.sub === 'string' ? await users.principalForUser(payload.sub) : null;
      if (!principal) {
        return { response: Response.json({ error: 'Access to Domestique has been withdrawn' }, { status: 403 }) };
      }
      return { athlete: principal };
    },

    athleteForKey: (key) => users.principalForKey(key),

    /**
     * Intervals.icu uses the athlete's OAuth token; TrainerRoad, Whoop,
     * Stride, and Garmin come from their settings.
     */
    async toolsConfigFor(athlete) {
      const principal = requireSignedIn(athlete);
      const token = await users.intervalsAccessToken(principal.athleteId);
      if (!token) throw new Error(`No Intervals.icu token for athlete ${principal.athleteId}`);
      const saved = await settings.get(principal.userId);
      const scope = redisScope(principal);
      const whoopLinked = config.whoop !== null && (await settings.whoopUserId(principal.userId)) !== null;
      const strideLinked = config.stride !== null && (await settings.strideAthleteId(principal.userId)) !== null;
      return {
        intervals: { athleteId: principal.athleteId, accessToken: token },
        whoop: whoopLinked && config.whoop ? { ...config.whoop, tokenScope: scope } : null,
        stride: strideLinked && config.stride
          ? { oauth: { clientId: config.stride.clientId, clientSecret: config.stride.clientSecret }, tokenScope: scope }
          : null,
        trainerroad: saved.trainerroadCalendarUrl ? { calendarUrl: saved.trainerroadCalendarUrl, cacheScope: scope } : null,
        garmin: saved.garminApiKey ? { apiKey: saved.garminApiKey, tokenScope: scope } : null,
        settings: {
          routines: new RoutineManager({
            routines,
            settings,
            userId: principal.userId,
            uploadsAvailable: Boolean(config.intervalsWebhookSecret),
            whoopAvailable: config.whoop !== null,
          }),
          baseUrl: authConfig.baseUrl,
          intervals: { directory: users, athleteId: principal.athleteId },
          // A new or removed feed changes the athlete's tools: rebuild them.
          trainerRoad: {
            save: async (url) => {
              await settings.setTrainerRoadCalendarUrl(principal.userId, url);
              invalidate(principal.key);
            },
            remove: async () => {
              const had = (await settings.get(principal.userId)).trainerroadCalendarUrl !== null;
              await settings.setTrainerRoadCalendarUrl(principal.userId, null);
              invalidate(principal.key);
              return had;
            },
          },
        },
      };
    },

    /** The active ones: paused tasks and unreadable tokens are skipped. */
    async routinesFor(athlete) {
      return routines.active(requireSignedIn(athlete).userId);
    },

    /** Only through the athletes' Whoop links, the owner's included. */
    async whoopPrincipalKey(whoopUserId) {
      const userId = await settings.userForWhoopUser(whoopUserId);
      const principal = userId ? await users.principalForUser(userId) : null;
      return principal?.key ?? null;
    },

    async protectedResourceMetadata() {
      const metadata = await resourceClient.getProtectedResourceMetadata({
        resource: mcpResource,
        resource_name: 'Domestique',
        scopes_supported: ['offline_access'],
        bearer_methods_supported: ['header'],
      });
      return Response.json(metadata, { headers: { 'Access-Control-Allow-Origin': '*' } });
    },

    authorizationServerMetadata: (req) => authServerMetadata(req),
    openIdConfiguration: (req) => openIdMetadata(req),
  };
}

/**
 * Single-user mode: the owner alone, set up from the environment. `/mcp`
 * takes `MCP_AUTH_TOKEN`, Intervals.icu uses the API key, Whoop uses the
 * tokens from `npm run whoop:auth`, and there's no web app or database.
 */
function singleUserMode(config: Config, single: NonNullable<Config['single']>): Mode {
  const owner: SingleUserOwner = {
    key: OWNER_PRINCIPAL_KEY,
    userId: null,
    athleteId: normalizeAthleteId(config.ownerAthleteId),
    isOwner: true,
  };

  return {
    web: null,

    async authenticateMcp(req) {
      const rejected = rejectInvalidToken(req, single.mcpAuthToken);
      return rejected ? { response: rejected } : { athlete: owner };
    },

    async athleteForKey(key) {
      return key === OWNER_PRINCIPAL_KEY ? owner : null;
    },

    async toolsConfigFor() {
      return {
        intervals: { athleteId: config.ownerAthleteId, apiKey: single.intervalsApiKey },
        // The owner's Whoop tokens live under the original, unscoped keys.
        whoop: config.whoop ? { ...config.whoop } : null,
        // A personal access token: read-only Stride features.
        stride: single.stride ? { accessToken: single.stride.accessToken } : null,
        trainerroad: single.trainerRoad ? { calendarUrl: single.trainerRoad.calendarUrl } : null,
        // The owner's cached Garmin token lives under the original, unscoped key.
        garmin: single.garmin ? { apiKey: single.garmin.apiKey } : null,
      };
    },

    /** The env routine, as the one activity routine it always was. */
    async routinesFor() {
      if (!single.workoutAnalysis) return [];
      return [
        {
          id: null,
          name: 'Workout analysis',
          trigger: 'activity_uploaded',
          sports: [...DEFAULT_ROUTINE_SPORTS],
          // Whoop's workout.updated starts it, once Whoop has scored the workout.
          waitForWhoop: true,
          quietHours: null,
          ...single.workoutAnalysis,
        },
      ];
    },

    /** The owner, when the Whoop user is the one `npm run whoop:auth` linked. */
    async whoopPrincipalKey(whoopUserId, registryFor) {
      const whoop = (await registryFor(owner)).getWhoopClient();
      return whoop && (await whoop.getUserId()) === whoopUserId ? OWNER_PRINCIPAL_KEY : null;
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
