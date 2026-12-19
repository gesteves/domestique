import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DEFAULT_WORKOUT_MODEL } from '../../src/utils/classifier-model.js';

const mockParse = vi.fn();
const mockConstructor = vi.fn();

vi.mock('@anthropic-ai/sdk', () => {
  return {
    default: class {
      beta = { messages: { parse: mockParse } };
      constructor(opts: unknown) {
        mockConstructor(opts);
      }
    },
  };
});

async function loadModule() {
  const mod = await import('../../src/utils/workout-generator.js');
  mod._resetWorkoutGeneratorClientForTesting();
  return mod;
}

describe('generateWorkoutDoc', () => {
  beforeEach(() => {
    mockParse.mockReset();
    mockConstructor.mockReset();
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_WORKOUT_MODEL;
  });

  it('throws a clear error when ANTHROPIC_API_KEY is unset', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const { generateWorkoutDoc } = await loadModule();

    await expect(
      generateWorkoutDoc({ sport: 'cycling', structure: 'easy spin' })
    ).rejects.toThrow(/ANTHROPIC_API_KEY/);
    expect(mockParse).not.toHaveBeenCalled();
  });

  it('throws when `structure` is empty or whitespace', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const { generateWorkoutDoc } = await loadModule();

    await expect(
      generateWorkoutDoc({ sport: 'cycling', structure: '   ' })
    ).rejects.toThrow(/`structure` is empty/);
    expect(mockParse).not.toHaveBeenCalled();
  });

  it('returns the trimmed workout_doc from the API response', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValueOnce({
      parsed_output: { workout_doc: '  Warmup\n- 10m 60%\n  ' },
    });
    const { generateWorkoutDoc } = await loadModule();

    const result = await generateWorkoutDoc({
      sport: 'cycling',
      structure: '10 min warmup at 60% FTP',
    });

    expect(result).toBe('Warmup\n- 10m 60%');
    expect(mockParse).toHaveBeenCalledTimes(1);
    const callArgs = mockParse.mock.calls[0][0];
    expect(callArgs.model).toBe(DEFAULT_WORKOUT_MODEL);
    expect(callArgs.messages[0].content).toBe('10 min warmup at 60% FTP');
    expect(callArgs.output_config?.format).toBeDefined();
    // Sonnet 5.5 thinks by default, so the cap leaves room for it.
    expect(callArgs.max_tokens).toBe(16_000);
    expect(callArgs.output_config?.effort).toBe('medium');
    // Safety-classifier declines are retried on the fallback model.
    expect(callArgs.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(callArgs.fallbacks).toBe('default');
  });

  it('throws a clear error when Claude declines the conversion', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValueOnce({ stop_reason: 'refusal', parsed_output: null });
    const { generateWorkoutDoc } = await loadModule();

    await expect(
      generateWorkoutDoc({ sport: 'cycling', structure: 'easy ride' })
    ).rejects.toThrow(/declined to convert/);
  });

  it('throws a clear error when the response runs out of tokens', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValueOnce({ stop_reason: 'max_tokens', parsed_output: null });
    const { generateWorkoutDoc } = await loadModule();

    await expect(
      generateWorkoutDoc({ sport: 'cycling', structure: 'easy ride' })
    ).rejects.toThrow(/ran out of room/);
  });

  it('selects the cycling system prompt for cycling', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValueOnce({ parsed_output: { workout_doc: 'x' } });
    const { generateWorkoutDoc } = await loadModule();

    await generateWorkoutDoc({ sport: 'cycling', structure: 'go' });

    const system = mockParse.mock.calls[0][0].system as string;
    expect(system).toMatch(/Cycling Workout Syntax/i);
    expect(system).not.toMatch(/Running Workout Syntax/i);
  });

  it('selects the running system prompt for running', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValueOnce({ parsed_output: { workout_doc: 'x' } });
    const { generateWorkoutDoc } = await loadModule();

    await generateWorkoutDoc({ sport: 'running', structure: 'go' });

    const system = mockParse.mock.calls[0][0].system as string;
    expect(system).toMatch(/Running Workout Syntax/i);
    expect(system).not.toMatch(/Cycling Workout Syntax/i);
  });

  it('selects the FORM system prompt for swimming', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValueOnce({ parsed_output: { workout_doc: 'x' } });
    const { generateWorkoutDoc } = await loadModule();

    await generateWorkoutDoc({ sport: 'swimming', structure: 'go' });

    const system = mockParse.mock.calls[0][0].system as string;
    expect(system).toMatch(/FORM Workout Syntax/i);
    expect(system).not.toMatch(/Running Workout Syntax/i);
  });

  it('throws when parsed_output is missing workout_doc', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValueOnce({ parsed_output: { workout_doc: '   ' } });
    const { generateWorkoutDoc } = await loadModule();

    await expect(
      generateWorkoutDoc({ sport: 'cycling', structure: 'easy ride' })
    ).rejects.toThrow(/empty workout_doc/);
  });

  it('propagates transport errors', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockRejectedValueOnce(new Error('boom'));
    const { generateWorkoutDoc } = await loadModule();

    await expect(
      generateWorkoutDoc({ sport: 'cycling', structure: 'easy ride' })
    ).rejects.toThrow('boom');
  });

  it('reuses the Anthropic client across calls', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockParse.mockResolvedValue({ parsed_output: { workout_doc: 'x' } });
    const { generateWorkoutDoc } = await loadModule();

    await generateWorkoutDoc({ sport: 'cycling', structure: 'a' });
    await generateWorkoutDoc({ sport: 'running', structure: 'b' });

    expect(mockConstructor).toHaveBeenCalledTimes(1);
    expect(mockConstructor).toHaveBeenCalledWith({ apiKey: 'sk-test' });
  });

  it('uses ANTHROPIC_WORKOUT_MODEL when set', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.ANTHROPIC_WORKOUT_MODEL = 'claude-haiku-4-5';
    mockParse.mockResolvedValueOnce({ parsed_output: { workout_doc: 'x' } });
    const { generateWorkoutDoc } = await loadModule();

    await generateWorkoutDoc({ sport: 'cycling', structure: 'a' });

    expect(mockParse.mock.calls[0][0].model).toBe('claude-haiku-4-5');
  });
});

