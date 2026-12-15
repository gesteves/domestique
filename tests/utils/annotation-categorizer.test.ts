import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DEFAULT_CLASSIFIER_MODEL } from '../../src/utils/classifier-model.js';

const mockParse = vi.fn();
const mockConstructor = vi.fn();

vi.mock('@anthropic-ai/sdk', () => {
  return {
    default: class {
      messages = { parse: mockParse };
      constructor(opts: unknown) {
        mockConstructor(opts);
      }
    },
  };
});

const mockRedisGetJson = vi.fn();
const mockRedisSetJson = vi.fn();

vi.mock('../../src/utils/redis.js', () => ({
  redisGetJson: (...args: unknown[]) => mockRedisGetJson(...args),
  redisSetJson: (...args: unknown[]) => mockRedisSetJson(...args),
}));

async function loadModule() {
  const mod = await import('../../src/utils/annotation-categorizer.js');
  mod._resetCategorizerClientForTesting();
  return mod;
}

describe('categorizeAnnotation', () => {
  beforeEach(() => {
    mockParse.mockReset();
    mockConstructor.mockReset();
    mockRedisGetJson.mockReset();
    mockRedisSetJson.mockReset();
    mockRedisGetJson.mockResolvedValue(null);
    mockRedisSetJson.mockResolvedValue(true);
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_CLASSIFIER_MODEL;
  });

  it('returns null when ANTHROPIC_API_KEY is unset', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const { categorizeAnnotation } = await loadModule();

    const result = await categorizeAnnotation({ name: 'Cold', description: 'sick today' });

    expect(result).toBeNull();
    expect(mockParse).not.toHaveBeenCalled();
  });

  it('returns null when both name and description are empty', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const { categorizeAnnotation } = await loadModule();

    const result = await categorizeAnnotation({ name: '   ', description: '' });

    expect(result).toBeNull();
    expect(mockParse).not.toHaveBeenCalled();
    expect(mockRedisGetJson).not.toHaveBeenCalled();
  });

  it.each(['refusal', 'max_tokens'])('returns null without caching when the response stops with %s', async (stopReason) => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValueOnce({ stop_reason: stopReason, parsed_output: null });
    const { categorizeAnnotation } = await loadModule();

    expect(await categorizeAnnotation({ name: 'Cold', description: 'feeling unwell' })).toBeNull();
    expect(mockRedisSetJson).not.toHaveBeenCalled();
  });

  it('returns the parsed category when the API call succeeds and caches the result', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValueOnce({ parsed_output: { category: 'Sick' } });
    const { categorizeAnnotation } = await loadModule();

    const result = await categorizeAnnotation({ name: 'Cold', description: 'feeling unwell' });

    expect(result).toBe('Sick');
    expect(mockParse).toHaveBeenCalledTimes(1);
    const callArgs = mockParse.mock.calls[0][0];
    expect(callArgs.model).toBe(DEFAULT_CLASSIFIER_MODEL);
    expect(callArgs.messages[0].content).toContain('Cold');
    expect(callArgs.messages[0].content).toContain('feeling unwell');
    expect(callArgs.output_config?.format).toBeDefined();
    // A slow Anthropic mustn't hold up the tool that reads TrainerRoad.
    expect(mockParse.mock.calls[0][1]).toEqual({ timeout: 10_000, maxRetries: 1 });
    // Haiku 5.5 thinks by default: room for it, kept short.
    expect(callArgs.max_tokens).toBe(2048);
    expect(callArgs.output_config?.effort).toBe('low');

    expect(mockRedisSetJson).toHaveBeenCalledTimes(1);
    const [cacheKey, cached, ttl] = mockRedisSetJson.mock.calls[0];
    expect(cacheKey).toMatch(/^domestique:annotation-category:v1:[0-9a-f]{64}$/);
    expect(cached).toEqual({ category: 'Sick' });
    expect(ttl).toBe(60 * 60 * 24 * 30);
  });

  it('returns the cached category without invoking the API on a hit', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockRedisGetJson.mockResolvedValueOnce({ category: 'Holiday' });
    const { categorizeAnnotation } = await loadModule();

    const result = await categorizeAnnotation({ name: 'Vacation', description: 'beach trip' });

    expect(result).toBe('Holiday');
    expect(mockParse).not.toHaveBeenCalled();
    expect(mockRedisSetJson).not.toHaveBeenCalled();
  });

  it('returns null and does not cache when the API call throws', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockRejectedValueOnce(new Error('boom'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { categorizeAnnotation } = await loadModule();

    const result = await categorizeAnnotation({ name: 'Whatever' });

    expect(result).toBeNull();
    expect(mockRedisSetJson).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('returns null when parsed_output is missing', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValueOnce({ parsed_output: null });
    const { categorizeAnnotation } = await loadModule();

    const result = await categorizeAnnotation({ name: 'Conference' });

    expect(result).toBeNull();
    expect(mockRedisSetJson).not.toHaveBeenCalled();
  });

  it('initializes the Anthropic client only once across calls', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValue({ parsed_output: { category: 'Note' } });
    const { categorizeAnnotation } = await loadModule();

    await categorizeAnnotation({ name: 'A' });
    await categorizeAnnotation({ name: 'B' });

    expect(mockConstructor).toHaveBeenCalledTimes(1);
    expect(mockConstructor).toHaveBeenCalledWith({ apiKey: 'sk-test' });
  });

  it('produces stable cache keys for the same inputs', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValue({ parsed_output: { category: 'Note' } });
    const { categorizeAnnotation } = await loadModule();

    await categorizeAnnotation({ name: 'Race day', description: 'A race' });
    await categorizeAnnotation({ name: 'Race day', description: 'A race' });

    const firstKey = mockRedisGetJson.mock.calls[0][0];
    const secondKey = mockRedisGetJson.mock.calls[1][0];
    expect(firstKey).toBe(secondKey);
  });

  it('uses a different cache key when the classifier model changes', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValue({ parsed_output: { category: 'Note' } });
    const { categorizeAnnotation } = await loadModule();

    await categorizeAnnotation({ name: 'Race day', description: 'A race' });
    process.env.ANTHROPIC_CLASSIFIER_MODEL = 'claude-sonnet-4-6';
    await categorizeAnnotation({ name: 'Race day', description: 'A race' });
    delete process.env.ANTHROPIC_CLASSIFIER_MODEL;

    expect(mockRedisGetJson.mock.calls[0][0]).not.toBe(mockRedisGetJson.mock.calls[1][0]);
  });

  it('uses ANTHROPIC_CLASSIFIER_MODEL when set, falling back to the default otherwise', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.ANTHROPIC_CLASSIFIER_MODEL = 'claude-sonnet-4-6';
    mockParse.mockResolvedValueOnce({ parsed_output: { category: 'Note' } });
    const { categorizeAnnotation } = await loadModule();

    await categorizeAnnotation({ name: 'Conference', description: 'work trip' });
    expect(mockParse.mock.calls[0][0].model).toBe('claude-sonnet-4-6');

    delete process.env.ANTHROPIC_CLASSIFIER_MODEL;
    mockParse.mockResolvedValueOnce({ parsed_output: { category: 'Note' } });
    await categorizeAnnotation({ name: 'Other', description: 'something else' });
    expect(mockParse.mock.calls[1][0].model).toBe(DEFAULT_CLASSIFIER_MODEL);
  });
});
