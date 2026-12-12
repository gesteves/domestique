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

/**
 * A path on this site to return to after sign-in, from a `next` parameter.
 * Anything else (another site, `//host`, a backslash trick) gives null.
 */
export function safeReturnPath(raw: string | undefined): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  return raw;
}
