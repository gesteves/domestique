import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock redis module
const mockRedisClient = {
  isOpen: true,
  isReady: true,
  connect: vi.fn().mockResolvedValue(undefined),
  destroy: vi.fn(),
  once: vi.fn(),
  off: vi.fn(),
  quit: vi.fn().mockResolvedValue(undefined),
  get: vi.fn(),
  set: vi.fn(),
  setEx: vi.fn(),
  del: vi.fn(),
  on: vi.fn(),
  // Emulates the atomic compare-and-delete Lua script used by releaseRefreshLock.
  eval: vi.fn(async (_script: string, opts: { keys: string[]; arguments: string[] }) => {
    const current = await mockRedisClient.get(opts.keys[0]);
    if (current === opts.arguments[0]) {
      return mockRedisClient.del(opts.keys[0]);
    }
    return 0;
  }),
};

vi.mock('redis', () => ({
  createClient: vi.fn(() => mockRedisClient),
}));

/** The process-wide client in src/utils/redis.ts, which outlives vi.resetModules(). */
const forgetClient = () => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('domestique.redis')];
};

describe('Redis utilities', () => {
  beforeEach(() => {
    vi.resetModules();
    forgetClient();
    vi.clearAllMocks();
    mockRedisClient.isOpen = true;
    mockRedisClient.isReady = true;
  });

  afterEach(() => {
    delete process.env.REDIS_URL;
  });

  describe('getRedisClient', () => {
    it('shares one client between copies of the module, as Next.js bundles load them', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      const first = await (await import('../../src/utils/redis.js')).getRedisClient();
      vi.resetModules();
      const second = await (await import('../../src/utils/redis.js')).getRedisClient();
      expect(second).toBe(first);
      const { createClient } = await import('redis');
      expect(createClient).toHaveBeenCalledTimes(1);
    });

    it('should return null when REDIS_URL is not set', async () => {
      delete process.env.REDIS_URL;
      const { getRedisClient } = await import('../../src/utils/redis.js');
      const client = await getRedisClient();
      expect(client).toBeNull();
    });

    it('should create and return Redis client when REDIS_URL is set', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      const { getRedisClient } = await import('../../src/utils/redis.js');
      const client = await getRedisClient();
      expect(client).toBeTruthy();
    });
  });

  describe('isRedisAvailable', () => {
    it('should return false when REDIS_URL is not set', async () => {
      delete process.env.REDIS_URL;
      const { isRedisAvailable } = await import('../../src/utils/redis.js');
      const available = await isRedisAvailable();
      expect(available).toBe(false);
    });

    it('should return true when Redis is connected', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.isOpen = true;
      const { isRedisAvailable } = await import('../../src/utils/redis.js');
      const available = await isRedisAvailable();
      expect(available).toBe(true);
    });
  });

  describe('redisSet', () => {
    it('should return false when Redis is not available', async () => {
      delete process.env.REDIS_URL;
      const { redisSet } = await import('../../src/utils/redis.js');
      const result = await redisSet('key', 'value');
      expect(result).toBe(false);
    });

    it('should set value without TTL', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.set.mockResolvedValue('OK');
      const { redisSet } = await import('../../src/utils/redis.js');
      const result = await redisSet('key', 'value');
      expect(result).toBe(true);
      expect(mockRedisClient.set).toHaveBeenCalledWith('key', 'value');
    });

    it('should set value with TTL', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.setEx.mockResolvedValue('OK');
      const { redisSet } = await import('../../src/utils/redis.js');
      const result = await redisSet('key', 'value', 300);
      expect(result).toBe(true);
      expect(mockRedisClient.setEx).toHaveBeenCalledWith('key', 300, 'value');
    });
  });

  describe('redisGet', () => {
    it('should return null when Redis is not available', async () => {
      delete process.env.REDIS_URL;
      const { redisGet } = await import('../../src/utils/redis.js');
      const result = await redisGet('key');
      expect(result).toBeNull();
    });

    it('should return value when exists', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue('value');
      const { redisGet } = await import('../../src/utils/redis.js');
      const result = await redisGet('key');
      expect(result).toBe('value');
    });

    it('should return null when key does not exist', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue(null);
      const { redisGet } = await import('../../src/utils/redis.js');
      const result = await redisGet('nonexistent');
      expect(result).toBeNull();
    });
  });

  describe('redisDel', () => {
    it('should return false when Redis is not available', async () => {
      delete process.env.REDIS_URL;
      const { redisDel } = await import('../../src/utils/redis.js');
      const result = await redisDel('key');
      expect(result).toBe(false);
    });

    it('should delete key', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.del.mockResolvedValue(1);
      const { redisDel } = await import('../../src/utils/redis.js');
      const result = await redisDel('key');
      expect(result).toBe(true);
      expect(mockRedisClient.del).toHaveBeenCalledWith('key');
    });
  });

  describe('redisSetJson / redisGetJson', () => {
    it('should store and retrieve JSON', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      const testData = { name: 'test', value: 123 };
      mockRedisClient.set.mockResolvedValue('OK');
      mockRedisClient.get.mockResolvedValue(JSON.stringify(testData));

      const { redisSetJson, redisGetJson } = await import('../../src/utils/redis.js');

      const setResult = await redisSetJson('json-key', testData);
      expect(setResult).toBe(true);

      const getResult = await redisGetJson<typeof testData>('json-key');
      expect(getResult).toEqual(testData);
    });

    it('should return null for invalid JSON', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue('invalid-json');

      const { redisGetJson } = await import('../../src/utils/redis.js');
      const result = await redisGetJson('json-key');
      expect(result).toBeNull();
    });
  });

  describe('Whoop token helpers', () => {
    it('should store Whoop tokens with version tracking', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.setEx.mockResolvedValue('OK');
      mockRedisClient.set.mockResolvedValue('OK');
      mockRedisClient.get.mockResolvedValue(null); // No existing token

      const { storeWhoopTokens } = await import('../../src/utils/redis.js');
      const result = await storeWhoopTokens({
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        expiresAt: Date.now() + 3600000, // 1 hour from now
      });

      expect(result.success).toBe(true);
      expect(result.version).toBe(1);
      expect(mockRedisClient.setEx).toHaveBeenCalled();
      // Refresh token should be stored as JSON with version
      expect(mockRedisClient.set).toHaveBeenCalledWith(
        'whoop:refresh_token',
        expect.stringContaining('"token":"refresh-token"')
      );
    });

    it('should increment version when storing tokens', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.setEx.mockResolvedValue('OK');
      mockRedisClient.set.mockResolvedValue('OK');
      // Existing token with version 5
      mockRedisClient.get.mockResolvedValue(JSON.stringify({
        token: 'old-token',
        version: 5,
        updatedAt: Date.now() - 1000,
      }));

      const { storeWhoopTokens } = await import('../../src/utils/redis.js');
      const result = await storeWhoopTokens({
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        expiresAt: Date.now() + 3600000,
      });

      expect(result.success).toBe(true);
      expect(result.version).toBe(6);
    });

    it('should return null for access token when not available', async () => {
      delete process.env.REDIS_URL;
      const { getWhoopAccessToken } = await import('../../src/utils/redis.js');
      const result = await getWhoopAccessToken();
      expect(result).toBeNull();
    });

    it('should return access token when cached', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      const expiresAt = Date.now() + 3600000;
      mockRedisClient.get.mockResolvedValue(JSON.stringify({
        token: 'cached-token',
        expiresAt,
      }));

      const { getWhoopAccessToken } = await import('../../src/utils/redis.js');
      const result = await getWhoopAccessToken();

      expect(result).toEqual({
        token: 'cached-token',
        expiresAt,
      });
    });

    it('should return null for expired access token', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue(JSON.stringify({
        token: 'expired-token',
        expiresAt: Date.now() - 1000, // Already expired
      }));

      const { getWhoopAccessToken } = await import('../../src/utils/redis.js');
      const result = await getWhoopAccessToken();

      expect(result).toBeNull();
    });

    it('should return refresh token with version when stored as JSON', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue(JSON.stringify({
        token: 'stored-refresh-token',
        version: 3,
        updatedAt: 1234567890,
      }));

      const { getWhoopRefreshToken } = await import('../../src/utils/redis.js');
      const result = await getWhoopRefreshToken();

      expect(result).toEqual({
        token: 'stored-refresh-token',
        version: 3,
        updatedAt: 1234567890,
      });
    });

    it('should handle legacy plain string refresh token', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue('legacy-plain-token');

      const { getWhoopRefreshToken } = await import('../../src/utils/redis.js');
      const result = await getWhoopRefreshToken();

      expect(result).toEqual({
        token: 'legacy-plain-token',
        version: 0,
        updatedAt: 0,
      });
    });

    it('should invalidate access token', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.del.mockResolvedValue(1);

      const { invalidateWhoopAccessToken } = await import('../../src/utils/redis.js');
      const result = await invalidateWhoopAccessToken();

      expect(result).toBe(true);
      expect(mockRedisClient.del).toHaveBeenCalledWith('whoop:access_token');
    });

    it('keeps a newer access token than the one that was refused', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue(JSON.stringify({ token: 'new', expiresAt: Date.now() + 3600_000 }));
      const { invalidateWhoopAccessToken } = await import('../../src/utils/redis.js');

      expect(await invalidateWhoopAccessToken(undefined, 'old')).toBe(false);
      expect(mockRedisClient.del).not.toHaveBeenCalled();
      expect(await invalidateWhoopAccessToken(undefined, 'new')).toBe(true);
    });

    it('throws when tokens cannot be read, instead of saying there are none', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockRejectedValue(new Error('Redis down'));
      const { getWhoopAccessToken, getWhoopRefreshToken } = await import('../../src/utils/redis.js');

      await expect(getWhoopAccessToken()).rejects.toThrow('Redis down');
      await expect(getWhoopRefreshToken()).rejects.toThrow('Redis down');
      mockRedisClient.get.mockReset();
    });

    it('should get refresh token version', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue(JSON.stringify({
        token: 'token',
        version: 42,
        updatedAt: 1234567890,
      }));

      const { getRefreshTokenVersion } = await import('../../src/utils/redis.js');
      const result = await getRefreshTokenVersion();

      expect(result).toBe(42);
    });

    it('should return 0 for version when no token exists', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue(null);

      const { getRefreshTokenVersion } = await import('../../src/utils/redis.js');
      const result = await getRefreshTokenVersion();

      expect(result).toBe(0);
    });
  });

  describe('Token scopes', () => {
    it("keeps the owner's original keys and namespaces other athletes'", async () => {
      const { whoopTokenKeys } = await import('../../src/utils/redis.js');
      expect(whoopTokenKeys()).toEqual({
        accessToken: 'whoop:access_token',
        refreshToken: 'whoop:refresh_token',
        refreshLock: 'whoop:refresh_lock',
      });
      expect(whoopTokenKeys('user-2')).toEqual({
        accessToken: 'whoop:user-2:access_token',
        refreshToken: 'whoop:user-2:refresh_token',
        refreshLock: 'whoop:user-2:refresh_lock',
      });
    });

    it("stores, reads and locks an athlete's tokens under their scope", async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.setEx.mockResolvedValue('OK');
      mockRedisClient.set.mockResolvedValue('OK');
      mockRedisClient.get.mockResolvedValue(null);
      mockRedisClient.del.mockResolvedValue(1);

      const redis = await import('../../src/utils/redis.js');
      await redis.storeWhoopTokens(
        { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600000 },
        'user-2'
      );
      await redis.getWhoopRefreshToken('user-2');
      await redis.acquireRefreshLock('lock', 'user-2');
      await redis.invalidateWhoopAccessToken('user-2');

      expect(mockRedisClient.setEx).toHaveBeenCalledWith('whoop:user-2:access_token', expect.any(Number), expect.any(String));
      expect(mockRedisClient.set).toHaveBeenCalledWith('whoop:user-2:refresh_token', expect.any(String));
      expect(mockRedisClient.get).toHaveBeenCalledWith('whoop:user-2:refresh_token');
      expect(mockRedisClient.set).toHaveBeenCalledWith('whoop:user-2:refresh_lock', 'lock', { NX: true, EX: 45 });
      expect(mockRedisClient.del).toHaveBeenCalledWith('whoop:user-2:access_token');
      // Nothing touched the owner's keys.
      const touched = [...mockRedisClient.set.mock.calls, ...mockRedisClient.get.mock.calls].map((c) => c[0]);
      expect(touched).not.toContain('whoop:refresh_token');
    });
  });

  describe('Distributed locking', () => {
    it('should acquire lock when not held', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.set.mockResolvedValue('OK');

      const { acquireRefreshLock } = await import('../../src/utils/redis.js');
      const result = await acquireRefreshLock('lock-id-123');

      expect(result).toBe(true);
      expect(mockRedisClient.set).toHaveBeenCalledWith(
        'whoop:refresh_lock',
        'lock-id-123',
        { NX: true, EX: 45 }
      );
    });

    it('should fail to acquire lock when already held', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.set.mockResolvedValue(null); // SET NX returns null when key exists

      const { acquireRefreshLock } = await import('../../src/utils/redis.js');
      const result = await acquireRefreshLock('lock-id-123');

      expect(result).toBe(false);
    });

    it('should release lock when owner', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue('lock-id-123');
      mockRedisClient.del.mockResolvedValue(1);

      const { releaseRefreshLock } = await import('../../src/utils/redis.js');
      await releaseRefreshLock('lock-id-123');

      expect(mockRedisClient.del).toHaveBeenCalledWith('whoop:refresh_lock');
    });

    it('releases the lock atomically via a compare-and-delete script', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue('lock-id-123');
      mockRedisClient.del.mockResolvedValue(1);

      const { releaseRefreshLock } = await import('../../src/utils/redis.js');
      await releaseRefreshLock('lock-id-123');

      expect(mockRedisClient.eval).toHaveBeenCalledWith(
        expect.stringContaining('redis.call("del", KEYS[1])'),
        { keys: ['whoop:refresh_lock'], arguments: ['lock-id-123'] }
      );
    });

    it('storeWhoopTokens returns success:false instead of throwing when Redis is unreachable', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      vi.resetModules();
      forgetClient();
      const { createClient } = await import('redis');
      vi.mocked(createClient).mockImplementationOnce(() => ({
        ...mockRedisClient,
        isOpen: false,
        isReady: false,
        // node-redis keeps retrying, so the first connect never settles.
        connect: vi.fn(() => new Promise(() => {})),
      }) as never);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.useFakeTimers();

      try {
        const { storeWhoopTokens } = await import('../../src/utils/redis.js');
        const stored = storeWhoopTokens({ accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600_000 });
        await vi.advanceTimersByTimeAsync(2000);
        await expect(stored).resolves.toEqual({ success: false, version: 0 });
      } finally {
        vi.useRealTimers();
      }
    });

    it('fails fast instead of hanging while Redis is down', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      vi.resetModules();
      forgetClient();
      const { createClient } = await import('redis');
      vi.mocked(createClient).mockImplementationOnce(() => ({
        ...mockRedisClient,
        isReady: false,
        connect: vi.fn(() => new Promise(() => {})),
      }) as never);
      vi.useFakeTimers();

      try {
        const { getRedisClient } = await import('../../src/utils/redis.js');
        const pending = getRedisClient();
        const settled = expect(pending).rejects.toThrow('Redis is unavailable');
        await vi.advanceTimersByTimeAsync(2000);
        await settled;
        // Commands must not queue while disconnected, and the client must keep reconnecting.
        expect(vi.mocked(createClient).mock.calls.at(-1)?.[0]).toMatchObject({
          disableOfflineQueue: true,
          socket: { reconnectStrategy: expect.any(Function) },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('returns the client once it becomes ready while the caller waits', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      vi.resetModules();
      forgetClient();
      const { createClient } = await import('redis');
      let fireReady: () => void = () => {};
      const client = {
        ...mockRedisClient,
        isReady: false,
        connect: vi.fn(() => new Promise(() => {})),
        once: vi.fn((event: string, cb: () => void) => {
          if (event === 'ready') fireReady = () => { client.isReady = true; cb(); };
        }),
      };
      vi.mocked(createClient).mockImplementationOnce(() => client as never);

      const { getRedisClient } = await import('../../src/utils/redis.js');
      const pending = getRedisClient();
      await Promise.resolve();
      fireReady();
      await expect(pending).resolves.toBe(client);
    });

    it('should not release lock when not owner', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.get.mockResolvedValue('different-lock-id');

      const { releaseRefreshLock } = await import('../../src/utils/redis.js');
      await releaseRefreshLock('lock-id-123');

      expect(mockRedisClient.del).not.toHaveBeenCalled();
    });

    it('should allow lock acquisition when Redis is not available', async () => {
      delete process.env.REDIS_URL;

      const { acquireRefreshLock } = await import('../../src/utils/redis.js');
      const result = await acquireRefreshLock('lock-id-123');

      // Without Redis, we allow the refresh (fail open)
      expect(result).toBe(true);
    });
  });

  describe('closeRedis', () => {
    it('should close the connection', async () => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      mockRedisClient.quit.mockResolvedValue(undefined);

      const { getRedisClient, closeRedis } = await import('../../src/utils/redis.js');

      await getRedisClient();
      await closeRedis();

      expect(mockRedisClient.quit).toHaveBeenCalled();
    });
  });
});
