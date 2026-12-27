import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProtocolError, ProtocolErrorCode, ResourceTemplate, type McpServer } from '@modelcontextprotocol/server';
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
  'zwift-routes': { title: 'Zwift routes' },
  'planned-workout': { title: 'Planned workout' },
} as const;

export type ViewName = keyof typeof VIEWS;

/** Where the built views live: traced into the standalone build by next.config.ts. */
const DIST_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'views', 'dist');

interface BuiltView {
  html: string;
  /** Changes whenever the HTML does. */
  version: string;
}

const builtViews = new Map<ViewName, BuiltView>();

/** A view's built HTML, or null when it isn't built. */
function builtView(name: ViewName): BuiltView | null {
  const cached = builtViews.get(name);
  if (cached) return cached;
  let html: string;
  try {
    html = readFileSync(join(DIST_DIR, `${name}.html`), 'utf-8');
  } catch {
    return null;
  }
  const view = { html, version: createHash('sha256').update(html).digest('hex').slice(0, 8) };
  // Outside production, reread each time, so a rebuilt view shows up without a restart.
  if (process.env.NODE_ENV === 'production') builtViews.set(name, view);
  return view;
}

/**
 * A view's address, with its version in it (`workout.1a2b3c4d.html`). Hosts
 * keep a view's HTML by address, so without the version Claude went on showing
 * the old view after a deploy.
 */
export function viewUri(name: ViewName): string {
  const version = builtView(name)?.version;
  return `ui://domestique/${name}${version ? `.${version}` : ''}.html`;
}

function viewHtml(name: ViewName): string {
  const view = builtView(name);
  if (!view) logWarn('Views', `View ${name} isn't built; run npm run build:views`);
  return view?.html ?? MISSING_VIEW_HTML;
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

/** Where the maps' images come from. */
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
 * except for the map images in the workout and Zwift route views; fonts come from the host.
 *
 * Each view is listed at its current address. Any other version of it, or none,
 * gets the current view too: earlier chats, and clients that haven't reread
 * the tool list since a deploy, still ask for the address they know.
 */
export function registerViewResources(server: McpServer, options: ViewResourceOptions = {}): void {
  const domain = options.serverUrl ? claudeViewDomain(options.serverUrl) : undefined;
  const { mapboxToken } = options;
  const describe = (name: ViewName) => {
    // Only activities can be outdoors: the Zwift routes need no Mapbox.
    const token = name === 'workout' ? mapboxToken : null;
    const hasMap = name === 'workout' || name === 'zwift-routes';
    const csp = hasMap ? { resourceDomains: [ZWIFT_MAPS_ORIGIN, ...(token ? [MAPBOX_ORIGIN] : [])] } : {};
    // A swim's text is copied into the FORM app. Hosts may refuse; the view copes.
    const permissions = name === 'planned-workout' ? { permissions: { clipboardWrite: {} } } : {};
    const ui = { prefersBorder: false, csp, ...permissions, ...(domain ? { domain } : {}) };
    const read = async (uri: string) => {
      const html = viewHtml(name);
      const text = token ? withMapboxToken(html, token) : html;
      return { contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text, _meta: { ui } }] };
    };
    return { ui, read };
  };

  for (const name of Object.keys(VIEWS) as ViewName[]) {
    const uri = viewUri(name);
    const { ui, read } = describe(name);
    registerAppResource(server, VIEWS[name].title, uri, { mimeType: RESOURCE_MIME_TYPE, _meta: { ui } }, () => read(uri));
  }

  server.registerResource(
    'Other versions of a view',
    new ResourceTemplate('ui://domestique/{file}', { list: undefined }),
    { mimeType: RESOURCE_MIME_TYPE },
    async (uri, { file }) => {
      const name = /^([a-z-]+)(\.[0-9a-f]+)?\.html$/.exec(String(file))?.[1];
      if (!name || !Object.hasOwn(VIEWS, name)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Resource ${uri.href} not found`);
      return describe(name as ViewName).read(uri.href);
    }
  );
}
