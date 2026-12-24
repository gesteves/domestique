import { createClient, RedisClientType } from 'redis';
import { logDebug, logInfo, logError, logWarn } from './logger.js';

/** How long a caller waits for Redis to be ready before giving up. */
const READY_WAIT_MS = 2000;
/** How long one connection attempt may take. */
const CONNECT_TIMEOUT_MS = 5000;
/** Longest pause between reconnection attempts. */
const MAX_RECONNECT_DELAY_MS = 5000;

/**
 * One client per process, on `globalThis`: Next.js compiles this module into
 * the startup bundle and, separately, into the route and page bundles, and a
 * module-level variable gave each of them its own connection.
 */
const REDIS_KEY = Symbol.for('domestique.redis');
const holder = globalThis as unknown as Record<symbol, RedisClientType | null | undefined>;

/**
 * Get the Redis client, connecting on first use.
 * Returns null if REDIS_URL is not configured, and throws when Redis isn't
 * ready within {@link READY_WAIT_MS}.
 *
 * The client keeps reconnecting in the background for as long as the
 * process runs, and commands sent while it's down fail at once instead of
 * queueing (`disableOfflineQueue`). Without that, node-redis retries forever
 * and holds every command until Redis comes back, so callers' "Redis is
 * unavailable" handling never ran: webhooks, token reads and pages hung.
 */
export async function getRedisClient(): Promise<RedisClientType | null> {
  const redisUrl = process.env.REDIS_URL;

  if (!redisUrl) {
    return null;
  }

  const client = (holder[REDIS_KEY] ??= createRedisClient(redisUrl));
  if (client.isReady) return client;
  if (await waitUntilReady(client, READY_WAIT_MS)) return client;
  throw new Error(`Redis is unavailable (not ready after ${READY_WAIT_MS} ms)`);
}

function createRedisClient(url: string): RedisClientType {
  const client = createClient({
    url,
    disableOfflineQueue: true,
    socket: {
      connectTimeout: CONNECT_TIMEOUT_MS,
      // Keep trying for as long as the process runs, backing off to 5 s.
      reconnectStrategy: (retries) => Math.min(100 * 2 ** retries, MAX_RECONNECT_DELAY_MS),
    },
  }) as RedisClientType;

  // The client retries the connection on its own and emits an error for
  // each try: report the first of an outage, and only log the rest.
  let reported = false;
  client.on('error', (err) => {
    if (reported) {
      logWarn('Redis', 'Client error', err);
      return;
    }
    reported = true;
    logError('Redis', 'Client error', err);
  });
  client.on('ready', () => {
    reported = false;
  });
  client.on('connect', () => {
    logInfo('Redis', 'Connected');
  });

  // Resolves on the first successful connection; later outages are handled
  // by the reconnect strategy. The error event above reports failures.
  client.connect().catch((error) => logWarn('Redis', 'Connecting failed', error));
  return client;
}

/** Whether the client becomes ready within `ms`. */
function waitUntilReady(client: RedisClientType, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const onReady = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      client.off('ready', onReady);
      resolve(client.isReady);
    }, ms);
    client.once('ready', onReady);
  });
}

/**
 * Check if Redis is available
 */
export async function isRedisAvailable(): Promise<boolean> {
  try {
    const client = await getRedisClient();
    return client !== null && client.isReady;
  } catch {
    return false;
  }
}

/**
 * Store a value in Redis with optional TTL
 */
export async function redisSet(
  key: string,
  value: string,
  ttlSeconds?: number
): Promise<boolean> {
  try {
    const client = await getRedisClient();
    if (!client) return false;

    if (ttlSeconds) {
      await client.setEx(key, ttlSeconds, value);
    } else {
      await client.set(key, value);
    }
    return true;
  } catch (error) {
    logError('Redis', 'SET error', error);
    return false;
  }
}

/**
 * Get a value from Redis
 */
