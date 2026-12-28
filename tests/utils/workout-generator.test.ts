import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DEFAULT_WORKOUT_MODEL } from '../../src/utils/classifier-model.js';

const mockCreate = vi.fn();
const mockConstructor = vi.fn();

vi.mock('@anthropic-ai/sdk', () => {
  return {
    default: class {
      beta = { messages: { create: mockCreate } };
      constructor(opts: unknown) {
        mockConstructor(opts);
      }
    },
  };
});

/** A response that stopped with `stop_reason`, holding `text` when given. */
function reply(stop_reason: string, text?: string) {
  return { stop_reason, content: text === undefined ? [] : [{ type: 'text', text }] };
}

/** A complete structured-output response. */
function answer(output: unknown) {
  return reply('end_turn', JSON.stringify(output));
}

async function loadModule() {
  const mod = await import('../../src/utils/workout-generator.js');
  mod._resetWorkoutGeneratorClientForTesting();
  return mod;
}

describe('generateWorkoutDoc', () => {
  beforeEach(() => {
    mockCreate.mockReset();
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
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('throws when `structure` is empty or whitespace', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const { generateWorkoutDoc } = await loadModule();

    await expect(
      generateWorkoutDoc({ sport: 'cycling', structure: '   ' })
    ).rejects.toThrow(/`structure` is empty/);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('returns the trimmed workout_doc from the API response', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockCreate.mockResolvedValueOnce(answer({ workout_doc: '  Warmup\n- 10m 60%\n  ' }));
    const { generateWorkoutDoc } = await loadModule();

    const result = await generateWorkoutDoc({
      sport: 'cycling',
      structure: '10 min warmup at 60% FTP',
    });

    expect(result).toBe('Warmup\n- 10m 60%');
    expect(mockCreate).toHaveBeenCalledTimes(1);
    const callArgs = mockCreate.mock.calls[0][0];
    expect(callArgs.model).toBe(DEFAULT_WORKOUT_MODEL);
    expect(callArgs.messages[0].content).toBe('10 min warmup at 60% FTP');
    expect(callArgs.output_config?.format).toBeDefined();
    // Sonnet 5.6 always thinks, so the cap leaves room for it.
    expect(callArgs.max_tokens).toBe(16_000);
    expect(callArgs.output_config?.effort).toBe('medium');
    // Safety-classifier declines are retried on the fallback model.
    expect(callArgs.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(callArgs.fallbacks).toBe('default');
  });

  it('reads the last text block, after thinking and unfinished JSON', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockCreate.mockResolvedValueOnce({
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: '', signature: 'sig' },
        { type: 'text', text: '{"workout_doc":"War' },
        { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } },
        { type: 'text', text: '{"workout_doc":"- 10m 60%"}' },
      ],
    });
    const { generateWorkoutDoc } = await loadModule();

    await expect(generateWorkoutDoc({ sport: 'cycling', structure: 'easy ride' })).resolves.toBe('- 10m 60%');
  });

  it.each([
    ['declines the conversion', 'refusal', /declined to convert/],
    ['runs out of tokens', 'max_tokens', /ran out of room/],
    ["can't match the schema", 'schema_enforcement_failed', /couldn't convert.*schema_enforcement_failed/],
  ])('throws a clear error when Claude %s, with or without partial JSON', async (_label, stopReason, message) => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const { generateWorkoutDoc } = await loadModule();

    for (const text of [undefined, '{"workout_doc":"War']) {
      mockCreate.mockResolvedValueOnce(reply(stopReason, text));
      await expect(generateWorkoutDoc({ sport: 'cycling', structure: 'easy ride' })).rejects.toThrow(message);
    }
  });

  it('selects the cycling system prompt for cycling', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockCreate.mockResolvedValueOnce(answer({ workout_doc: 'x' }));
    const { generateWorkoutDoc } = await loadModule();

    await generateWorkoutDoc({ sport: 'cycling', structure: 'go' });

    const system = mockCreate.mock.calls[0][0].system as string;
    expect(system).toMatch(/Cycling Workout Syntax/i);
    expect(system).not.toMatch(/Running Workout Syntax/i);
  });

  it('selects the running system prompt for running', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockCreate.mockResolvedValueOnce(answer({ workout_doc: 'x' }));
    const { generateWorkoutDoc } = await loadModule();

    await generateWorkoutDoc({ sport: 'running', structure: 'go' });

    const system = mockCreate.mock.calls[0][0].system as string;
    expect(system).toMatch(/Running Workout Syntax/i);
    expect(system).not.toMatch(/Cycling Workout Syntax/i);
  });

  it('selects the FORM system prompt for swimming', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockCreate.mockResolvedValueOnce(answer({ workout_doc: 'x' }));
    const { generateWorkoutDoc } = await loadModule();

    await generateWorkoutDoc({ sport: 'swimming', structure: 'go' });

    const system = mockCreate.mock.calls[0][0].system as string;
    expect(system).toMatch(/FORM Workout Syntax/i);
    expect(system).not.toMatch(/Running Workout Syntax/i);
  });

  it('throws when the workout_doc is blank', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockCreate.mockResolvedValueOnce(answer({ workout_doc: '   ' }));
    const { generateWorkoutDoc } = await loadModule();

    await expect(
      generateWorkoutDoc({ sport: 'cycling', structure: 'easy ride' })
    ).rejects.toThrow(/empty workout_doc/);
  });

  it('says nothing was saved when Claude is unreachable, and that it can be retried', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockCreate.mockRejectedValueOnce(new Error('boom'));
    const { generateWorkoutDoc } = await loadModule();

    await expect(
      generateWorkoutDoc({ sport: 'cycling', structure: 'easy ride' })
    ).rejects.toMatchObject({ message: expect.stringContaining('nothing was saved'), isRetryable: true });
  });

  it('reuses the Anthropic client across calls', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    mockCreate.mockResolvedValue(answer({ workout_doc: 'x' }));
    const { generateWorkoutDoc } = await loadModule();

    await generateWorkoutDoc({ sport: 'cycling', structure: 'a' });
    await generateWorkoutDoc({ sport: 'running', structure: 'b' });

    expect(mockConstructor).toHaveBeenCalledTimes(1);
    expect(mockConstructor).toHaveBeenCalledWith({ apiKey: 'sk-test' });
  });

  it('uses ANTHROPIC_WORKOUT_MODEL when set', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.ANTHROPIC_WORKOUT_MODEL = 'claude-haiku-4-5';
    mockCreate.mockResolvedValueOnce(answer({ workout_doc: 'x' }));
    const { generateWorkoutDoc } = await loadModule();

    await generateWorkoutDoc({ sport: 'cycling', structure: 'a' });

    expect(mockCreate.mock.calls[0][0].model).toBe('claude-haiku-4-5');
  });
});

