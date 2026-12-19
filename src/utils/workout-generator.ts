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
 * Throws when `ANTHROPIC_API_KEY` is missing — at the tool layer that surfaces
 * as a hard error with a clear message, not a silent fallback. Transport / parse
 * failures also throw and are surfaced to the caller.
 */

import { ToolInputError } from '../errors/index.js';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { getWorkoutModel } from './classifier-model.js';
import { loadPrompt } from './load-prompt.js';
import { logApiCall } from './logger.js';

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
 * Sonnet 5.5 thinks by default, and thinking counts toward `max_tokens`, so
 * the cap leaves room for it ahead of the workout doc.
 */
const MAX_TOKENS = 16_000;

/**
 * Server-side fallback: when Sonnet 5.5's safety classifiers decline a
 * request, the API runs it again on the fallback model it picks for the
 * decline, within the same call.
 */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * Convert a plain-language `structure` description into workout syntax:
 * Intervals.icu's for cycling and running, FORM's for swimming.
 *
 * @throws Error when `ANTHROPIC_API_KEY` is not set (caller decides how to
 *         surface). Transport and parse failures also throw.
 */
export async function generateWorkoutDoc(input: GenerateWorkoutDocInput): Promise<string> {
  const structure = input.structure.trim();
  if (!structure) {
    throw new ToolInputError('`structure` is empty — provide a plain-language workout description.');
  }

  const anthropic = getClient();
  if (!anthropic) {
    throw new Error(
      'Set `ANTHROPIC_API_KEY` to enable workout-structure conversion. ' +
        '`create_workout` and `update_workout` need it to turn the `structure` field into workout syntax.'
    );
  }

  logApiCall('Anthropic', `workout-doc:${input.sport} (model=${getWorkoutModel()})`, 'beta.messages.parse');
  const message = await anthropic.beta.messages.parse(
    {
      model: getWorkoutModel(),
      max_tokens: MAX_TOKENS,
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      system: SYSTEM_PROMPTS[input.sport],
      messages: [
        {
          role: 'user',
          content: structure,
        },
      ],
      output_config: {
        effort: 'medium',
        format: betaZodOutputFormat(WorkoutDocSchema),
      },
    },
    { timeout: ANTHROPIC_TIMEOUT_MS }
  );

  if (message.stop_reason === 'refusal') {
    throw new Error("Claude declined to convert this workout's structure. Rephrase the structure and try again.");
  }
  if (message.stop_reason === 'max_tokens') {
    throw new Error("Claude's workout conversion ran out of room before it finished. Try a shorter structure.");
  }

  const workoutDoc = message.parsed_output?.workout_doc?.trim();
  if (!workoutDoc) {
    throw new Error('Claude returned an empty workout_doc for the given structure.');
  }
  return workoutDoc;
}

/**
 * Reset the cached client. Test-only.
 * @internal
 */
export function _resetWorkoutGeneratorClientForTesting(): void {
  client = null;
}
