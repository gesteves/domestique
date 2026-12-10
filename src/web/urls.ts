import { getConfig } from '../auth/middleware.js';
import { mcpResourceUrl } from '../auth/better-auth.js';

/** The URL to add as a connector in Claude or ChatGPT. */
export function mcpConnectorUrl(): string {
  const baseUrl = getConfig().auth?.baseUrl ?? 'http://localhost:3000';
  return mcpResourceUrl(baseUrl);
}
