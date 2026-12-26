import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/server';
import { RESOURCE_MIME_TYPE, registerAppResource } from '@modelcontextprotocol/ext-apps/server';
import { logWarn } from '../utils/logger.js';

/**
 * MCP Apps views: the interactive UIs some tools show in Claude and ChatGPT.
 * Each view is one self-contained HTML file that Vite builds from
 * src/views/<name>/ into src/views/dist/ (`npm run build:views`). A tool names
 * its view in `_meta.ui.resourceUri`; the host reads the HTML through
 * `resources/read` and renders it in a sandboxed iframe. Clients without
 * MCP Apps ignore both and keep getting the tool's JSON.
 */
export const VIEWS = {
  workout: { title: 'Workout chart' },
  'training-load': { title: 'Training load chart' },
  curve: { title: 'Best efforts curve' },
  today: { title: "Today's summary card" },
  weather: { title: 'Weather forecast' },
} as const;

export type ViewName = keyof typeof VIEWS;

export function viewUri(name: ViewName): string {
  return `ui://domestique/${name}.html`;
}

/** Where the built views live: traced into the standalone build by next.config.ts. */
const DIST_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'views', 'dist');

const htmlCache = new Map<ViewName, Promise<string>>();

async function readViewHtml(name: ViewName): Promise<string> {
  let html = htmlCache.get(name);
  if (!html) {
    html = readFile(join(DIST_DIR, `${name}.html`), 'utf-8');
    // Outside production, reread each time, so a rebuilt view shows up without a restart.
    if (process.env.NODE_ENV === 'production') htmlCache.set(name, html);
  }
  try {
    return await html;
  } catch (error) {
    htmlCache.delete(name);
    logWarn('Views', `View ${name} isn't built; run npm run build:views`, error);
    return MISSING_VIEW_HTML;
  }
}

const MISSING_VIEW_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"></head>' +
  '<body style="margin:0;background:transparent;font:14px system-ui;color:#888">This chart isn’t available right now.</body></html>';

/**
 * The public URL of the MCP endpoint a request came in on: Claude derives
 * each connector's sandbox origin from it. Behind a proxy (Fly), the
 * forwarded headers carry the scheme and host the client used.
 */
export function publicMcpUrl(request: Request): string {
  const url = new URL(request.url);
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ?? url.protocol.replace(/:$/, '');
  // The forwarded host replaces the whole authority, port included: the
  // internal request URL carries the app's own port, which the client never saw.
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ?? request.headers.get('host') ?? url.host;
  return new URL(url.pathname, `${proto}://${host}`).href;
}

/**
 * The sandbox origin Claude serves this server's views from: the first 32 hex
 * characters of the SHA-256 of the server URL, under claudemcpcontent.com.
 */
export function claudeViewDomain(serverUrl: string): string {
  return `${createHash('sha256').update(serverUrl).digest('hex').slice(0, 32)}.claudemcpcontent.com`;
}

export interface ViewResourceOptions {
  /** The public MCP endpoint URL, for the sandbox domain. Omitted, hosts pick their own. */
  serverUrl?: string;
  /** Public Mapbox token for the workout view's outdoor maps. Without it, they show the route alone. */
  mapboxToken?: string | null;
}

/** Where the workout view's map images come from. */
const ZWIFT_MAPS_ORIGIN = 'https://cdn.zwift.com';
const MAPBOX_ORIGIN = 'https://api.mapbox.com';

/**
 * Put the Mapbox token in the page, where the view reads it. A host may drop
 * a result's `_meta`, but it always renders the HTML.
 */
function withMapboxToken(html: string, token: string): string {
  return html.replace(/<head>/i, (head) => `${head}<meta name="mapbox-token" content="${token}">`);
}

/**
 * Register every view as a `ui://` resource. Views draw only what their tool
 * returns or calls, so the content security policy allows no outside origins,
 * except for the map images in the workout view; fonts come from the host.
 */
export function registerViewResources(server: McpServer, options: ViewResourceOptions = {}): void {
  const domain = options.serverUrl ? claudeViewDomain(options.serverUrl) : undefined;
  const { mapboxToken } = options;
  for (const name of Object.keys(VIEWS) as ViewName[]) {
    const uri = viewUri(name);
    const hasMap = name === 'workout';
    const csp = hasMap ? { resourceDomains: [ZWIFT_MAPS_ORIGIN, ...(mapboxToken ? [MAPBOX_ORIGIN] : [])] } : {};
    const ui = { prefersBorder: false, csp, ...(domain ? { domain } : {}) };
    const read = async () => {
      const html = await readViewHtml(name);
      return hasMap && mapboxToken ? withMapboxToken(html, mapboxToken) : html;
    };
    registerAppResource(server, VIEWS[name].title, uri, { mimeType: RESOURCE_MIME_TYPE, _meta: { ui } }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: await read(), _meta: { ui } }],
    }));
  }
}
