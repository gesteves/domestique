import { ApiError, type ErrorContext } from '../errors/index.js';
import { logApiError } from '../utils/logger.js';

/**
 * Default per-request timeout for outbound API calls. Covers the whole
 * exchange (connect, headers, and reading the body), so a stalled upstream
 * fails the tool call with a retryable network error instead of hanging it.
 */
export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

/**
 * Build the abort signal for an outbound request. Exposed so clients that call
 * `fetch` directly (e.g. Whoop) apply the same timeout.
 */
export function requestTimeoutSignal(timeoutMs: number = DEFAULT_HTTP_TIMEOUT_MS): AbortSignal {
  return AbortSignal.timeout(timeoutMs);
}

/**
 * Turn fetch's timeout abort into an Error whose message says what happened
 * ("The operation was aborted due to timeout" is unhelpful in tool output).
 */
export function describeFetchError(error: unknown, timeoutMs: number = DEFAULT_HTTP_TIMEOUT_MS): Error | undefined {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return new Error(`request timed out after ${Math.round(timeoutMs / 1000)}s`);
  }
  return error instanceof Error ? error : undefined;
}

/**
 * Where a request may be redirected: `'error'` refuses any redirect, and a
 * host set follows HTTPS redirects only to those hosts (or the request's own).
 * Leave it unset to follow redirects anywhere, fetch's default.
 */
export type RedirectPolicy = 'error' | { hosts: ReadonlySet<string> };

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

/**
 * `fetch` with a {@link RedirectPolicy}. A redirect the policy refuses throws
 * an Error whose message names no URL, since feed URLs carry secrets.
 */
export async function fetchWithRedirectPolicy(url: string, init: RequestInit, policy?: RedirectPolicy): Promise<Response> {
  if (policy === undefined) return fetch(url, init);
  if (policy === 'error') return fetch(url, { ...init, redirect: 'error' });
  const origin = new URL(url).hostname;
  let current = url;
  for (let hop = 0; ; hop++) {
    const response = await fetch(current, { ...init, redirect: 'manual' });
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => {});
    if (!location || hop >= MAX_REDIRECTS) throw new Error('too many redirects, or a redirect with no location');
    const next = new URL(location, current);
    if (next.protocol !== 'https:' || (next.hostname !== origin && !policy.hosts.has(next.hostname))) {
      throw new Error(`redirected to a host that isn't allowed (${next.hostname})`);
    }
    current = next.toString();
  }
}

/** Thrown by {@link readTextCapped} when a body is over its limit. */
export class ResponseTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`response is larger than ${Math.round(maxBytes / (1024 * 1024))} MB`);
    this.name = 'ResponseTooLargeError';
  }
}

/** A response body as text, refusing more than `maxBytes` of it. */
export async function readTextCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ResponseTooLargeError(maxBytes);
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new ResponseTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface HttpRequestOptions {
  url: string;
  /** Where the request may be redirected; see {@link RedirectPolicy}. */
  redirect?: RedirectPolicy;
  /** Largest response body read by {@link httpRequestText}; unset for no limit. */
  maxBytes?: number;
  /** Per-request timeout in ms. Defaults to {@link DEFAULT_HTTP_TIMEOUT_MS}. */
  timeoutMs?: number;
  /**
   * What to log in place of `url` on failure. Set this when the URL itself is
   * a secret (e.g. TrainerRoad's private calendar feed URL). Credential query
   * parameters such as Google's `key=` are redacted automatically either way.
   */
  logUrl?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  context: ErrorContext;
  /**
   * Build a client-specific ApiError subclass from a non-2xx response.
   * Receives the HTTP status, error context, and response body text (may be undefined on read failure).
   */
  toHttpError: (status: number, context: ErrorContext, body: string | undefined) => ApiError;
  /**
   * Build a client-specific ApiError subclass for network failures (fetch threw).
   */
  toNetworkError: (context: ErrorContext, original?: Error) => ApiError;
}

/**
 * Perform the underlying fetch and translate connection failures into the caller's ApiError type.
 */
async function performFetch(opts: HttpRequestOptions): Promise<Response> {
  const method = opts.method ?? 'GET';
  const timeoutMs = opts.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  try {
    return await fetchWithRedirectPolicy(
      opts.url,
      { method, headers: opts.headers, body: opts.body, signal: requestTimeoutSignal(timeoutMs) },
      opts.redirect
    );
  } catch (error) {
    const networkError = opts.toNetworkError(opts.context, describeFetchError(error, timeoutMs));
    logApiError(networkError, { method, url: opts.logUrl ?? opts.url });
    throw networkError;
  }
}

/**
 * If the response is non-2xx, read the body for diagnostic context and throw the
 * caller's ApiError type. Otherwise no-op so the caller can read the body itself.
 */
async function throwIfNotOk(response: Response, opts: HttpRequestOptions): Promise<void> {
  if (response.ok) return;

  let body: string | undefined;
  try {
    body = await response.text();
  } catch {
    body = undefined;
  }

  const httpError = opts.toHttpError(response.status, opts.context, body);
  logApiError(httpError, {
    method: opts.method ?? 'GET',
    url: opts.logUrl ?? opts.url,
    statusCode: response.status,
    responseBody: body,
  });
  throw httpError;
}

/**
 * Perform an HTTP request and parse the response as JSON.
 * Used by clients whose APIs return JSON on success (Intervals.icu, Whoop, Google).
 */
export async function httpRequestJson<T>(opts: HttpRequestOptions): Promise<T> {
  const response = await performFetch(opts);
  await throwIfNotOk(response, opts);
  return response.json() as Promise<T>;
}

/**
 * Perform an HTTP request and return the response body as text.
 * Used by callers that handle parsing themselves (TrainerRoad returns iCal text).
 */
export async function httpRequestText(opts: HttpRequestOptions): Promise<string> {
  const response = await performFetch(opts);
  await throwIfNotOk(response, opts);
  if (opts.maxBytes === undefined) return response.text();
  try {
    return await readTextCapped(response, opts.maxBytes);
  } catch (error) {
    const networkError = opts.toNetworkError(opts.context, describeFetchError(error, opts.timeoutMs));
    logApiError(networkError, { method: opts.method ?? 'GET', url: opts.logUrl ?? opts.url });
    throw networkError;
  }
}

/**
 * Perform an HTTP request and discard the response body.
 * Used for DELETE and any method whose response payload is irrelevant.
 */
export async function httpRequestVoid(opts: HttpRequestOptions): Promise<void> {
  const response = await performFetch(opts);
  await throwIfNotOk(response, opts);
}
