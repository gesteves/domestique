import { getConfig } from '../auth/middleware.js';
import { mcpResourceUrl } from '../auth/better-auth.js';

/** The URL to add as a connector in Claude or ChatGPT. */
export function mcpConnectorUrl(): string {
  const baseUrl = getConfig().auth?.baseUrl ?? 'http://localhost:3000';
  return mcpResourceUrl(baseUrl);
}

/** The path of a task's own page on the settings site. */
export function routineSettingsPath(id: string): string {
  return `/settings/tasks/${encodeURIComponent(id)}`;
}

/** The full URL of a task's own page, where the athlete adds its trigger URL and token. */
export function routineSettingsUrl(baseUrl: string, id: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${routineSettingsPath(id)}`;
}

/** A page's search parameters, as Next.js passes them: repeated ones are arrays. */
export type SearchParams = Record<string, string | string[] | undefined>;

/** A search parameter's single value: the first, when it was repeated. */
export function param(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * A path on this site to return to after sign-in, from a `next` parameter.
 * Anything else (another site, `//host`, a backslash trick, or a tab or
 * newline, which browsers drop, so `/\t/host` becomes `//host`) gives null.
 */
export function safeReturnPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  const base = 'https://domestique.invalid';
  return new URL(raw, base).origin === base ? raw : null;
}

/** A message for a search parameter's value, from the page's own messages only. */
export function messageFor<T>(messages: Record<string, T>, value: string | string[] | undefined): T | undefined {
  const key = param(value);
  return key !== undefined && Object.hasOwn(messages, key) ? messages[key] : undefined;
}
