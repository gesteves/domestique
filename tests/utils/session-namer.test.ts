import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DEFAULT_WORKOUT_MODEL } from '../../src/utils/classifier-model.js';

const mockParse = vi.fn();

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    beta = { messages: { parse: mockParse } };
  },
}));

const mockRedisGetJson = vi.fn();
const mockRedisSetJson = vi.fn();

vi.mock('../../src/utils/redis.js', () => ({
  redisGetJson: (...args: unknown[]) => mockRedisGetJson(...args),
  redisSetJson: (...args: unknown[]) => mockRedisSetJson(...args),
}));

vi.mock('../../src/utils/logger.js', () => ({ logApiCall: vi.fn(), logWarn: vi.fn() }));

async function loadModule() {
  const mod = await import('../../src/utils/session-namer.js');
  mod._resetSessionNamerClientForTesting();
  return mod;
}

const SESSION = {
  sport: 'RIDE',
  name: 'Easy Spin 1h30',
  description: '',
  comments: ['Sunday spin extended to 90 minutes.'],
  steps: null,
  plannedDurationSeconds: 5400,
  plannedIntensity: 0.55,
};

describe('nameSession', () => {
  beforeEach(() => {
    mockParse.mockReset();
    mockRedisGetJson.mockReset().mockResolvedValue(null);
    mockRedisSetJson.mockReset();
    process.env.ANTHROPIC_API_KEY = 'sk-test';
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_WORKOUT_MODEL;
  });

  it('returns null without calling Claude when no API key is set', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const { nameSession, sessionNamerAvailable } = await loadModule();

    expect(sessionNamerAvailable()).toBe(false);
    expect(await nameSession(SESSION)).toBeNull();
    expect(mockParse).not.toHaveBeenCalled();
  });

  it('asks Sonnet, with room for thinking and server-side fallbacks, and caches the name', async () => {
    mockParse.mockResolvedValueOnce({ stop_reason: 'end_turn', parsed_output: { name: 'Easy spin' } });
    const { nameSession } = await loadModule();

    expect(await nameSession(SESSION)).toBe('Easy spin');

    const [args, options] = mockParse.mock.calls[0];
    expect(args.model).toBe(DEFAULT_WORKOUT_MODEL);
    expect(args.max_tokens).toBe(4096);
    expect(args.output_config.effort).toBe('low');
    expect(args.output_config.format).toBeDefined();
    expect(args.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(args.fallbacks).toBe('default');
    expect(args.system).toMatch(/no numbers/i);
    expect(args.messages[0].content).toContain('Current name: Easy Spin 1h30');
    expect(args.messages[0].content).toContain('- Sunday spin extended to 90 minutes.');
    expect(args.messages[0].content).toContain('Planned duration: 90 minutes');
    expect(options).toEqual({ timeout: 60_000, maxRetries: 1 });

    const [key, value, ttl] = mockRedisSetJson.mock.calls[0];
    expect(key).toMatch(/^domestique:session-name:v1:[0-9a-f]{64}$/);
    expect(value).toEqual({ name: 'Easy spin' });
    expect(ttl).toBe(60 * 60 * 24 * 30);
  });

  it('serves a cached answer, null included, without calling Claude', async () => {
    mockRedisGetJson.mockResolvedValueOnce({ name: null });
    const { nameSession } = await loadModule();

    expect(await nameSession(SESSION)).toBeNull();
    expect(mockParse).not.toHaveBeenCalled();
  });

  it('keys the cache on the model as well as the session', async () => {
    mockParse.mockResolvedValue({ stop_reason: 'end_turn', parsed_output: { name: 'Easy spin' } });
    const { nameSession } = await loadModule();

    await nameSession(SESSION);
    process.env.ANTHROPIC_WORKOUT_MODEL = 'claude-opus-5-5';
    await nameSession(SESSION);
    await nameSession({ ...SESSION, description: 'Different' });

    const keys = mockRedisGetJson.mock.calls.map((call) => call[0]);
    expect(new Set(keys).size).toBe(3);
  });

  it.each(['refusal', 'max_tokens'])('returns null, uncached, when the response stops with %s', async (stopReason) => {
    mockParse.mockResolvedValueOnce({ stop_reason: stopReason, parsed_output: null });
    const { nameSession } = await loadModule();

    expect(await nameSession(SESSION)).toBeNull();
    expect(mockRedisSetJson).not.toHaveBeenCalled();
  });

  it('throws when the call fails, so the rename is retried', async () => {
    mockParse.mockRejectedValueOnce(new Error('overloaded'));
    const { nameSession } = await loadModule();

    await expect(nameSession(SESSION)).rejects.toThrow('overloaded');
    expect(mockRedisSetJson).not.toHaveBeenCalled();
  });

  it('turns an unusable answer into null', async () => {
    mockParse.mockResolvedValueOnce({ stop_reason: 'end_turn', parsed_output: { name: 'x'.repeat(51) } });
    const { nameSession } = await loadModule();

    expect(await nameSession(SESSION)).toBeNull();
    expect(mockRedisSetJson.mock.calls[0][1]).toEqual({ name: null });
  });
});

describe('cleanName', () => {
  it('trims quotes, a trailing period and whitespace', async () => {
    const { cleanName } = await loadModule();

    expect(cleanName('  "Sweet Spot Intervals."  ')).toBe('Sweet Spot Intervals');
    expect(cleanName('VO₂max intervals')).toBe('VO₂max intervals');
  });

  it('rejects empty, multi-line and over-long names', async () => {
    const { cleanName } = await loadModule();

    expect(cleanName(null)).toBeNull();
    expect(cleanName('   ')).toBeNull();
    expect(cleanName('Easy\nspin')).toBeNull();
    expect(cleanName('x'.repeat(51))).toBeNull();
    expect(cleanName('x'.repeat(50))).toBe('x'.repeat(50));
  });
});
