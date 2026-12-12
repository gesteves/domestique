/**
 * Response builder for MCP tools.
 *
 * Per the 2026-07-28 MCP spec, tools that declare an `outputSchema` MUST return
 * `structuredContent` that conforms to that schema. We do that by making the
 * handler's return value BE structuredContent — no envelope, no wrapper.
 *
 * - `structuredContent` is the typed data payload (validates against outputSchema).
 *   Tools that produce contextual hints declare an optional `hints: string[]`
 *   field in their schema; we inject the hints there so they reach modern
 *   clients that only forward structuredContent to the model.
 * - `content` carries a serialized JSON copy of structuredContent. The spec
 *   says tools SHOULD do this; it keeps clients that don't read
 *   structuredContent working. Pure JSON — no narration mixed in.
 * - `_meta` carries out-of-band metadata not meant for the model: dev-mode
 *   token counts, ChatGPT widget data, etc. Clients are not required to forward
 *   `_meta` to the model.
 */

import { countTokens } from './token-counter.js';

/**
 * Whether an array is a numeric series: every element is a number or null,
 * and at least one is a number. Its nulls are gaps whose positions matter.
 */
function isNumericSeries(arr: unknown[]): boolean {
  let hasNumber = false;
  for (const item of arr) {
    if (typeof item === 'number') hasNumber = true;
    else if (item !== null) return false;
  }
  return hasNumber;
}

/** The key of a stream channel's samples (see utils/streams.ts). */
const SERIES_KEY = 'values';

/** Whether a value is a non-empty array of nothing but nulls. */
function isAllNull(value: unknown): value is null[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => item === null);
}

/**
 * Recursively removes null and undefined values from an object or array.
 * This reduces token usage and lets schemas mark fields optional rather than
 * nullable. Nulls inside a numeric series (e.g. a stream channel's values)
 * are kept, since removing them would shift every later value.
 */
export function removeNullFields<T>(obj: T): T {
  if (obj === null || obj === undefined) {
    return obj;
  }

  if (Array.isArray(obj)) {
    if (isNumericSeries(obj)) {
      return obj;
    }
    return obj
      .map((item) => removeNullFields(item))
      .filter((item) => item !== null && item !== undefined) as T;
  }

  if (typeof obj === 'object') {
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (value !== null && value !== undefined) {
        // A stream channel's `values` keep their length even when the
        // window recorded nothing: they line up index by index with the others.
        cleaned[key] = key === SERIES_KEY && isAllNull(value) ? value : removeNullFields(value);
      }
    }
    return cleaned as T;
  }

  return obj;
}

export interface ResponseBuilderOptions {
  /** The data payload that becomes structuredContent (must be a JSON object). */
  data: Record<string, unknown>;
  /** Optional metadata for ChatGPT widgets. Surfaced via _meta, not visible to the model. */
  widgetMeta?: Record<string, unknown>;
  /**
   * Optional actionable next-step suggestions. Injected into structuredContent
   * as `hints`. The corresponding tool's outputSchema must declare `hints`
   * for validation to pass.
   */
  hints?: string[];
}

export interface ToolResponse {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

/**
 * Builds a tool response with structured content per the 2026-07-28 MCP spec.
 *
 * The handler's data becomes structuredContent directly (nulls stripped), with
 * any hints injected as its `hints` field; `content` carries the same payload
 * serialized as JSON. Debug info and widget data live in _meta where clients
 * can choose whether to forward them.
 */
export async function buildToolResponse(options: ResponseBuilderOptions): Promise<ToolResponse> {
  const { data, widgetMeta, hints } = options;

  const cleanedData = removeNullFields(data);
  const payload: Record<string, unknown> =
    hints && hints.length > 0 ? { ...cleanedData, hints } : cleanedData;
  const jsonText = JSON.stringify(payload, null, 2);

  const response: ToolResponse = {
    content: [{ type: 'text', text: jsonText }],
    structuredContent: payload,
  };

  // Build _meta from optional sources. Skip the field entirely if empty.
  const meta: Record<string, unknown> = {};
  if (widgetMeta) {
    Object.assign(meta, widgetMeta);
  }
  const tokenCount = await countTokens(jsonText);
  if (tokenCount !== null) {
    meta.token_count = tokenCount;
  }
  if (Object.keys(meta).length > 0) {
    response._meta = meta;
  }

  return response;
}

/**
 * Builds an empty-result response. Used when the tool has nothing to return
 * (e.g., no workouts in the queried range).
 */
export function buildEmptyResponse(resourceType: string, narration?: string): ToolResponse {
  const message = `No ${resourceType} found.`;
  return {
    content: [{ type: 'text', text: narration || message }],
    structuredContent: { message },
  };
}
