import { createClient, RedisClientType } from 'redis';
import { logDebug, logInfo, logError, logWarn } from './logger.js';

let redisClient: RedisClientType | null = null;
let connectionPromise: Promise<RedisClientType> | null = null;

/**
 * Get or create a Redis client connection.
 * Returns null if REDIS_URL is not configured.
 */
export async function getRedisClient(): Promise<RedisClientType | null> {
  const redisUrl = process.env.REDIS_URL;

  if (!redisUrl) {
    return null;
  }

  // Return existing client if connected
  if (redisClient?.isOpen) {
    return redisClient;
  }

  // Return pending connection promise if one exists
  if (connectionPromise) {
    return connectionPromise;
  }

  // Create new connection
  connectionPromise = (async () => {
    try {
      const client = createClient({ url: redisUrl });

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

      await client.connect();
      redisClient = client as RedisClientType;
      return redisClient;
    } catch (error) {
      logError('Redis', 'Failed to connect', error);
      connectionPromise = null;
      throw error;
    }
  })();

  return connectionPromise;
}

/**
 * Check if Redis is available
 */
export async function isRedisAvailable(): Promise<boolean> {
  try {
    const client = await getRedisClient();
    return client !== null && client.isOpen;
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
  if (redisClient?.isOpen) {
    await redisClient.quit();
    redisClient = null;
    connectionPromise = null;
  }
}

/**
 * Redis key for one athlete's cached Garmin access token. Without a scope
 * (the owner) it's un-namespaced, matching the other owner keys.
 */
export function garminTokenKey(scope?: string): string {
  return scope ? `garmin:${scope}:access_token` : 'garmin:access_token';
}

// Whoop token-specific helpers
//
// Every helper takes an optional token scope: the athlete whose Whoop account
// the tokens belong to. Without one (the owner), the keys are the original
// un-namespaced ones, so the owner's existing tokens keep working; with one,
// they're `whoop:<scope>:…`, so athletes' tokens and refresh locks never mix.

/** Redis keys for one Whoop account's tokens and refresh lock. */
export function whoopTokenKeys(scope?: string) {
  const prefix = scope ? `whoop:${scope}:` : 'whoop:';
  return {
    accessToken: `${prefix}access_token`,
    refreshToken: `${prefix}refresh_token`,
    refreshLock: `${prefix}refresh_lock`,
  };
}
/**
 * Max time to hold the refresh lock before auto-release. Must exceed the
 * worst-case refresh duration (3 attempts × 10 s fetch timeout + 3 s backoff
 * in WhoopClient) so the lock can't expire while a single-use refresh token is
 * in flight and let another process send the same token.
 */
export const LOCK_TTL_SECONDS = 45;

/** Atomic compare-and-delete: only the lock's owner may release it. */
const RELEASE_LOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end`;

export interface WhoopTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // Unix timestamp
}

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
export async function acquireRefreshLock(lockId: string, scope?: string): Promise<boolean> {
  try {
    const client = await getRedisClient();
    if (!client) {
      // No Redis = no distributed locking, allow the refresh
      logDebug('Redis', 'No Redis client, skipping lock acquisition');
      return true;
    }

    // SET key value NX EX ttl - only sets if key doesn't exist
    const result = await client.set(whoopTokenKeys(scope).refreshLock, lockId, {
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
export async function releaseRefreshLock(lockId: string, scope?: string): Promise<void> {
  try {
    const client = await getRedisClient();
    if (!client) return;

    const released = await client.eval(RELEASE_LOCK_SCRIPT, {
      keys: [whoopTokenKeys(scope).refreshLock],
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

/**
 * Check if a refresh lock is currently held
 */
export async function isRefreshLockHeld(scope?: string): Promise<boolean> {
  try {
    const client = await getRedisClient();
    if (!client) return false;

    const lockValue = await client.get(whoopTokenKeys(scope).refreshLock);
    return lockValue !== null;
  } catch (error) {
    logError('Redis', 'Error checking refresh lock', error);
    return false;
  }
}

/**
 * Store Whoop tokens in Redis
 * Access token is cached until 5 minutes before expiry
 * Refresh token is stored with version tracking for concurrent update detection
 */
export async function storeWhoopTokens(
  tokens: WhoopTokens,
  scope?: string
): Promise<{ success: boolean; version: number }> {
  const keys = whoopTokenKeys(scope);
  // Never throws: callers treat a failed store as { success: false }. A throw
  // here (e.g. Redis connection failure) used to escape into the caller's
  // retry loop and re-send an already-consumed refresh token.
  let client: RedisClientType | null;
  try {
    client = await getRedisClient();
  } catch (error) {
    logError('Redis', 'Error connecting to store Whoop tokens', error);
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
    logError('Redis', 'Error storing Whoop tokens', error);
    return { success: false, version: 0 };
  }
}

/**
 * Get cached Whoop access token if valid
 */
export async function getWhoopAccessToken(scope?: string): Promise<{ token: string; expiresAt: number } | null> {
  const data = await redisGetJson<{ token: string; expiresAt: number }>(whoopTokenKeys(scope).accessToken);
  if (!data) return null;

  // Double-check expiry (should already be expired in Redis, but be safe)
  if (Date.now() > data.expiresAt - 300000) {
    return null;
  }

  return data;
}

/**
 * Get stored Whoop refresh token with version info
 */
export async function getWhoopRefreshToken(scope?: string): Promise<StoredRefreshToken | null> {
  const key = whoopTokenKeys(scope).refreshToken;
  const data = await redisGetJson<StoredRefreshToken>(key);
  if (!data) {
    // Fallback: try to read as plain string (legacy format)
    const legacyToken = await redisGet(key);
    if (legacyToken && !legacyToken.startsWith('{')) {
      // Plain string token, return with version 0
      return { token: legacyToken, version: 0, updatedAt: 0 };
    }
    return null;
  }
  return data;
}

/**
 * Invalidate the cached Whoop access token.
 * Call this when a 401 is received to force a token refresh on next request.
 */
export async function invalidateWhoopAccessToken(scope?: string): Promise<boolean> {
  try {
    const client = await getRedisClient();
    if (!client) return false;

    await client.del(whoopTokenKeys(scope).accessToken);
    logDebug('Redis', 'Access token invalidated');
    return true;
  } catch (error) {
    logError('Redis', 'Error invalidating access token', error);
    return false;
  }
}

/**
 * Forget a Whoop account's tokens (after it's disconnected).
 */
export async function deleteWhoopTokens(scope?: string): Promise<void> {
  const client = await getRedisClient();
  if (!client) return;
  const keys = whoopTokenKeys(scope);
  await client.del([keys.accessToken, keys.refreshToken]);
}

/**
 * Get the current version of the stored refresh token.
 * Used to detect if another process has updated the token.
 */
export async function getRefreshTokenVersion(scope?: string): Promise<number> {
  const data = await getWhoopRefreshToken(scope);
  return data?.version ?? 0;
}