export async function redisGet(key: string): Promise<string | null> {
  try {
    const client = await getRedisClient();
    if (!client) return null;

    return await client.get(key);
  } catch (error) {
    logError('Redis', 'GET error', error);
    return null;
  }
}

/**
 * Delete a key from Redis
 */
export async function redisDel(key: string): Promise<boolean> {
  try {
    const client = await getRedisClient();
    if (!client) return false;

    await client.del(key);
    return true;
  } catch (error) {
    logError('Redis', 'DEL error', error);
    return false;
  }
}

/**
 * Store JSON data in Redis with optional TTL
 */
export async function redisSetJson<T>(
  key: string,
  value: T,
  ttlSeconds?: number
): Promise<boolean> {
  return redisSet(key, JSON.stringify(value), ttlSeconds);
}

/**
 * Get JSON data from Redis
 */
export async function redisGetJson<T>(key: string): Promise<T | null> {
  const value = await redisGet(key);
  if (!value) return null;

  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

/**
 * Close the Redis connection
 */
export async function closeRedis(): Promise<void> {
  const client = holder[REDIS_KEY];
  holder[REDIS_KEY] = null;
  if (!client) return;
  // A client that's still reconnecting has nothing to QUIT: stop it instead.
  if (client.isReady) await client.quit();
  else client.destroy();
}

/**
 * Redis key for one athlete's cached Garmin access token. Without a scope
 * (the owner) it's un-namespaced, matching the other owner keys.
 */
export function garminTokenKey(scope?: string): string {
  return scope ? `garmin:${scope}:access_token` : 'garmin:access_token';
}

// OAuth token helpers (Whoop)
//
// Every helper works on one account's set of keys: its access token, refresh
// token and refresh lock. Each service builds its keys from an optional token
// scope, the athlete the tokens belong to. Without one (the owner), the keys
// are un-namespaced, so the owner's existing Whoop tokens keep working; with
// one, they're `<service>:<scope>:…`, so athletes' tokens and refresh locks
// never mix.

/** Redis keys for one account's OAuth tokens and refresh lock. */
export interface TokenKeys {
  accessToken: string;
  refreshToken: string;
  refreshLock: string;
}

function tokenKeys(service: string, scope?: string): TokenKeys {
  const prefix = scope ? `${service}:${scope}:` : `${service}:`;
  return {
    accessToken: `${prefix}access_token`,
    refreshToken: `${prefix}refresh_token`,
    refreshLock: `${prefix}refresh_lock`,
  };
}

/** Redis keys for one Whoop account's tokens and refresh lock. */
export function whoopTokenKeys(scope?: string): TokenKeys {
  return tokenKeys('whoop', scope);
}

/**
 * Max time to hold the refresh lock before auto-release. Must exceed the
 * worst-case refresh duration (3 attempts × 10 s fetch timeout + 3 s backoff
 * in WhoopClient) so the lock can't expire while a
 * single-use refresh token is in flight and let another process send the
 * same token.
 */
export const LOCK_TTL_SECONDS = 45;

/** Atomic compare-and-delete: only the lock's owner may release it. */
const RELEASE_LOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end`;

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // Unix timestamp
}

export type WhoopTokens = OAuthTokens;

/**
 * Stored refresh token with version tracking to detect concurrent updates
 */
export interface StoredRefreshToken {
  token: string;
  version: number;
  updatedAt: number;
}

/**
 * Attempt to acquire a distributed lock for token refresh.
 * Uses Redis SET NX EX pattern for mutual exclusion.
 * Returns true if lock was acquired, false if already held by another process.
 */
export async function acquireTokenLock(keys: TokenKeys, lockId: string): Promise<boolean> {
  try {
    const client = await getRedisClient();
    if (!client) {
      // No Redis = no distributed locking, allow the refresh
      logDebug('Redis', 'No Redis client, skipping lock acquisition');
      return true;
    }

    // SET key value NX EX ttl - only sets if key doesn't exist
    const result = await client.set(keys.refreshLock, lockId, {
      NX: true, // Only set if not exists
      EX: LOCK_TTL_SECONDS, // Auto-expire after TTL
    });

    const acquired = result === 'OK';
    logDebug('Redis', `Lock acquisition attempt: ${acquired ? 'SUCCESS' : 'FAILED (held by another)'}`);
    return acquired;
  } catch (error) {
    logError('Redis', 'Error acquiring refresh lock', error);
    // On error, allow the refresh to proceed (fail open)
    return true;
  }
}

/**
 * Release the distributed lock for token refresh.
 * Only releases if the lock is held by the given lockId. The check and the
 * delete run atomically in a Lua script, so a lock that expired and was
 * re-acquired by another process between the two steps is never deleted.
 */
export async function releaseTokenLock(keys: TokenKeys, lockId: string): Promise<void> {
  try {
    const client = await getRedisClient();
    if (!client) return;

    const released = await client.eval(RELEASE_LOCK_SCRIPT, {
      keys: [keys.refreshLock],
      arguments: [lockId],
    });
    if (released === 1) {
      logDebug('Redis', 'Lock released');
    } else {
      logDebug('Redis', 'Lock not released (not owner or already expired)');
    }
  } catch (error) {
    logError('Redis', 'Error releasing refresh lock', error);
  }
}

/** Whoop's refresh lock; see {@link acquireTokenLock}. */
export async function acquireRefreshLock(lockId: string, scope?: string): Promise<boolean> {
  return acquireTokenLock(whoopTokenKeys(scope), lockId);
}

/** Whoop's refresh lock; see {@link releaseTokenLock}. */
export async function releaseRefreshLock(lockId: string, scope?: string): Promise<void> {
  return releaseTokenLock(whoopTokenKeys(scope), lockId);
}

/**
 * Store OAuth tokens in Redis.
 * Access token is cached until 5 minutes before expiry
 * Refresh token is stored with version tracking for concurrent update detection
 */
export async function storeTokens(
  keys: TokenKeys,
  tokens: OAuthTokens
): Promise<{ success: boolean; version: number }> {
  // Never throws: callers treat a failed store as { success: false }. A throw
  // here (e.g. Redis connection failure) used to escape into the caller's
  // retry loop and re-send an already-consumed refresh token.
  let client: RedisClientType | null;
  try {
    client = await getRedisClient();
  } catch (error) {
    logError('Redis', 'Error connecting to store OAuth tokens', error);
    return { success: false, version: 0 };
  }
  if (!client) return { success: false, version: 0 };

  // Validate tokens
  if (!tokens.accessToken || typeof tokens.accessToken !== 'string') {
    logError('Redis', `Invalid access token: ${typeof tokens.accessToken}`);
    return { success: false, version: 0 };
  }
  if (!tokens.refreshToken || typeof tokens.refreshToken !== 'string') {
    logError('Redis', `Invalid refresh token: ${typeof tokens.refreshToken}`);
    return { success: false, version: 0 };
  }

  try {
    // Get current version to increment
    const currentData = await redisGetJson<StoredRefreshToken>(keys.refreshToken);
    const newVersion = (currentData?.version ?? 0) + 1;

    // Calculate TTL for access token (expire 5 minutes early for safety)
    const accessTtl = Math.max(0, Math.floor((tokens.expiresAt - Date.now()) / 1000) - 300);

    // Store access token with TTL
    if (accessTtl > 0) {
      await client.setEx(
        keys.accessToken,
        accessTtl,
        JSON.stringify({
          token: tokens.accessToken,
          expiresAt: tokens.expiresAt,
        })
      );
    }

    // Store refresh token with version tracking
    const storedRefreshToken: StoredRefreshToken = {
      token: tokens.refreshToken,
      version: newVersion,
      updatedAt: Date.now(),
    };
    await client.set(
      keys.refreshToken,
      JSON.stringify(storedRefreshToken)
    );

    logDebug('Redis', `Stored tokens with version ${newVersion}`);
    return { success: true, version: newVersion };
  } catch (error) {
    logError('Redis', 'Error storing OAuth tokens', error);
    return { success: false, version: 0 };
  }
}

/**
 * Read a token's stored value.
 * @throws when Redis can't be read, so an outage isn't taken for a lost link.
 */
async function readToken(key: string): Promise<string | null> {
  const client = await getRedisClient();
  return client ? client.get(key) : null;
}

function parseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

/**
 * The cached access token, if it's still valid for 5 more minutes.
 * @throws when Redis can't be read.
 */
export async function getAccessToken(keys: TokenKeys): Promise<{ token: string; expiresAt: number } | null> {
  const data = parseJson<{ token: string; expiresAt: number }>(await readToken(keys.accessToken));
  if (!data) return null;

  // Double-check expiry (should already be expired in Redis, but be safe)
  if (Date.now() > data.expiresAt - 300000) {
    return null;
  }

  return data;
}

/**
 * The stored refresh token with its version.
 * @throws when Redis can't be read.
 */
export async function getRefreshToken(keys: TokenKeys): Promise<StoredRefreshToken | null> {
  const value = await readToken(keys.refreshToken);
  const data = parseJson<StoredRefreshToken>(value);
  if (data) return data;
  // A plain string is the legacy Whoop format: version 0.
  return value && !value.startsWith('{') ? { token: value, version: 0, updatedAt: 0 } : null;
}

/**
 * Forget the cached access token after a 401, to force a refresh. With
 * `refused`, only if it's still that one: a parallel request may have
 * refreshed it since.
 */
export async function invalidateAccessToken(keys: TokenKeys, refused?: string): Promise<boolean> {
  try {
    const client = await getRedisClient();
    if (!client) return false;

    if (refused !== undefined) {
      const stored = parseJson<{ token: string }>(await client.get(keys.accessToken));
      if (stored && stored.token !== refused) return false;
    }
    await client.del(keys.accessToken);
    logDebug('Redis', 'Access token invalidated');
    return true;
  } catch (error) {
    logError('Redis', 'Error invalidating access token', error);
    return false;
  }
}

/**
 * Forget an account's tokens (after it's disconnected).
 */
export async function deleteTokens(keys: TokenKeys): Promise<void> {
  const client = await getRedisClient();
  if (!client) return;
  await client.del([keys.accessToken, keys.refreshToken]);
}

/**
 * The current version of the stored refresh token.
 * Used to detect if another process has updated the token.
 */
export async function getTokenVersion(keys: TokenKeys): Promise<number> {
  const data = await getRefreshToken(keys);
  return data?.version ?? 0;
}

// Whoop wrappers, kept by name for WhoopClient and its tests.

/** Store Whoop tokens; see {@link storeTokens}. */
export async function storeWhoopTokens(
  tokens: WhoopTokens,
  scope?: string
): Promise<{ success: boolean; version: number }> {
  return storeTokens(whoopTokenKeys(scope), tokens);
}

/** The cached Whoop access token; see {@link getAccessToken}. */
export async function getWhoopAccessToken(scope?: string): Promise<{ token: string; expiresAt: number } | null> {
  return getAccessToken(whoopTokenKeys(scope));
}

/** The stored Whoop refresh token; see {@link getRefreshToken}. */
export async function getWhoopRefreshToken(scope?: string): Promise<StoredRefreshToken | null> {
  return getRefreshToken(whoopTokenKeys(scope));
}

/** Invalidate the cached Whoop access token; see {@link invalidateAccessToken}. */
export async function invalidateWhoopAccessToken(scope?: string, refused?: string): Promise<boolean> {
  return invalidateAccessToken(whoopTokenKeys(scope), refused);
}

/** Forget a Whoop account's tokens; see {@link deleteTokens}. */
export async function deleteWhoopTokens(scope?: string): Promise<void> {
  return deleteTokens(whoopTokenKeys(scope));
}

/** The Whoop refresh token's version; see {@link getTokenVersion}. */
export async function getRefreshTokenVersion(scope?: string): Promise<number> {
  return getTokenVersion(whoopTokenKeys(scope));
}
