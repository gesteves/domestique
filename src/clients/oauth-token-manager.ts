import { describeFetchError } from './http.js';
import { logDebug, logError, logInfo, logWarn } from '../utils/logger.js';
import {
  acquireTokenLock,
  getAccessToken,
  getRefreshToken,
  getTokenVersion,
  invalidateAccessToken,
  LOCK_TTL_SECONDS,
  releaseTokenLock,
  storeTokens,
  type OAuthTokens,
  type TokenKeys,
} from '../utils/redis.js';

const MAX_RETRY_ATTEMPTS = 3;
const INITIAL_RETRY_DELAY_MS = 1000;
const LOCK_WAIT_INTERVAL_MS = 500;
// Wait at least as long as the refresh lock can be held before giving up on
// another process's refresh.
const MAX_LOCK_WAIT_ATTEMPTS = Math.ceil((LOCK_TTL_SECONDS * 1000) / LOCK_WAIT_INTERVAL_MS);
/** Per-attempt timeout for the OAuth token endpoint. */
export const TOKEN_REFRESH_TIMEOUT_MS = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function generateLockId(): string {
  return `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface OAuthTokenManagerOptions {
  /** Log scope, e.g. `Stride`. */
  service: string;
  /** The account's Redis keys. */
  keys: TokenKeys;
  /** POST a `refresh_token` grant to the service's token endpoint. */
  requestRefresh(refreshToken: string, signal: AbortSignal): Promise<Response>;
  /** The error when the athlete has to connect again. */
  reconnectError(reason: string): Error;
  /** The error when refreshing failed for some other reason. */
  refreshError(attempts: number, cause?: Error): Error;
}

/**
 * An OAuth access token kept fresh in Redis, for services whose tokens
 * belong to one athlete (Stride). The same safeguards as WhoopClient's:
 *
 * - Refreshes are single-flight within a process and take a Redis lock
 *   across processes, so a single-use refresh token is never sent twice.
 * - The refresh token carries a version, so a process waiting on another's
 *   refresh sees when it's done.
 * - Once the service accepts a refresh token, nothing re-sends it: tokens
 *   that can't be saved to Redis stay in memory and are saved on the next
 *   call.
 * - A refresh token the service refuses means the athlete must reconnect.
 */
export class OAuthTokenManager {
  private tokens: { accessToken: string; refreshToken: string; expiresAt: number } = {
    accessToken: '',
    refreshToken: '',
    expiresAt: 0,
  };
  private refreshPromise: Promise<void> | null = null;
  private unpersisted = false;
  private hasRotated = false;

  constructor(private readonly options: OAuthTokenManagerOptions) {}

  /** A valid access token, refreshed when needed. */
  async getAccessToken(): Promise<string> {
    await this.ensureValid();
    return this.tokens.accessToken;
  }

  /** Forget the access token after a 401, so the next call refreshes. */
  async invalidate(): Promise<void> {
    await invalidateAccessToken(this.options.keys);
    this.tokens = { ...this.tokens, expiresAt: 0 };
  }

  private async ensureValid(): Promise<void> {
    if (this.refreshPromise) {
      await this.refreshPromise;
      return;
    }
    const synced = await this.syncFromRedis();
    if (synced.access) return;
    if (this.tokens.accessToken && Date.now() < this.tokens.expiresAt - 5 * 60 * 1000) return;

    if (this.refreshPromise) {
      await this.refreshPromise;
      return;
    }
    this.refreshPromise = this.refreshWithLock().finally(() => {
      this.refreshPromise = null;
    });
    await this.refreshPromise;
  }

  private async syncFromRedis(): Promise<{ access: boolean; refresh: boolean }> {
    if (this.unpersisted) {
      const retry = await storeTokens(this.options.keys, this.current());
      if (!retry.success) return { access: false, refresh: false };
      this.unpersisted = false;
      logInfo(this.options.service, 'Persisted previously unsaved tokens to Redis');
    }
    const [access, refresh] = await Promise.all([
      getAccessToken(this.options.keys),
      getRefreshToken(this.options.keys),
    ]);
    if (!access && !refresh) return { access: false, refresh: false };
    this.tokens = {
      accessToken: access ? access.token : this.tokens.accessToken,
      refreshToken: refresh ? refresh.token : this.tokens.refreshToken,
      expiresAt: access ? access.expiresAt : this.tokens.expiresAt,
    };
    return { access: !!access, refresh: !!refresh };
  }

  private current(): OAuthTokens {
    return { accessToken: this.tokens.accessToken, refreshToken: this.tokens.refreshToken, expiresAt: this.tokens.expiresAt };
  }

  private async refreshWithLock(): Promise<void> {
    const lockId = generateLockId();
    const versionBefore = await getTokenVersion(this.options.keys);
    if (await acquireTokenLock(this.options.keys, lockId)) {
      try {
        await this.performRefresh();
      } finally {
        await releaseTokenLock(this.options.keys, lockId);
      }
      return;
    }
    logDebug(this.options.service, 'Refresh lock held by another process, waiting');
    await this.waitForFreshToken(versionBefore);
  }

  private async waitForFreshToken(versionBefore: number): Promise<void> {
    for (let attempt = 1; attempt <= MAX_LOCK_WAIT_ATTEMPTS; attempt++) {
      await sleep(LOCK_WAIT_INTERVAL_MS);
      if ((await this.syncFromRedis()).access) return;
      if ((await getTokenVersion(this.options.keys)) > versionBefore && (await this.syncFromRedis()).access) return;
    }
    const lockId = generateLockId();
    if (await acquireTokenLock(this.options.keys, lockId)) {
      try {
        await this.performRefresh();
      } finally {
        await releaseTokenLock(this.options.keys, lockId);
      }
      return;
    }
    if ((await this.syncFromRedis()).access) return;
    throw this.options.refreshError(0, new Error('Timeout waiting for token refresh'));
  }

  private async performRefresh(): Promise<void> {
    if ((await this.syncFromRedis()).access) return;

    const stored = this.unpersisted ? null : await getRefreshToken(this.options.keys);
    let refreshToken: string;
    if (this.unpersisted) {
      refreshToken = this.tokens.refreshToken;
    } else if (stored) {
      refreshToken = stored.token;
    } else if (!this.hasRotated) {
      refreshToken = this.tokens.refreshToken;
      if (!refreshToken) throw this.options.reconnectError('no refresh token is saved');
    } else {
      throw this.options.refreshError(0, new Error('Redis refresh token missing after a previous rotation; cannot safely refresh.'));
    }

    // Only failures before the service accepts the refresh token are
    // retried: after a 2xx it's consumed, so nothing may re-send it.
    let lastError: Error | null = null;
    let attempts = 0;
    let ok: Response | null = null;
    let rejected = false;
    for (let attempt = 1; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
      attempts = attempt;
      try {
        const response = await this.options.requestRefresh(refreshToken, AbortSignal.timeout(TOKEN_REFRESH_TIMEOUT_MS));
        if (response.ok) {
          ok = response;
          break;
        }
        const text = await response.text().catch(() => '');
        logWarn(this.options.service, `Token refresh attempt ${attempt} failed with ${response.status}: ${text}`);
        lastError = new Error(`${this.options.service} token refresh failed: ${response.status}`);
        if (response.status === 400 || response.status === 401) {
          // Another process may have used the token just before us.
          if ((await this.syncFromRedis()).access) return;
          rejected = true;
          break;
        }
        if (attempt < MAX_RETRY_ATTEMPTS) {
          await sleep(INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt - 1));
          continue;
        }
      } catch (error) {
        lastError = describeFetchError(error, TOKEN_REFRESH_TIMEOUT_MS) ?? new Error(String(error));
        logWarn(this.options.service, `Token refresh network error on attempt ${attempt}: ${lastError.message}`);
        if (attempt < MAX_RETRY_ATTEMPTS) {
          await sleep(INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt - 1));
          continue;
        }
      }
    }

    if (ok) {
      await this.applyRefresh(ok, refreshToken, attempts);
      return;
    }
    if (rejected) {
      const reconnect = this.options.reconnectError(`${this.options.service} refused the refresh token`);
      logWarn(this.options.service, 'The refresh token was refused; the link needs reconnecting', reconnect);
      throw reconnect;
    }
    const refreshError = this.options.refreshError(attempts, lastError ?? undefined);
    logError(this.options.service, `Token refresh failed after ${attempts} attempt(s)`, refreshError);
    throw refreshError;
  }

  /** Handle a 2xx from the token endpoint; the refresh token sent is now consumed. */
  private async applyRefresh(response: Response, sent: string, attempts: number): Promise<void> {
    let data: { access_token?: string; refresh_token?: string; expires_in?: number };
    try {
      data = (await response.json()) as typeof data;
    } catch (error) {
      const refreshError = this.options.refreshError(attempts, error instanceof Error ? error : new Error(String(error)));
      logError(this.options.service, 'Token refresh succeeded but the response could not be parsed', refreshError);
      throw refreshError;
    }
    if (!data.access_token || typeof data.expires_in !== 'number') {
      const refreshError = this.options.refreshError(attempts, new Error('Token response is missing access_token or expires_in'));
      logError(this.options.service, 'Token refresh returned an incomplete response', refreshError);
      throw refreshError;
    }
    this.tokens = {
      accessToken: data.access_token,
      // A service that doesn't rotate refresh tokens leaves it out.
      refreshToken: data.refresh_token ?? sent,
      expiresAt: Date.now() + data.expires_in * 1000,
    };
    this.hasRotated = true;
    const stored = await storeTokens(this.options.keys, this.current());
    this.unpersisted = !stored.success;
    if (this.unpersisted) {
      logError(this.options.service, 'Refreshed tokens could not be saved to Redis; using them from memory and retrying the save');
    }
  }
}
