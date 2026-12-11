import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(import.meta.dirname, '../../src');

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

const files = tsxFiles(SRC).map((path) => ({ path: path.slice(SRC.length + 1), text: readFileSync(path, 'utf8') }));
const used = new Set(files.flatMap(({ text }) => [...text.matchAll(/<(wa-[a-z-]+)/g)].map((m) => m[1])));

describe('Web Awesome tags in JSX', () => {
  it('each carries suppressHydrationWarning first, since elements set their own attributes on upgrade', () => {
    const missing = files.flatMap(({ path, text }) =>
      [...text.matchAll(/(?<!`)<(wa-[a-z-]+)(?![a-z-])(?!\s+suppressHydrationWarning\b)/g)].map((m) => `${path}: <${m[1]}>`),
    );
    expect(missing).toEqual([]);
  });

  it('each is registered in web-awesome.tsx and typed in web-awesome.d.ts', () => {
    expect(used.size).toBeGreaterThan(0);
    const loader = readFileSync(join(SRC, 'components/web-awesome.tsx'), 'utf8');
    const types = readFileSync(join(SRC, 'types/web-awesome.d.ts'), 'utf8');
    for (const tag of used) {
      const name = tag.slice(3);
      expect(loader, tag).toContain(`/dist/components/${name}/${name}.js'`);
      expect(types, tag).toContain(`'${tag}': Hydrated<'${tag}'>`);
    }
  });
});
