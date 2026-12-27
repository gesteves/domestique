import { describe, it, expect } from 'vitest';
import { hasProjectSource, withProjectPaths } from '../../scripts/upload-source-maps.mjs';

const FILE = '.next/server/chunks/a.js';

describe('upload-source-maps', () => {
  it('makes the source paths of a sectioned map relative to the project', () => {
    const map = {
      version: 3,
      sources: [],
      sections: [
        { offset: { line: 0, column: 5 }, map: { version: 3, sources: ['../../../src/clients/intervals.ts'], mappings: 'AAAA' } },
        { offset: { line: 1, column: 0 }, map: { version: 3, sources: ['turbopack:///[turbopack]/runtime.ts', null], mappings: '' } },
      ],
    };

    const fixed = withProjectPaths(map, FILE);

    expect(fixed.sections[0]).toEqual({
      offset: { line: 0, column: 5 },
      map: { version: 3, sources: ['src/clients/intervals.ts'], mappings: 'AAAA' },
    });
    expect(fixed.sections[1].map.sources).toEqual(['turbopack:///[turbopack]/runtime.ts', null]);
    expect(hasProjectSource(fixed)).toBe(true);
  });

  it('handles a map without sections', () => {
    const fixed = withProjectPaths({ version: 3, sources: ['../../../node_modules/zod/index.js'] }, FILE);
    expect(fixed.sources).toEqual(['node_modules/zod/index.js']);
    expect(hasProjectSource(fixed)).toBe(false);
  });
});
