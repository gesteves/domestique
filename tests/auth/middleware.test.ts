import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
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

  const SIGN_IN_ENV = {
    INTERVALS_ATHLETE_ID: 'i12345',
    INTERVALS_CLIENT_ID: 'cid',
    INTERVALS_CLIENT_SECRET: 'csecret',
    BETTER_AUTH_SECRET: 'auth-secret',
    BETTER_AUTH_URL: 'https://domestique.example',
    DATABASE_PATH: '/data/domestique.db',
  };
  const RETIRED_AND_OPTIONAL = [
    'MCP_AUTH_TOKEN',
    'INTERVALS_API_KEY',
    'WHOOP_CLIENT_ID',
    'WHOOP_CLIENT_SECRET',
    'REDIS_URL',
    'INTERVALS_WEBHOOK_SECRET',
    'TRAINERROAD_CALENDAR_URL',
    'WORKOUT_ANALYSIS_ROUTINE_URL',
    'WORKOUT_ANALYSIS_ROUTINE_TOKEN',
    'PORT',
  ];

  function useEnv(overrides: Record<string, string | undefined> = {}) {
    for (const key of [...Object.keys(SIGN_IN_ENV), ...RETIRED_AND_OPTIONAL]) delete process.env[key];
    Object.assign(process.env, SIGN_IN_ENV);
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  describe('validateEnvironment', () => {
    it('passes with the owner and the sign-in settings', () => {
      useEnv();
      expect(() => validateEnvironment()).not.toThrow();
    });

    it('needs neither MCP_AUTH_TOKEN nor INTERVALS_API_KEY', () => {
      useEnv({ MCP_AUTH_TOKEN: undefined, INTERVALS_API_KEY: undefined });
      expect(() => validateEnvironment()).not.toThrow();
    });

    it('lists every missing sign-in variable', () => {
      useEnv(Object.fromEntries(Object.keys(SIGN_IN_ENV).map((key) => [key, undefined])));
      expect(() => validateEnvironment()).toThrow(
        'Missing required environment variables: INTERVALS_ATHLETE_ID, INTERVALS_CLIENT_ID, INTERVALS_CLIENT_SECRET, BETTER_AUTH_SECRET, BETTER_AUTH_URL, DATABASE_PATH'
      );
    });

    it('fails without the Intervals.icu OAuth app, even with the retired API key', () => {
      useEnv({ INTERVALS_CLIENT_ID: undefined, INTERVALS_API_KEY: 'key', MCP_AUTH_TOKEN: 'token' });
      expect(() => validateEnvironment()).toThrow('Missing required environment variables: INTERVALS_CLIENT_ID');
    });

    it('requires the Whoop secret and Redis once WHOOP_CLIENT_ID is set', () => {
      useEnv({ WHOOP_CLIENT_ID: 'client-id' });
      expect(() => validateEnvironment()).toThrow(
        'Missing required environment variables: WHOOP_CLIENT_SECRET, REDIS_URL'
      );
    });

    it('requires Redis for the Intervals.icu webhook, listing it once', () => {
      useEnv({ INTERVALS_WEBHOOK_SECRET: 'secret', WHOOP_CLIENT_ID: 'client-id', WHOOP_CLIENT_SECRET: 's' });
      expect(() => validateEnvironment()).toThrow('Missing required environment variables: REDIS_URL');
    });
  });

  describe('getConfig', () => {
    it('returns the owner, sign-in settings and defaults', () => {
      useEnv();
      const config = getConfig();

      expect(config.port).toBe(3000);
      expect(config.ownerAthleteId).toBe('i12345');
      expect(config.auth).toEqual({
        baseUrl: 'https://domestique.example',
        secret: 'auth-secret',
        databasePath: '/data/domestique.db',
        intervals: { clientId: 'cid', clientSecret: 'csecret' },
      });
      expect(config.whoop).toBeNull();
      expect(config.intervalsWebhookSecret).toBeNull();
      expect(config).not.toHaveProperty('mcpAuthToken');
      expect(config).not.toHaveProperty('trainerRoad');
      expect(config).not.toHaveProperty('workoutAnalysis');
    });

    it('returns a custom port when set', () => {
      useEnv({ PORT: '8080' });
      expect(getConfig().port).toBe(8080);
    });

    it("returns the Whoop app's credentials, without tokens", () => {
      useEnv({ WHOOP_CLIENT_ID: 'whoop-client', WHOOP_CLIENT_SECRET: 'whoop-secret' });
      expect(getConfig().whoop).toEqual({ clientId: 'whoop-client', clientSecret: 'whoop-secret' });
    });

    it('returns the Intervals.icu webhook secret', () => {
      useEnv({ INTERVALS_WEBHOOK_SECRET: 'hook-secret' });
      expect(getConfig().intervalsWebhookSecret).toBe('hook-secret');
    });
  });
});
