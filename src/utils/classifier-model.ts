/**
 * Resolves the Claude model used by the annotation and race-priority
 * classifiers. Reads `ANTHROPIC_CLASSIFIER_MODEL` per call so a process
 * restart isn't required to pick up an env change in dev.
 */

export const DEFAULT_CLASSIFIER_MODEL = 'claude-haiku-4-5';

export function getClassifierModel(): string {
  return process.env.ANTHROPIC_CLASSIFIER_MODEL?.trim() || DEFAULT_CLASSIFIER_MODEL;
}

/**
 * Request options for the classifiers. They run inside tool calls that read
 * TrainerRoad, and fall back to no answer on failure, so a slow Anthropic
 * must not hold up the tool: the SDK's default is 10 minutes and 2 retries.
 */
export const CLASSIFIER_REQUEST_OPTIONS = { timeout: 10_000, maxRetries: 1 } as const;

/**
 * Resolves the Claude model used by the workout-structure converter
 * (plain-language `structure` → Intervals.icu workout-doc syntax for
 * `create_workout` / `update_workout`). Defaults to Sonnet for syntax
 * fidelity; override via `ANTHROPIC_WORKOUT_MODEL`.
 */

export const DEFAULT_WORKOUT_MODEL = 'claude-sonnet-4-6';

export function getWorkoutModel(): string {
  return process.env.ANTHROPIC_WORKOUT_MODEL?.trim() || DEFAULT_WORKOUT_MODEL;
}

/**
 * Resolves the Claude model used for dev-only token counting (the debug
 * `_meta.token_count` field). Defaults to Haiku — it's just tokenizer
 * estimation, equivalent across the 4.x family, so use the cheapest model.
 * Override via `ANTHROPIC_TOKEN_COUNTER_MODEL`.
 */

export const DEFAULT_TOKEN_COUNTER_MODEL = 'claude-haiku-4-5';

export function getTokenCounterModel(): string {
  return process.env.ANTHROPIC_TOKEN_COUNTER_MODEL?.trim() || DEFAULT_TOKEN_COUNTER_MODEL;
}