describe('generateWorkoutName', () => {
  beforeEach(() => {
    mockParse.mockReset();
    process.env.ANTHROPIC_API_KEY = 'sk-test';
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('sends the sport, steps and goals with the naming prompt, and returns one clean line', async () => {
    mockParse.mockResolvedValueOnce({ parsed_output: { name: ' Threshold Run –\n5×3 min ' } });
    const { generateWorkoutName } = await loadModule();

    const name = await generateWorkoutName({ sport: 'running', structure: ' 5x3 min ', description: 'Raise threshold' });

    expect(name).toBe('Threshold Run – 5×3 min');
    const call = mockParse.mock.calls[0][0];
    expect(call.system).toMatch(/You name a planned workout/);
    expect(call.messages[0].content).toBe('Sport: running\n\nSteps:\n5x3 min\n\nGoals:\nRaise threshold');
  });

  it.each([
    ['an empty name', { parsed_output: { name: ' ' } }],
    ['a refusal', { stop_reason: 'refusal', parsed_output: null }],
  ])('asks for a name after %s', async (_label, response) => {
    mockParse.mockResolvedValueOnce(response);
    const { generateWorkoutName } = await loadModule();

    await expect(generateWorkoutName({ sport: 'running', structure: 'x' })).rejects.toThrow(/Pass a `name`/);
  });

  it('asks for a name when there is no API key', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const { generateWorkoutName } = await loadModule();

    await expect(generateWorkoutName({ sport: 'running', structure: 'x' })).rejects.toThrow(/pass a `name`/);
  });
});
