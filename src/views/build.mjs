// Builds each MCP Apps view (src/views/<name>.html) into one self-contained
// HTML file in src/views/dist/, which src/tools/views.ts serves as a ui://
// resource. `--watch` rebuilds on change, for `npm run dev`; names after the
// flags build only those views.
//
// Each view is its own build: vite-plugin-singlefile inlines every script and
// stylesheet into the page, which only works with a single entry.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { licenses } from './licenses.mjs';
import { zwiftTracks } from './zwift-tracks.mjs';

const VIEWS = ['workout', 'training-load', 'curve', 'today', 'weather', 'zwift-routes', 'planned-workout'];
const root = dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');
// `node build.mjs curve today` builds only those views.
const only = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));

for (const view of only.length ? VIEWS.filter((v) => only.includes(v)) : VIEWS) {
  await build({
    configFile: false,
    root,
    base: './',
    logLevel: 'warn',
    plugins: [react(), ...(view === 'zwift-routes' ? [zwiftTracks()] : []), viteSingleFile({ removeViteModuleLoader: true }), licenses(`${view}.html`)],
    build: {
      // Browsers with native light-dark(): left alone, it follows the host's theme
      // (color-scheme on <html>); the transpiled fallback follows the OS instead.
      cssTarget: ['chrome123', 'edge123', 'firefox120', 'safari17.5'],
      outDir: join(root, 'dist'),
      emptyOutDir: false,
      rollupOptions: { input: join(root, `${view}.html`) },
      watch: watch ? {} : null,
    },
  });
  if (!watch) process.stdout.write(`Built view ${view}\n`);
}
