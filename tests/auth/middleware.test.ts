import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  rejectInvalidToken,
  rejectDisallowedOrigin,
  validateEnvironment,
  getConfig,
} from '../../src/auth/middleware.js';

describe('auth/middleware', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('rejectInvalidToken', () => {
    function request(query = '', headers: Record<string, string> = {}) {
      return new Request(`http://localhost/mcp${query}`, { headers });
    }

    async function errorOf(response: Response | undefined) {
      expect(response).toBeDefined();
      return { status: response!.status, body: await response!.json() };
    }

    it('accepts a valid token in the query string', () => {
      process.env.MCP_AUTH_TOKEN = 'valid-secret-token';
      expect(rejectInvalidToken(request('?token=valid-secret-token'))).toBeUndefined();
    });

    it('accepts a valid Bearer token, which takes precedence over the query string', () => {
      process.env.MCP_AUTH_TOKEN = 'valid-secret-token';
      expect(
        rejectInvalidToken(request('?token=wrong', { Authorization: 'Bearer valid-secret-token' }))
      ).toBeUndefined();
    });

    it('should return 401 when token is missing', async () => {
      process.env.MCP_AUTH_TOKEN = 'valid-secret-token';
      expect(await errorOf(rejectInvalidToken(request()))).toEqual({
        status: 401,
        body: { error: 'Authentication token required' },
      });
    });

    it('should return 403 when token is invalid', async () => {
      process.env.MCP_AUTH_TOKEN = 'valid-secret-token';
      expect(await errorOf(rejectInvalidToken(request('?token=wrong-token')))).toEqual({
        status: 403,
        body: { error: 'Invalid authentication token' },
      });
    });

    it('should return 500 when MCP_AUTH_TOKEN is not set', async () => {
      delete process.env.MCP_AUTH_TOKEN;
      expect(await errorOf(rejectInvalidToken(request('?token=some-token')))).toEqual({
        status: 500,
        body: { error: 'Server configuration error' },
      });
    });

    it('rejects tokens of the same or a different length', () => {
      process.env.MCP_AUTH_TOKEN = 'secret';
      expect(rejectInvalidToken(request('?token=secreX'))?.status).toBe(403);
      expect(rejectInvalidToken(request('?token=sec'))?.status).toBe(403);
    });
  });

  describe('rejectDisallowedOrigin', () => {
    const withOrigin = (origin?: string) =>
      new Request('http://localhost/mcp', { headers: origin ? { Origin: origin } : {} });

    it('allows requests without an Origin, from localhost, or from a listed hostname', () => {
      expect(rejectDisallowedOrigin(withOrigin())).toBeUndefined();
      expect(rejectDisallowedOrigin(withOrigin('http://localhost:6274'))).toBeUndefined();
      expect(rejectDisallowedOrigin(withOrigin('https://claude.example'), ['claude.example'])).toBeUndefined();
    });

    it('rejects any other Origin with 403', () => {
      expect(rejectDisallowedOrigin(withOrigin('https://evil.example'), ['claude.example'])?.status).toBe(403);
    });
  });

  describe('validateEnvironment', () => {
    it('should not throw when all required variables are set', () => {
      process.env.MCP_AUTH_TOKEN = 'token';
      process.env.INTERVALS_API_KEY = 'key';
      process.env.INTERVALS_ATHLETE_ID = 'athlete';

      expect(() => validateEnvironment()).not.toThrow();
    });

    it('should throw when MCP_AUTH_TOKEN is missing', () => {
      delete process.env.MCP_AUTH_TOKEN;
      process.env.INTERVALS_API_KEY = 'key';
      process.env.INTERVALS_ATHLETE_ID = 'athlete';

      expect(() => validateEnvironment()).toThrow('Missing required environment variables: MCP_AUTH_TOKEN');
    });

    it('should throw when INTERVALS_API_KEY is missing', () => {
      process.env.MCP_AUTH_TOKEN = 'token';
      delete process.env.INTERVALS_API_KEY;
      process.env.INTERVALS_ATHLETE_ID = 'athlete';

      expect(() => validateEnvironment()).toThrow('Missing required environment variables: INTERVALS_API_KEY');
    });

    it('should throw when INTERVALS_ATHLETE_ID is missing', () => {
      process.env.MCP_AUTH_TOKEN = 'token';
      process.env.INTERVALS_API_KEY = 'key';
      delete process.env.INTERVALS_ATHLETE_ID;

      expect(() => validateEnvironment()).toThrow('Missing required environment variables: INTERVALS_ATHLETE_ID');
    });

    it('should list all missing variables', () => {
      delete process.env.MCP_AUTH_TOKEN;
      delete process.env.INTERVALS_API_KEY;
      delete process.env.INTERVALS_ATHLETE_ID;

      expect(() => validateEnvironment()).toThrow(
        'Missing required environment variables: MCP_AUTH_TOKEN, INTERVALS_API_KEY, INTERVALS_ATHLETE_ID'
      );
    });

    it('should require Whoop refresh token when access token is set', () => {
      process.env.MCP_AUTH_TOKEN = 'token';
      process.env.INTERVALS_API_KEY = 'key';
      process.env.INTERVALS_ATHLETE_ID = 'athlete';
      process.env.WHOOP_CLIENT_ID = 'client-id';
      delete process.env.WHOOP_CLIENT_SECRET;
      delete process.env.REDIS_URL;

      expect(() => validateEnvironment()).toThrow(
        'Missing required environment variables: WHOOP_CLIENT_SECRET, REDIS_URL'
      );
    });

    it('requires the sign-in settings once INTERVALS_CLIENT_ID is set', () => {
      process.env.MCP_AUTH_TOKEN = 'token';
      process.env.INTERVALS_API_KEY = 'key';
      process.env.INTERVALS_ATHLETE_ID = 'athlete';
      process.env.INTERVALS_CLIENT_ID = 'client-id';

      expect(() => validateEnvironment()).toThrow(
        'Missing required environment variables: INTERVALS_CLIENT_SECRET, BETTER_AUTH_SECRET, BETTER_AUTH_URL, DATABASE_PATH'
      );
    });

    it('requires sign-in and Redis for the Intervals.icu webhook', () => {
      process.env.MCP_AUTH_TOKEN = 'token';
      process.env.INTERVALS_API_KEY = 'key';
      process.env.INTERVALS_ATHLETE_ID = 'athlete';
      process.env.INTERVALS_WEBHOOK_SECRET = 'secret';
      delete process.env.INTERVALS_CLIENT_ID;
      delete process.env.REDIS_URL;

      expect(() => validateEnvironment()).toThrow(
        'Missing required environment variables: INTERVALS_CLIENT_ID, REDIS_URL'
      );
    });

    it('should not require Whoop vars when client ID is not set', () => {
      process.env.MCP_AUTH_TOKEN = 'token';
      process.env.INTERVALS_API_KEY = 'key';
      process.env.INTERVALS_ATHLETE_ID = 'athlete';
      delete process.env.WHOOP_CLIENT_ID;

      expect(() => validateEnvironment()).not.toThrow();
    });
  });

  describe('getConfig', () => {
    beforeEach(() => {
      process.env.MCP_AUTH_TOKEN = 'auth-token';
      process.env.INTERVALS_API_KEY = 'intervals-key';
      process.env.INTERVALS_ATHLETE_ID = 'i12345';
    });

    it('should return basic config', () => {
      const config = getConfig();

      expect(config.port).toBe(3000);
      expect(config.mcpAuthToken).toBe('auth-token');
      expect(config.intervals.apiKey).toBe('intervals-key');
      expect(config.intervals.athleteId).toBe('i12345');
    });

    it('should return custom port when set', () => {
      process.env.PORT = '8080';

      const config = getConfig();

      expect(config.port).toBe(8080);
    });

    it('should return Whoop config when client ID is set', () => {
      process.env.WHOOP_CLIENT_ID = 'whoop-client';
      process.env.WHOOP_CLIENT_SECRET = 'whoop-secret';

      const config = getConfig();

      // accessToken and refreshToken are empty - loaded from Redis at runtime
      expect(config.whoop).toEqual({
        accessToken: '',
        refreshToken: '',
        clientId: 'whoop-client',
        clientSecret: 'whoop-secret',
      });
    });

    it('leaves sign-in and the Intervals.icu webhook off without INTERVALS_CLIENT_ID', () => {
      delete process.env.INTERVALS_CLIENT_ID;
      process.env.INTERVALS_WEBHOOK_SECRET = 'secret';

      const config = getConfig();

      expect(config.auth).toBeNull();
      expect(config.intervalsWebhookSecret).toBeNull();
    });

    it('returns the sign-in settings when INTERVALS_CLIENT_ID is set', () => {
      process.env.INTERVALS_CLIENT_ID = 'cid';
      process.env.INTERVALS_CLIENT_SECRET = 'csecret';
      process.env.BETTER_AUTH_SECRET = 'auth-secret';
      process.env.BETTER_AUTH_URL = 'https://domestique.example';
      process.env.DATABASE_PATH = '/data/domestique.db';
      process.env.INTERVALS_WEBHOOK_SECRET = 'hook-secret';

      const config = getConfig();

      expect(config.auth).toEqual({
        baseUrl: 'https://domestique.example',
        secret: 'auth-secret',
        databasePath: '/data/domestique.db',
        intervals: { clientId: 'cid', clientSecret: 'csecret' },
      });
      expect(config.intervalsWebhookSecret).toBe('hook-secret');
    });

    it('should return null for Whoop when client ID is not set', () => {
      delete process.env.WHOOP_CLIENT_ID;

      const config = getConfig();

      expect(config.whoop).toBeNull();
    });

    it('should return TrainerRoad config when set', () => {
      process.env.TRAINERROAD_CALENDAR_URL = 'https://trainerroad.com/calendar/xyz';

      const config = getConfig();

      expect(config.trainerRoad).toEqual({
        calendarUrl: 'https://trainerroad.com/calendar/xyz',
      });
    });

    it('should return null for TrainerRoad when not set', () => {
      delete process.env.TRAINERROAD_CALENDAR_URL;

      const config = getConfig();

      expect(config.trainerRoad).toBeNull();
    });
  });
});
