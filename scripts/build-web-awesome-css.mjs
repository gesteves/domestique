// Writes the Web Awesome CSS that src/app/globals.css imports, to generated/
// (gitignored: it comes from the Pro package). `npm run dev` and `npm run
// build` run it first; run it again after a Tailwind or Web Awesome update.
//
// 1. generated/wa-theme.css: the default theme with each nested
//    `@import url(...)` put in place. Tailwind doesn't follow those, and
//    then the layer order and the color palette are lost.
// 2. generated/base.css: the Tailwind preflight, except that its reset of
//    margin, padding and border skips Web Awesome tags. A rule on the page
//    wins over a component's `:host` rule, so the stock reset strips the
//    padding and borders of callouts, badges, dialogs and toasts. It also
//    hides each tag until it upgrades. (Not .wa-cloak: that hides the whole
//    page while any custom element is undefined, Next's route announcer too.)
//
// The tag names come from the package's custom-elements.json, so a new
// component needs no change here.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const PACKAGE = '@web.awesome.me/webawesome-pro';
const OUT = 'generated';

function inline(file, seen = new Set()) {
  if (seen.has(file)) return '';
  seen.add(file);
  return readFileSync(file, 'utf8').replace(/@import\s+url\(['"]?([^'")]+)['"]?\)\s*;/g, (_, rel) =>
    inline(resolve(dirname(file), rel), seen),
  );
}

const theme = inline(require.resolve(`${PACKAGE}/dist/styles/themes/default.css`));
if (theme.includes('@import')) throw new Error('An @import is left in the Web Awesome theme');

const manifest = require(`${PACKAGE}/dist/custom-elements.json`);
const tags = new Set();
for (const mod of manifest.modules) {
  for (const decl of mod.declarations ?? []) if (decl.tagName) tags.add(decl.tagName);
}
if (tags.size === 0) throw new Error('No tags in custom-elements.json');
const list = [...tags].sort().join(',\n    ');

const preflightPath = join(dirname(require.resolve('tailwindcss/package.json')), 'preflight.css');
const RESET = /^\*,\s*::after,\s*::before,\s*::backdrop,\s*::file-selector-button\s*\{/m;
const preflight = readFileSync(preflightPath, 'utf8');
if (!RESET.test(preflight)) throw new Error(`The universal reset isn't in ${preflightPath}`);
const patched = preflight.replace(
  RESET,
  `:where(:not(\n    ${list}\n  )),\n::after,\n::before,\n::backdrop,\n::file-selector-button {`,
);

mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/wa-theme.css`, `/* Made by scripts/build-web-awesome-css.mjs. Do not edit. */\n${theme}\n`);
writeFileSync(
  `${OUT}/base.css`,
  `/* Made by scripts/build-web-awesome-css.mjs. Do not edit. Import it in the base layer. */

/* The Tailwind preflight. The universal reset skips Web Awesome tags. */
${patched}

/* Hide each Web Awesome tag until it upgrades (src/components/web-awesome.tsx). */
:where(
    ${list}
  ):not(:defined) {
  visibility: hidden;
}
wa-dialog:not(:defined),
wa-drawer:not(:defined) {
  display: none;
}
`,
);
console.log(`Wrote ${OUT}/wa-theme.css and ${OUT}/base.css (${tags.size} Web Awesome tags)`);
