// Uploads the server's source maps to Bugsnag, so its stack traces show our
// files and lines, not the compiled chunks. The image build runs this right
// after `next build`: maps only fit the build they came from. The server
// can't use them itself, since one map takes about 200 MB of memory to read.
//
//   BUGSNAG_API_KEY=... APP_VERSION=... node scripts/upload-source-maps.mjs
//
// Does nothing without both. A failed upload is reported but never fails the
// build: it only makes stack traces harder to read.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { request } from 'node:https';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';

const UPLOAD_URL = 'https://upload.bugsnag.com/sourcemap';
const SERVER_DIR = '.next/server';
const CONCURRENCY = 6;
const ATTEMPTS = 3;
const TIMEOUT_MS = 30_000;

/** Make a map's source paths relative to the project ("../../../src/x.ts" → "src/x.ts"). */
export function withProjectPaths(map, mapFile) {
  const resolve = (source) =>
    source && !/^[a-z]+:/i.test(source) ? posix.join(posix.dirname(mapFile), source) : source;
  const fix = (part) => (part.sources ? { ...part, sources: part.sources.map(resolve) } : part);
  // Turbopack writes one section per module, each with a map of its own
  return map.sections
    ? { ...fix(map), sections: map.sections.map((section) => ({ ...section, map: fix(section.map) })) }
    : fix(map);
}

/** Whether any of the map's code is ours. */
export function hasProjectSource(map) {
  return [map, ...(map.sections ?? []).map((section) => section.map)].some((part) =>
    part.sources?.some((source) => source?.startsWith('src/'))
  );
}

// Not fetch: over HTTP/2, which it picks here, Bugsnag cuts off large uploads.
async function post(form) {
  const encoded = new Request(UPLOAD_URL, { method: 'POST', body: form });
  const body = Buffer.from(await encoded.arrayBuffer());
  const headers = { 'content-type': encoded.headers.get('content-type'), 'content-length': body.length };
  return new Promise((resolve, reject) => {
    const req = request(UPLOAD_URL, { method: 'POST', headers, signal: AbortSignal.timeout(TIMEOUT_MS) }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('error', reject);
      res.on('end', () =>
        res.statusCode < 300 ? resolve() : reject(new Error(`status ${res.statusCode}: ${text.slice(0, 200)}`))
      );
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function upload(file, map, apiKey, appVersion) {
  const form = new FormData();
  form.set('apiKey', apiKey);
  form.set('appVersion', appVersion);
  // Bugsnag's notifier sends paths relative to the server's folder, as here
  form.set('minifiedUrl', file);
  form.set('overwrite', 'true');
  form.set('sourceMap', new Blob([JSON.stringify(map)]), 'chunk.js.map');
  form.set('minifiedFile', new Blob([readFileSync(file)]), 'chunk.js');
  for (let attempt = 1; ; attempt++) {
    try {
      return await post(form);
    } catch (error) {
      if (attempt === ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
}

async function main() {
  const { BUGSNAG_API_KEY: apiKey, APP_VERSION: appVersion } = process.env;
  if (!apiKey || !appVersion) {
    console.log('Source maps not uploaded: BUGSNAG_API_KEY and APP_VERSION are not both set');
    return;
  }
  const files = readdirSync(SERVER_DIR, { recursive: true })
    .filter((name) => name.endsWith('.js.map'))
    .map((name) => posix.join(SERVER_DIR, name.slice(0, -'.map'.length)))
    .filter((file) => existsSync(file));
  let uploaded = 0;
  let failed = 0;
  const worker = async () => {
    for (let file = files.pop(); file; file = files.pop()) {
      try {
        const map = withProjectPaths(JSON.parse(readFileSync(`${file}.map`, 'utf8')), file);
        if (!hasProjectSource(map)) continue;
        await upload(file, map, apiKey, appVersion);
        uploaded++;
      } catch (error) {
        failed++;
        console.warn(`Couldn't upload the source map of ${file}: ${error.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`Uploaded ${uploaded} source maps to Bugsnag for version ${appVersion}${failed ? `; ${failed} failed` : ''}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main().catch((error) => console.warn(`Source maps not uploaded: ${error.message}`));
}
