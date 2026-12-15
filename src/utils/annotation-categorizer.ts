/**
 * Categorize a TrainerRoad calendar annotation into one of the four
 * Intervals.icu annotation categories using Claude Haiku.
 *
 * Optional: returns null if the Anthropic API key is missing, the input has
 * no text to classify, or the API/parse call fails. Callers should default
 * to 'Note' on null.
 *
 * Results are cached in Redis (when configured) by content hash with a long
 * TTL, since the same annotation text always classifies the same way.
 */

import { createHash } from 'crypto';
import Anthropic from '@anthropic-ai/sdk';
import { logWarn, logApiCall } from './logger.js';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { AnnotationCategory } from '../types/index.js';
import { getClassifierModel, CLASSIFIER_MAX_TOKENS, CLASSIFIER_REQUEST_OPTIONS } from './classifier-model.js';
import { loadPrompt } from './load-prompt.js';
import { redisGetJson, redisSetJson } from './redis.js';

const CACHE_KEY_PREFIX = 'domestique:annotation-category:v1:';
const CACHE_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

const CategorySchema = z.object({
  category: z.enum(['Sick', 'Injured', 'Holiday', 'Note']),
});

const SYSTEM_PROMPT = loadPrompt('annotation-category.md');

let client: Anthropic | null = null;

function getClient(): Anthropic | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  if (!client) client = new Anthropic({ apiKey });
  return client;
}

// The verdict depends on the model and the system prompt as well as the
// input, so both are part of the key: switching ANTHROPIC_CLASSIFIER_MODEL or
// editing the prompt file re-classifies instead of serving stale verdicts.
const PROMPT_HASH = createHash('sha256').update(SYSTEM_PROMPT).digest('hex').slice(0, 16);

function cacheKey(name: string, description: string): string {
  // Description is part of the key so user edits invalidate the cache.
  const hash = createHash('sha256')
    .update(`${getClassifierModel()}\n${PROMPT_HASH}\n${name}\n${description}`)
    .digest('hex');
  return `${CACHE_KEY_PREFIX}${hash}`;
}

interface CategorizeInput {
  name?: string;
  description?: string;
}

/**
 * Categorize a TrainerRoad annotation. Returns the category, or null if
 * categorization is unavailable or fails.
 */
export async function categorizeAnnotation(
  input: CategorizeInput
): Promise<AnnotationCategory | null> {
  const name = input.name?.trim() ?? '';
  const description = input.description?.trim() ?? '';

  if (!name && !description) return null;

  const anthropic = getClient();
  if (!anthropic) return null;

  const key = cacheKey(name, description);

  const cached = await redisGetJson<{ category: AnnotationCategory }>(key);
  if (cached?.category) return cached.category;

  let category: AnnotationCategory | null = null;
  try {
    logApiCall('Anthropic', `annotation-categorizer (model=${getClassifierModel()})`, 'messages.parse');
    const message = await anthropic.messages.parse({
      model: getClassifierModel(),
      max_tokens: CLASSIFIER_MAX_TOKENS,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: `Title: ${name || '(none)'}\n\nDescription: ${description || '(none)'}`,
        },
      ],
      output_config: {
        effort: 'low',
        format: zodOutputFormat(CategorySchema),
      },
    }, CLASSIFIER_REQUEST_OPTIONS);
    if (message.stop_reason === 'refusal' || message.stop_reason === 'max_tokens') {
      logWarn('annotation-categorizer', `No answer: the response stopped with ${message.stop_reason}`);
      return null;
    }
    category = message.parsed_output?.category ?? null;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logWarn('annotation-categorizer', `Failed to classify annotation: ${msg}`);
    return null;
  }

  if (category) {
    await redisSetJson(key, { category }, CACHE_TTL_SECONDS);
  }
  return category;
}

/**
 * Reset the cached client. Test-only.
 * @internal
 */
export function _resetCategorizerClientForTesting(): void {
  client = null;
}
