/**
 * Optional MCP request logging.
 *
 * When LOG_MCP_REQUESTS=true, logs the JSON-RPC method, the tool name (for
 * tools/call), and any client-supplied `_meta` field. Useful for inspecting
 * what different MCP clients (Claude, ChatGPT, etc.) include in `_meta` —
 * ChatGPT documents its `_meta` payload, but Claude's is undocumented.
 *
 * Tool arguments are logged with their secrets and free text left out: a
 * URL or token (the private TrainerRoad feed URL) is redacted, and prose the
 * athlete wrote (comments, descriptions) is logged as its length only.
 */

import { logInfo } from './logger.js';

interface JsonRpcMessage {
  method?: string;
  id?: unknown;
  params?: Record<string, unknown>;
}

export function isMcpRequestLoggingEnabled(): boolean {
  return process.env.LOG_MCP_REQUESTS === 'true';
}

export function logMcpRequest(body: unknown): void {
  if (!isMcpRequestLoggingEnabled()) return;
  if (!body) return;

  const messages = Array.isArray(body) ? body : [body];

  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    const m = msg as JsonRpcMessage;
    if (!m.method) continue;

    const params = (m.params ?? {}) as Record<string, unknown>;
    const summary: Record<string, unknown> = {
      method: m.method,
      id: m.id,
    };

    if (m.method === 'tools/call') {
      summary.tool = params.name;
      summary.arguments = redactArguments(params.arguments);
    } else if (m.method === 'initialize') {
      summary.protocolVersion = params.protocolVersion;
      summary.clientInfo = params.clientInfo;
      summary.capabilities = params.capabilities;
    }

    if (params._meta !== undefined) {
      summary.meta = params._meta;
    }

    logInfo('MCP Request', JSON.stringify(summary, null, 2));
  }
}

/** Arguments that hold a secret. */
const SECRET_ARGUMENTS = new Set(['url', 'token', 'api_key', 'key', 'password', 'secret']);
/** Arguments that hold the athlete's own words. */
const PROSE_ARGUMENTS = new Set(['comment', 'comments', 'description', 'structure', 'notes']);

/** Tool arguments as they're safe to log. */
export function redactArguments(args: unknown): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  return Object.fromEntries(
    Object.entries(args as Record<string, unknown>).map(([key, value]) => {
      if (SECRET_ARGUMENTS.has(key.toLowerCase())) return [key, '[redacted]'];
      if (PROSE_ARGUMENTS.has(key.toLowerCase()) && typeof value === 'string') return [key, `[${value.length} characters]`];
      if (typeof value === 'string' && /^(https?|webcal):\/\//i.test(value.trim())) return [key, '[redacted URL]'];
      return [key, value];
    })
  );
}
