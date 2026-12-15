/**
 * A short, consistent name for a planned Stride session, from its
 * description, Stride's coach comments and its steps, using Claude.
 *
 * Returns null when there's nothing to name the session from, Claude
 * declines or answers with something unusable; throws when the call itself
 * fails, so a queued rename is retried. Answers, null included, are cached in
 * Redis by content, so identical sessions cost one call.
 */

import { createHash } from 'crypto';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import type { PlannedStep, PlannedStepGroup } from '../types/index.js';
import { getWorkoutModel } from './classifier-model.js';
import { loadPrompt } from './load-prompt.js';
import { logApiCall, logWarn } from './logger.js';
import { redisGetJson, redisSetJson } from './redis.js';

const SCOPE = 'SessionNamer';
const CACHE_KEY_PREFIX = 'domestique:session-name:v1:';
const CACHE_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

/** Longest name accepted; the prompt asks for under 40 characters. */
export const MAX_NAME_LENGTH = 50;

/** Server-side fallback for safety-classifier declines (see workout-generator). */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const REQUEST_OPTIONS = { timeout: 60_000, maxRetries: 1 } as const;

const NameSchema = z.object({
  name: z.string().nullable().describe('The title, or null when the session gives too little to name it'),
});

const SYSTEM_PROMPT = loadPrompt('session-name.md');
const PROMPT_HASH = createHash('sha256').update(SYSTEM_PROMPT).digest('hex').slice(0, 16);

let client: Anthropic | null = null;

function getClient(): Anthropic | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  if (!client) client = new Anthropic({ apiKey });
  return client;
}

/** Whether names can be generated at all (an Anthropic API key is set). */
export function sessionNamerAvailable(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export interface SessionToName {
  /** Stride's activity type: RIDE, RUN, SWIM… */
  sport: string;
  name: string;
  description?: string;
  /** Stride's coach comments, oldest first. */
  comments?: string[];
  steps?: Array<PlannedStep | PlannedStepGroup> | null;
  plannedDurationSeconds?: number | null;
  plannedDistanceMeters?: number | null;
  plannedIntensity?: number | null;
}

/** The session as the model reads it. */
export function describeSession(session: SessionToName): string {
  const lines = [`Sport: ${session.sport || 'unknown'}`, `Current name: ${session.name || '(none)'}`];
  lines.push(`Description: ${session.description?.trim() || '(none)'}`);
  const comments = (session.comments ?? []).filter((c) => c.trim());
  lines.push(comments.length ? `Coach comments:\n${comments.map((c) => `- ${c.trim()}`).join('\n')}` : 'Coach comments: (none)');
  if (session.plannedDurationSeconds) lines.push(`Planned duration: ${Math.round(session.plannedDurationSeconds / 60)} minutes`);
  if (session.plannedDistanceMeters) lines.push(`Planned distance: ${(session.plannedDistanceMeters / 1000).toFixed(1)} km`);
  if (session.plannedIntensity) lines.push(`Planned intensity factor: ${session.plannedIntensity.toFixed(2)}`);
  lines.push(session.steps?.length ? `Steps:\n${JSON.stringify(session.steps)}` : 'Steps: (none)');
  return lines.join('\n\n');
}

/** A usable title from the model's answer, or null. */
export function cleanName(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/\.$/, '')
    .trim();
  if (!name || name.length > MAX_NAME_LENGTH || /[\r\n]/.test(name)) return null;
  return name;
}

function cacheKey(input: string): string {
  const hash = createHash('sha256').update(`${getWorkoutModel()}\n${PROMPT_HASH}\n${input}`).digest('hex');
  return `${CACHE_KEY_PREFIX}${hash}`;
}

/**
 * A name for a planned session, or null for no rename.
 * @throws when the Anthropic call fails, so the caller can retry.
 */
export async function nameSession(session: SessionToName): Promise<string | null> {
  const anthropic = getClient();
  if (!anthropic) return null;

  const input = describeSession(session);
  const key = cacheKey(input);
  const cached = await redisGetJson<{ name: string | null }>(key);
  if (cached) return cached.name;

  logApiCall('Anthropic', `session-name (model=${getWorkoutModel()})`, 'beta.messages.parse');
  const message = await anthropic.beta.messages.parse(
    {
      model: getWorkoutModel(),
      // Sonnet 5.5 thinks by default; the cap leaves room for it.
      max_tokens: 4096,
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: input }],
      output_config: {
        effort: 'low',
        format: betaZodOutputFormat(NameSchema),
      },
    },
    REQUEST_OPTIONS
  );

  if (message.stop_reason === 'refusal' || message.stop_reason === 'max_tokens') {
    logWarn(SCOPE, `No name for "${session.name}": the response stopped with ${message.stop_reason}`);
    return null;
  }
  const raw = message.parsed_output?.name ?? null;
  const name = cleanName(raw);
  if (raw !== null && name === null) logWarn(SCOPE, `Unusable name for "${session.name}": ${JSON.stringify(raw)}`);
  await redisSetJson(key, { name }, CACHE_TTL_SECONDS);
  return name;
}

/**
 * Reset the cached client. Test-only.
 * @internal
 */
export function _resetSessionNamerClientForTesting(): void {
  client = null;
}
