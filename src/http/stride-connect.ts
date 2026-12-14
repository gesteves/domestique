import type { Auth } from '../auth/better-auth.js';
import { secureCompare } from '../auth/middleware.js';
import {
  buildStrideAuthorizationUrl,
  exchangeStrideCode,
  fetchStrideAthleteId,
  generateOAuthState,
  generatePkce,
} from '../clients/stride-oauth.js';
import { redisScope, type Principal, type UserDirectory } from '../users/directory.js';
import type { UserSettingsStore } from '../users/settings.js';
import { logError, logInfo } from '../utils/logger.js';
import { deleteTokens, storeTokens, strideTokenKeys } from '../utils/redis.js';

const STATE_COOKIE = 'domestique_stride_state';
const COOKIE_PATH = '/api/connect/stride';
const STATE_MAX_AGE_SECONDS = 10 * 60;

/** Where Stride sends the athlete back; register it in the Stride app. */
export function strideConnectRedirectUri(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, '')}${COOKIE_PATH}/callback`;
}

export interface StrideConnectDeps {
  auth: Auth;
  directory: UserDirectory;
  settings: UserSettingsStore;
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** Called after an athlete's Stride link changes, to rebuild their tools. */
  onChanged(principalKey: string): void;
  /** Called after an athlete connects Stride, once their tools are rebuilt. */
  onConnected?(principalKey: string): void;
}

/**
 * Linking a Stride account from the settings page: `start` sends the
 * signed-in athlete to Stride's consent page (OAuth with PKCE), `callback`
 * stores the tokens under that athlete's Redis scope, and `disconnect`
 * forgets them.
 */
export function createStrideConnect(deps: StrideConnectDeps) {
  const redirectUri = strideConnectRedirectUri(deps.baseUrl);
  const secure = deps.baseUrl.startsWith('https://');

  const stateCookie = (value: string, maxAge: number) =>
    `${STATE_COOKIE}=${value}; Path=${COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  const settingsRedirect = (status: string) => {
    const headers = new Headers({ Location: `/settings?stride=${status}` });
    headers.append('Set-Cookie', stateCookie('', 0));
    return new Response(null, { status: 303, headers });
  };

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
      const pkce = generatePkce();
      return new Response(null, {
        status: 303,
        headers: {
          Location: buildStrideAuthorizationUrl(deps.clientId, redirectUri, state, pkce.challenge),
          // The verifier rides along with the state: both are base64url, so
          // a dot separates them.
          'Set-Cookie': stateCookie(`${state}.${pkce.verifier}`, STATE_MAX_AGE_SECONDS),
        },
      });
    },

    async callback(req: Request): Promise<Response> {
      const params = new URL(req.url).searchParams;
      if (params.get('error')) return settingsRedirect('denied');

      const [expected, verifier] = (cookieValue(req, STATE_COOKIE) ?? '').split('.');
      const state = params.get('state');
      const code = params.get('code');
      if (!expected || !verifier || !state || !code || !secureCompare(state, expected)) return settingsRedirect('error');

      const principal = await principalFor(req);
      if (!principal) return new Response(null, { status: 303, headers: { Location: '/login' } });

      try {
        const tokens = await exchangeStrideCode({
          code,
          codeVerifier: verifier,
          clientId: deps.clientId,
          clientSecret: deps.clientSecret,
          redirectUri,
        });
        const strideAthleteId = await fetchStrideAthleteId(tokens.accessToken);
        const linkedTo = await deps.settings.userForStrideAthlete(strideAthleteId);
        if (linkedTo && linkedTo !== principal.userId) return settingsRedirect('in_use');

        // The link first: its unique Stride athlete ID settles a race with
        // another athlete linking the same account before any tokens are written.
        await deps.settings.saveStrideConnection(principal.userId, strideAthleteId);
        const stored = await storeTokens(strideTokenKeys(redisScope(principal)), tokens);
        if (!stored.success) {
          await deps.settings.removeStrideConnection(principal.userId);
          throw new Error('Stride tokens could not be saved to Redis');
        }
        deps.onChanged(principal.key);
        deps.onConnected?.(principal.key);
        logInfo('StrideConnect', `Stride connected for ${principal.isOwner ? 'the owner' : `athlete ${principal.athleteId}`}`);
        return settingsRedirect('connected');
      } catch (error) {
        logError('StrideConnect', 'Connecting Stride failed', error);
        return settingsRedirect('error');
      }
    },

    /**
     * Forget an athlete's Stride link. Stride has no revocation endpoint;
     * the athlete removes Domestique's access in Stride's own settings.
     */
    async disconnect(principal: Principal): Promise<void> {
      await deleteTokens(strideTokenKeys(redisScope(principal)));
      await deps.settings.removeStrideConnection(principal.userId);
      deps.onChanged(principal.key);
    },
  };
}

export type StrideConnect = ReturnType<typeof createStrideConnect>;

/** A cookie's value from the request, or null. */
function cookieValue(req: Request, name: string): string | null {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}
