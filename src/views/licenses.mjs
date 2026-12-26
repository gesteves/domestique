// The licenses of the packages bundled into a view. Most ask for their notice
// to go along with every copy, and minifying strips it, so the build puts them
// all in a comment at the top of the page.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Code or data copied into src/ rather than installed: the package whose license file covers it too. */
const COPIED = { 'zwift-data': 'zwiftmap (the colors around the Zwift maps; https://github.com/andipaetzold/zwiftmap)' };

/** The folder of the installed package a module belongs to, or null for our own code. */
export function packageDir(id) {
  const path = id.replace(/^\0/, '').split('?')[0];
  const match = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(path);
  return match && existsSync(join(match[1], 'package.json')) ? match[1] : null;
}

/** One package's title (name and version) and license text. */
function notice(dir) {
  const { name, version, license } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8'));
  const files = readdirSync(dir).filter((file) => /^(licen[cs]e|copying|notice)/i.test(file)).sort();
  const text = files.map((file) => readFileSync(join(dir, file), 'utf-8').trim()).join('\n\n');
  const title = [`${name} ${version}`, COPIED[name]].filter(Boolean).join(', and ');
  return { title, text: text || `License: ${license ?? 'not stated'}` };
}

/** An HTML comment with the notice of each package. Packages with the very same text share it. */
export function licenseComment(dirs) {
  const titles = new Map();
  for (const { title, text } of [...new Set(dirs)].sort().map(notice)) titles.set(text, [...(titles.get(text) ?? []), title]);
  const notices = [...titles].map(([text, names]) => `${names.join('\n')}\n\n${text}`);
  // Nothing in a license may end the comment early.
  const text = notices.join(`\n\n${'='.repeat(72)}\n\n`).replace(/--(!?)>/g, '- -$1>');
  return `<!--\nThis page includes the following software.\n\n${text}\n-->`;
}

/** Vite plugin: collects the packages in the bundle, then writes their licenses into the page. */
export function licenses(page) {
  const dirs = new Set();
  return {
    name: 'view-licenses',
    // Before vite-plugin-singlefile, which removes the chunks once they're inlined.
    generateBundle: {
      order: 'pre',
      handler(_options, bundle) {
        dirs.clear();
        // Stylesheets don't show up in the chunks' modules, so take every module
        // that was loaded for those, and only the code that's left after tree-shaking.
        const css = [...this.getModuleIds()].filter((id) => /\.css(\?|$)/.test(id));
        const code = Object.values(bundle).flatMap((output) =>
          output.type === 'chunk' ? Object.entries(output.modules).filter(([, m]) => m.renderedLength > 0).map(([id]) => id) : []
        );
        for (const dir of [...css, ...code].map(packageDir)) if (dir) dirs.add(dir);
      },
    },
    writeBundle(options) {
      const file = join(options.dir ?? dirname(options.file), page);
      const html = readFileSync(file, 'utf-8');
      writeFileSync(file, html.replace(/^<!doctype html>/i, (doctype) => `${doctype}\n${licenseComment([...dirs])}`));
    },
  };
}