describe('generateWorkoutName', () => {
  beforeEach(() => {
    mockCreate.mockReset();
    process.env.ANTHROPIC_API_KEY = 'sk-test';
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('sends the sport, steps and goals with the naming prompt, and returns one clean line', async () => {
    mockCreate.mockResolvedValueOnce(answer({ name: ' Threshold\nRun ' }));
    const { generateWorkoutName } = await loadModule();

    const name = await generateWorkoutName({ sport: 'running', structure: ' 5x3 min ', description: 'Raise threshold' });

    expect(name).toBe('Threshold Run');
    const call = mockCreate.mock.calls[0][0];
    expect(call.system).toMatch(/You name a planned workout/);
    expect(call.messages[0].content).toBe('Sport: running\n\nSteps:\n5x3 min\n\nGoals:\nRaise threshold');
  });

  it.each([
    ['an empty name', answer({ name: ' ' })],
    ['a refusal', reply('refusal')],
    ['a schema failure', reply('schema_enforcement_failed', '{"name":"Thr')],
  ])('asks for a name after %s', async (_label, response) => {
    mockCreate.mockResolvedValueOnce(response);
    const { generateWorkoutName } = await loadModule();

    await expect(generateWorkoutName({ sport: 'running', structure: 'x' })).rejects.toThrow(/Pass a `name`/);
  });

  it('asks for a name when there is no API key', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const { generateWorkoutName } = await loadModule();

    await expect(generateWorkoutName({ sport: 'running', structure: 'x' })).rejects.toThrow(/pass a `name`/);
  });
});
