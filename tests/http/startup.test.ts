import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const queue = { start: vi.fn() };
const validateEnvironment = vi.fn();

vi.mock('../../src/auth/middleware.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/auth/middleware.js')>();
  return {
    ...actual,
    validateEnvironment: () => validateEnvironment(),
    getConfig: vi.fn(() => ({
      port: 3000,
      mcpAllowedOrigins: [],
      ownerAthleteId: 'i1',
      whoop: null,
      auth: {
        baseUrl: 'http://localhost:3000',
        secret: 'a-long-random-test-secret-0123456789abcdef',
        databasePath: ':memory:',
        intervals: { clientId: 'cid', clientSecret: 'csecret' },
      },
      single: null,
      intervalsWebhookSecret: null,
      googleWeather: null,
      googleAirQuality: null,
      googlePollen: null,
      googleElevation: null,
      googleGeocoding: null,
      googleTimezone: null,
    })),
  };
});

vi.mock('../../src/tools/index.js', () => ({
  ToolRegistry: vi.fn().mockImplementation(function () {
    return { getWhoopClient: () => null, getIntervalsClient: () => ({}), registerTools: vi.fn() };
  }),
}));

import { getApp } from '../../src/http/app.js';
import { startServer } from '../../src/http/startup.js';
import { ToolRegistry } from '../../src/tools/index.js';

describe('getApp', () => {
  it('creates the app once per process', () => {
    const first = getApp();
    expect(getApp()).toBe(first);
  });

  it('builds tool registries on first use, not at startup', () => {
    getApp();
    expect(vi.mocked(ToolRegistry)).not.toHaveBeenCalled();
  });
});

describe('startServer', () => {
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    getApp().workoutAnalysisQueue = queue as never;
  });

  afterEach(() => {
    exit.mockRestore();
    getApp().workoutAnalysisQueue = null;
  });

  it('starts the workout analysis queue sweep', async () => {
    await startServer();
    expect(queue.start).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
  });

  it('exits with status 1 when the environment is invalid', async () => {
    validateEnvironment.mockImplementationOnce(() => {
      throw new Error('Missing required environment variables: INTERVALS_CLIENT_ID');
    });
    await startServer();
    expect(exit).toHaveBeenCalledWith(1);
    expect(queue.start).not.toHaveBeenCalled();
  });
});
