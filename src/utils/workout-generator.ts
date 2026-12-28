/**
 * Convert a plain-language description of a workout's structure into workout
 * syntax via Claude: Intervals.icu's workout-doc syntax for rides and runs, and
 * the text FORM goggles import for swims.
 *
 * `create_workout` and `update_workout` accept a `structure` field — a free-form
 * description of warmup / intervals / recoveries / cooldown — and this util
 * turns that into syntax the Intervals.icu API will parse into structured
 * steps, or, for swims, text the athlete can paste into the FORM app.
 * Sport-specific system prompts live in `src/prompts/` and are loaded at
 * module init.
 *
 * It also names workouts that `create_workout` gets no `name` for.
 *
 * Throws when `ANTHROPIC_API_KEY` is missing — at the tool layer that surfaces
 * as a hard error with a clear message, not a silent fallback. Transport / parse
 * failures also throw and are surfaced to the caller.
 */

import { ApiError, ToolInputError } from '../errors/index.js';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { cancelSignal, throwIfCancelled } from './cancellation.js';
import { getWorkoutModel } from './classifier-model.js';
import { loadPrompt } from './load-prompt.js';
import { logApiCall, logError } from './logger.js';

export type WorkoutGeneratorSport = 'cycling' | 'running' | 'swimming';

const SYSTEM_PROMPTS: Record<WorkoutGeneratorSport, string> = {
  cycling: loadPrompt('cycling-workout-structure.md'),
  running: loadPrompt('running-workout-structure.md'),
  swimming: loadPrompt('swimming-workout-structure.md'),
};

const WorkoutDocSchema = z.object({
  workout_doc: z
    .string()
    .describe(
      'The complete workout, in the syntax the instructions describe, as a single plain string. No code fences, no preamble, no trailing explanation.'
    ),
});

const NAME_SYSTEM_PROMPT = loadPrompt('workout-name.md');

const WorkoutNameSchema = z.object({
  name: z.string().describe('The workout name, on one line. No quotes, no explanation.'),
});

interface GenerateWorkoutDocInput {
  sport: WorkoutGeneratorSport;
  structure: string;
}

let client: Anthropic | null = null;

function getClient(): Anthropic | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  if (!client) client = new Anthropic({ apiKey });
  return client;
}

/**
 * Generous timeout for the conversion call. The prompts are small and the
 * output is short, so anything past this is a degenerate stall.
 */
const ANTHROPIC_TIMEOUT_MS = 60_000;

/**
 * Sonnet 5.6 always thinks, and thinking counts toward `max_tokens`, so
 * the cap leaves room for it ahead of the workout doc.
 */
const MAX_TOKENS = 16_000;

/**
 * Server-side fallback: when Sonnet 5.6's safety classifiers decline a
 * request, the API runs it again on the fallback model it picks for the
 * decline, within the same call.
 */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * Convert a plain-language `structure` description into workout syntax:
 * Intervals.icu's for cycling and running, FORM's for swimming.
 *
 * @throws ToolInputError when `ANTHROPIC_API_KEY` is not set or Claude gives no
 *         usable answer, and a retryable ApiError when Claude can't be reached.
 */
export async function generateWorkoutDoc(input: GenerateWorkoutDocInput): Promise<string> {
  const structure = input.structure.trim();
  if (!structure) {
    throw new ToolInputError('`structure` is empty — provide a plain-language workout description.');
  }

  const anthropic = getClient();
  if (!anthropic) {
    throw new ToolInputError(
      'Set `ANTHROPIC_API_KEY` to enable workout-structure conversion. ' +
        '`create_workout` and `update_workout` need it to turn the `structure` field into workout syntax.'
    );
  }

  const message = await askClaude(
    anthropic,
    `workout-doc:${input.sport}`,
    SYSTEM_PROMPTS[input.sport],
    structure,
    WorkoutDocSchema
  );

  if (message.stop_reason === 'refusal') {
    throw new ToolInputError("Claude declined to convert this workout's structure. Rephrase the structure and try again.");
  }
  if (message.stop_reason === 'max_tokens') {
    throw new ToolInputError("Claude's workout conversion ran out of room before it finished. Try a shorter structure.");
  }
  if (message.stop_reason !== 'end_turn') {
    throw new ToolInputError(
      `Claude couldn't convert this workout's structure (it stopped with ${message.stop_reason}). Try again, or rephrase the structure.`
    );
  }

  const workoutDoc = message.output?.workout_doc.trim();
  if (!workoutDoc) {
    throw new ToolInputError('Claude returned an empty workout_doc for the given structure.');
  }
  return workoutDoc;
}

/**
 * Name a workout from its `structure` (and goals, when given), following the
 * naming conventions in `src/prompts/workout-name.md`.
 *
 * @throws ToolInputError asking the caller for a name when there's no API key or Claude
 *         gives no name. Transport failures also throw.
 */
export async function generateWorkoutName(
  input: GenerateWorkoutDocInput & { description?: string }
): Promise<string> {
  const anthropic = getClient();
  if (!anthropic) {
    throw new ToolInputError('Set `ANTHROPIC_API_KEY` to have workouts named automatically, or pass a `name`.');
  }

  const goals = input.description?.trim();
  const message = await askClaude(
    anthropic,
    `workout-name:${input.sport}`,
    NAME_SYSTEM_PROMPT,
    `Sport: ${input.sport}\n\nSteps:\n${input.structure.trim()}${goals ? `\n\nGoals:\n${goals}` : ''}`,
    WorkoutNameSchema
  );

  const name = message.output?.name.replace(/\s+/g, ' ').trim();
  if (!name) {
    throw new ToolInputError("Claude couldn't name this workout. Pass a `name` and try again.");
  }
  return name;
}

/**
 * One structured-output call to the workout model.
 *
 * Sonnet 5.6 can stop without matching the schema (`schema_enforcement_failed`),
 * which leaves the JSON missing or cut short, as a refusal or the token cap can.
 * The SDK's `parse()` throws on that JSON before the stop reason can be read, so
 * this parses it here, and only when the response is complete.
 */
async function askClaude<T extends z.ZodType>(
  anthropic: Anthropic,
  label: string,
  system: string,
  content: string,
  schema: T
) {
  const model = getWorkoutModel();
  const format = betaZodOutputFormat(schema);
  logApiCall('Anthropic', `${label} (model=${model})`, 'beta.messages.create');
  const message = await anthropic.beta.messages.create(
    {
      model,
      max_tokens: MAX_TOKENS,
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      system,
      messages: [{ role: 'user', content }],
      output_config: { effort: 'medium', format },
    },
    { timeout: ANTHROPIC_TIMEOUT_MS, maxRetries: 1, signal: cancelSignal() }
  ).catch((error: unknown) => {
    throwIfCancelled();
    // The conversion comes before anything is written to the calendar.
    logError('Anthropic', `${label} failed`, error);
    throw new ApiError(
      "Claude couldn't be reached to convert the workout, so nothing was saved.",
      'service_unavailable',
      true,
      { operation: 'convert workout' },
      'tool'
    );
  });

  // The last text block: an earlier one can hold unfinished JSON.
  const text = message.content.filter((block) => block.type === 'text').at(-1)?.text;
  return {
    stop_reason: message.stop_reason,
    output: message.stop_reason === 'end_turn' && text ? format.parse(text) : null,
  };
}

/**
 * Reset the cached client. Test-only.
 * @internal
 */
export function _resetWorkoutGeneratorClientForTesting(): void {
  client = null;
}
