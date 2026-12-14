import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  rejectDisallowedOrigin,
  rejectInvalidToken,
  validateEnvironment,
  getConfig,
  isSignInMode,
  secureCompare,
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

  describe('rejectInvalidToken', () => {
    const request = (init: { bearer?: string; query?: string } = {}) =>
      new Request(`http://localhost/mcp${init.query ? `?token=${init.query}` : ''}`, {
        headers: init.bearer ? { Authorization: `Bearer ${init.bearer}` } : {},
      });

    it('accepts the token as a bearer or in the query', () => {
      expect(rejectInvalidToken(request({ bearer: 'secret' }), 'secret')).toBeUndefined();
      expect(rejectInvalidToken(request({ query: 'secret' }), 'secret')).toBeUndefined();
    });

    it('prefers the bearer over the query', () => {
      expect(rejectInvalidToken(request({ bearer: 'wrong', query: 'secret' }), 'secret')?.status).toBe(403);
    });

    it('answers 401 without a token and 403 with a wrong one', () => {
      expect(rejectInvalidToken(request(), 'secret')?.status).toBe(401);
      expect(rejectInvalidToken(request({ bearer: 'wrong' }), 'secret')?.status).toBe(403);
    });

    it('answers 500 when no token is configured', () => {
      expect(rejectInvalidToken(request({ bearer: 'anything' }), undefined)?.status).toBe(500);
    });
  });

  const SINGLE_USER_ENV = {
    INTERVALS_ATHLETE_ID: 'i12345',
    MCP_AUTH_TOKEN: 'mcp-token',
    INTERVALS_API_KEY: 'api-key',
  };
  const SIGN_IN_ENV = {
    INTERVALS_ATHLETE_ID: 'i12345',
    INTERVALS_CLIENT_ID: 'cid',
    INTERVALS_CLIENT_SECRET: 'csecret',
    BETTER_AUTH_SECRET: 'auth-secret',
    BETTER_AUTH_URL: 'https://domestique.example',
    DATABASE_PATH: '/data/domestique.db',
  };
  const OPTIONAL = [
    'MCP_AUTH_TOKEN',
    'INTERVALS_API_KEY',
    'WHOOP_CLIENT_ID',
    'WHOOP_CLIENT_SECRET',
    'REDIS_URL',
    'INTERVALS_WEBHOOK_SECRET',
    'TRAINERROAD_CALENDAR_URL',
    'GARMIN_PERSONAL_API_KEY',
    'WORKOUT_ANALYSIS_ROUTINE_URL',
    'WORKOUT_ANALYSIS_ROUTINE_TOKEN',
    'STRIDE_API_TOKEN',
    'STRIDE_CLIENT_ID',
    'STRIDE_CLIENT_SECRET',
    'STRIDE_WEBHOOK_SECRET',
    'PORT',
  ];

  /** Sign-in mode's environment, with overrides (undefined deletes). */
  function useEnv(overrides: Record<string, string | undefined> = {}, base: Record<string, string> = SIGN_IN_ENV) {
    for (const key of [...Object.keys(SIGN_IN_ENV), ...OPTIONAL]) delete process.env[key];
    Object.assign(process.env, base);
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  describe('secureCompare', () => {
    it('matches equal strings only, whatever their lengths', () => {
      expect(secureCompare('s3cret', 's3cret')).toBe(true);
      expect(secureCompare('s3cret', 's3creT')).toBe(false);
      expect(secureCompare('s3cret', 's3cret-and-more')).toBe(false);
      expect(secureCompare('', '')).toBe(true);
      expect(secureCompare('', 'x')).toBe(false);
    });
  });

  describe('isSignInMode', () => {
    it('is set by INTERVALS_CLIENT_ID', () => {
      useEnv();
      expect(isSignInMode()).toBe(true);
      useEnv({}, SINGLE_USER_ENV);
      expect(isSignInMode()).toBe(false);
    });
  });

  describe('validateEnvironment', () => {
    it('passes in sign-in mode with the owner and the sign-in settings', () => {
      useEnv();
      expect(() => validateEnvironment()).not.toThrow();
    });

    it('needs neither MCP_AUTH_TOKEN nor INTERVALS_API_KEY in sign-in mode', () => {
      useEnv({ MCP_AUTH_TOKEN: undefined, INTERVALS_API_KEY: undefined });
      expect(() => validateEnvironment()).not.toThrow();
    });

    it('lists every missing sign-in variable once INTERVALS_CLIENT_ID is set', () => {
      useEnv({ INTERVALS_ATHLETE_ID: undefined, INTERVALS_CLIENT_SECRET: undefined, BETTER_AUTH_SECRET: undefined, BETTER_AUTH_URL: undefined, DATABASE_PATH: undefined });
      expect(() => validateEnvironment()).toThrow(
        'Missing required environment variables: INTERVALS_ATHLETE_ID, INTERVALS_CLIENT_SECRET, BETTER_AUTH_SECRET, BETTER_AUTH_URL, DATABASE_PATH'
      );
    });

    it('passes in single-user mode with the token, API key and owner', () => {
      useEnv({}, SINGLE_USER_ENV);
      expect(() => validateEnvironment()).not.toThrow();
    });

    it('lists every missing single-user variable without INTERVALS_CLIENT_ID', () => {
      useEnv({ INTERVALS_ATHLETE_ID: undefined, MCP_AUTH_TOKEN: undefined, INTERVALS_API_KEY: undefined }, SINGLE_USER_ENV);
      expect(() => validateEnvironment()).toThrow(
        'Missing required environment variables: INTERVALS_ATHLETE_ID, MCP_AUTH_TOKEN, INTERVALS_API_KEY'
      );
    });

    it('needs none of the sign-in settings in single-user mode', () => {
      useEnv({}, SINGLE_USER_ENV);
      for (const key of ['INTERVALS_CLIENT_SECRET', 'BETTER_AUTH_SECRET', 'BETTER_AUTH_URL', 'DATABASE_PATH']) {
        expect(process.env[key]).toBeUndefined();
      }
      expect(() => validateEnvironment()).not.toThrow();
    });

    it('fails with the Intervals.icu webhook secret but no OAuth app', () => {
      useEnv({ INTERVALS_WEBHOOK_SECRET: 'secret', REDIS_URL: 'redis://localhost:6379' }, SINGLE_USER_ENV);
      expect(() => validateEnvironment()).toThrow('Missing required environment variables: INTERVALS_CLIENT_ID');
    });

    it('requires the Whoop secret and Redis once WHOOP_CLIENT_ID is set', () => {
      useEnv({ WHOOP_CLIENT_ID: 'client-id' });
      expect(() => validateEnvironment()).toThrow(
        'Missing required environment variables: WHOOP_CLIENT_SECRET, REDIS_URL'
      );
    });

    it('requires the Stride secret and Redis once STRIDE_CLIENT_ID is set in sign-in mode', () => {
      useEnv({ STRIDE_CLIENT_ID: 'stride-client' });
      expect(() => validateEnvironment()).toThrow('Missing required environment variables: STRIDE_CLIENT_SECRET, REDIS_URL');
    });

    it('needs nothing else for a Stride personal token in single-user mode', () => {
      useEnv({ STRIDE_API_TOKEN: 'stride_pat_x' }, SINGLE_USER_ENV);
      expect(() => validateEnvironment()).not.toThrow();
    });

    it('requires Redis for the Intervals.icu webhook, listing it once', () => {
      useEnv({ INTERVALS_WEBHOOK_SECRET: 'secret', WHOOP_CLIENT_ID: 'client-id', WHOOP_CLIENT_SECRET: 's' });
      expect(() => validateEnvironment()).toThrow('Missing required environment variables: REDIS_URL');
    });
  });

  describe('getConfig', () => {
    it('returns the owner, sign-in settings and defaults in sign-in mode', () => {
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
      expect(config.single).toBeNull();
    });

    it('ignores the single-user variables in sign-in mode, even when set', () => {
      useEnv({
        MCP_AUTH_TOKEN: 'mcp-token',
        INTERVALS_API_KEY: 'api-key',
        TRAINERROAD_CALENDAR_URL: 'https://www.trainerroad.com/calendar/ical/x',
        GARMIN_PERSONAL_API_KEY: 'garmin-key',
        WORKOUT_ANALYSIS_ROUTINE_URL: 'https://api.anthropic.com/v1/claude_code/routines/x/fire',
        WORKOUT_ANALYSIS_ROUTINE_TOKEN: 'routine-token',
      });
      expect(getConfig().single).toBeNull();
    });

    it('returns the single-user settings without INTERVALS_CLIENT_ID', () => {
      useEnv(
        {
          TRAINERROAD_CALENDAR_URL: 'https://www.trainerroad.com/calendar/ical/x',
          GARMIN_PERSONAL_API_KEY: 'garmin-key',
          WORKOUT_ANALYSIS_ROUTINE_URL: 'https://api.anthropic.com/v1/claude_code/routines/x/fire',
          WORKOUT_ANALYSIS_ROUTINE_TOKEN: 'routine-token',
          STRIDE_API_TOKEN: 'stride_pat_x',
          // Sign-in mode's Stride app is never read in single-user mode.
          STRIDE_CLIENT_ID: 'stride-client',
          STRIDE_CLIENT_SECRET: 'stride-secret',
        },
        SINGLE_USER_ENV
      );
      const config = getConfig();

      expect(config.auth).toBeNull();
      expect(config.single).toEqual({
        mcpAuthToken: 'mcp-token',
        intervalsApiKey: 'api-key',
        trainerRoad: { calendarUrl: 'https://www.trainerroad.com/calendar/ical/x' },
        garmin: { apiKey: 'garmin-key' },
        stride: { accessToken: 'stride_pat_x' },
        workoutAnalysis: { url: 'https://api.anthropic.com/v1/claude_code/routines/x/fire', token: 'routine-token' },
      });
      expect(config.stride).toBeNull();
    });

    it("returns Stride's OAuth app in sign-in mode, ignoring the personal token", () => {
      useEnv({ STRIDE_CLIENT_ID: 'stride-client', STRIDE_CLIENT_SECRET: 'stride-secret', STRIDE_API_TOKEN: 'stride_pat_x' });
      expect(getConfig().stride).toEqual({ clientId: 'stride-client', clientSecret: 'stride-secret', webhookSecret: null });
      expect(getConfig().single).toBeNull();
    });

    it("reads Stride's webhook secret in sign-in mode", () => {
      useEnv({ STRIDE_CLIENT_ID: 'stride-client', STRIDE_CLIENT_SECRET: 'stride-secret', STRIDE_WEBHOOK_SECRET: 'whsec' });
      expect(getConfig().stride?.webhookSecret).toBe('whsec');
    });

    it('needs both routine variables for the single-user routine', () => {
      useEnv({ WORKOUT_ANALYSIS_ROUTINE_URL: 'https://api.anthropic.com/v1/claude_code/routines/x/fire' }, SINGLE_USER_ENV);
      expect(getConfig().single?.workoutAnalysis).toBeNull();
    });

    it('ignores the Intervals.icu webhook secret in single-user mode', () => {
      useEnv({ INTERVALS_WEBHOOK_SECRET: 'hook-secret' }, SINGLE_USER_ENV);
      expect(getConfig().intervalsWebhookSecret).toBeNull();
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
