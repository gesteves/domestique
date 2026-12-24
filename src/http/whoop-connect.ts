import type { Auth } from '../auth/better-auth.js';
import { secureCompare } from '../auth/middleware.js';
import {
  buildWhoopAuthorizationUrl,
  exchangeWhoopCode,
  fetchWhoopUserId,
  generateOAuthState,
} from '../clients/whoop-oauth.js';
import { WhoopClient } from '../clients/whoop.js';
import { redisScope, type Principal, type UserDirectory } from '../users/directory.js';
import type { UserSettingsStore } from '../users/settings.js';
import { logError, logInfo, logWarn } from '../utils/logger.js';
import { deleteWhoopTokens, storeWhoopTokens } from '../utils/redis.js';

const STATE_COOKIE = 'domestique_whoop_state';
const COOKIE_PATH = '/api/connect/whoop';
const STATE_MAX_AGE_SECONDS = 10 * 60;

/** Where Whoop sends the athlete back; register it in the Whoop developer app. */
export function whoopConnectRedirectUri(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, '')}${COOKIE_PATH}/callback`;
}

export interface WhoopConnectDeps {
  auth: Auth;
  directory: UserDirectory;
  settings: UserSettingsStore;
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** Called after an athlete's Whoop link changes, to rebuild their tools. */
  onChanged(principalKey: string): void;
}

/**
 * Linking a Whoop account from the settings page: `start` sends the signed-in
 * athlete to Whoop's consent page, `callback` stores the tokens under that
 * athlete's Redis scope, and `disconnect` revokes and forgets them.
 */
export function createWhoopConnect(deps: WhoopConnectDeps) {
  const redirectUri = whoopConnectRedirectUri(deps.baseUrl);
  const secure = deps.baseUrl.startsWith('https://');

  const settingsRedirect = (status: string, clearState = true) => {
    const headers = new Headers({ Location: `/settings?whoop=${status}` });
    if (clearState) headers.append('Set-Cookie', stateCookie('', 0));
    return new Response(null, { status: 303, headers });
  };

  const stateCookie = (value: string, maxAge: number) =>
    `${STATE_COOKIE}=${value}; Path=${COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  /** The signed-in, still-invited athlete making the request. */
  const principalFor = async (req: Request): Promise<Principal | null> => {
    const session = await deps.auth.api.getSession({ headers: req.headers });
    return session ? deps.directory.principalForUser(session.user.id) : null;
  };

  return {
    redirectUri,

    async start(req: Request): Promise<Response> {
      if (!(await principalFor(req))) return new Response(null, { status: 303, headers: { Location: '/login' } });
      const state = generateOAuthState();
      return new Response(null, {
        status: 303,
        headers: {
          Location: buildWhoopAuthorizationUrl(deps.clientId, redirectUri, state),
          'Set-Cookie': stateCookie(state, STATE_MAX_AGE_SECONDS),
        },
      });
    },

    async callback(req: Request): Promise<Response> {
      const params = new URL(req.url).searchParams;
      if (params.get('error')) return settingsRedirect('denied');

      const expected = cookieValue(req, STATE_COOKIE);
      const state = params.get('state');
      const code = params.get('code');
      if (!expected || !state || !code || !secureCompare(state, expected)) return settingsRedirect('error');

      const principal = await principalFor(req);
      if (!principal) return new Response(null, { status: 303, headers: { Location: '/login' } });

      try {
        const tokens = await exchangeWhoopCode({
          code,
          clientId: deps.clientId,
          clientSecret: deps.clientSecret,
          redirectUri,
        });
        const whoopUserId = await fetchWhoopUserId(tokens.accessToken);
        const linkedTo = await deps.settings.userForWhoopUser(whoopUserId);
        if (linkedTo && linkedTo !== principal.userId) {
          // Just drop the new tokens: revoking them would end the app's
          // access for that Whoop account, the other athlete's link included.
          return settingsRedirect('in_use');
        }
        // The link first: its unique Whoop user ID settles a race with another
        // athlete linking the same account before any tokens are written.
        await deps.settings.saveWhoopConnection(principal.userId, whoopUserId);
        const stored = await storeWhoopTokens(tokens, redisScope(principal));
        if (!stored.success) {
          await deps.settings.removeWhoopConnection(principal.userId);
          throw new Error('Whoop tokens could not be saved to Redis');
        }
        deps.onChanged(principal.key);
        logInfo('WhoopConnect', `Whoop connected for ${principal.isOwner ? 'the owner' : `athlete ${principal.athleteId}`}`);
        return settingsRedirect('connected');
      } catch (error) {
        logError('WhoopConnect', 'Connecting Whoop failed', error);
        return settingsRedirect('error');
      }
    },

    /** Revoke and forget an athlete's Whoop link. It's forgotten even if Whoop can't be reached to revoke it. */
    async disconnect(principal: Principal): Promise<void> {
      const scope = redisScope(principal);
      try {
        const { clientId, clientSecret } = deps;
        await new WhoopClient({ clientId, clientSecret, tokenScope: scope }).revokeAccess();
      } catch (error) {
        logWarn('WhoopConnect', "Couldn't revoke access at Whoop; forgetting the tokens anyway", error);
      }
      await deleteWhoopTokens(scope);
      await deps.settings.removeWhoopConnection(principal.userId);
      deps.onChanged(principal.key);
    },
  };
}

export type WhoopConnect = ReturnType<typeof createWhoopConnect>;

/** A cookie's value from the request, or null. */
function cookieValue(req: Request, name: string): string | null {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}
