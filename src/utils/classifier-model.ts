/**
 * Resolves the Claude model used by the annotation and race-priority
 * classifiers. Reads `ANTHROPIC_CLASSIFIER_MODEL` per call so a process
 * restart isn't required to pick up an env change in dev.
 */

export const DEFAULT_CLASSIFIER_MODEL = 'claude-haiku-5-5';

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
 * Token cap for a classifier answer. Haiku 5.5 thinks by default, and
 * thinking counts toward `max_tokens`, so the cap leaves room for it ahead
 * of the one-word answer; low effort keeps the thinking short.
 */
export const CLASSIFIER_MAX_TOKENS = 2048;

/**
 * Resolves the Claude model used by the workout-structure converter
 * (plain-language `structure` → Intervals.icu workout-doc syntax for
 * `create_workout` / `update_workout`). Defaults to Sonnet for syntax
 * fidelity; override via `ANTHROPIC_WORKOUT_MODEL`.
 */

export const DEFAULT_WORKOUT_MODEL = 'claude-sonnet-5-5';

export function getWorkoutModel(): string {
  return process.env.ANTHROPIC_WORKOUT_MODEL?.trim() || DEFAULT_WORKOUT_MODEL;
}

/**
 * Resolves the Claude model used for dev-only token counting (the debug
 * `_meta.token_count` field). Defaults to Haiku, the cheapest model with the
 * same tokenizer as the models Domestique calls.
 * Override via `ANTHROPIC_TOKEN_COUNTER_MODEL`.
 */

export const DEFAULT_TOKEN_COUNTER_MODEL = 'claude-haiku-5-5';

export function getTokenCounterModel(): string {
  return process.env.ANTHROPIC_TOKEN_COUNTER_MODEL?.trim() || DEFAULT_TOKEN_COUNTER_MODEL;
}
