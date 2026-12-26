import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
// @ts-expect-error: a plain JavaScript build script
import { licenseComment, packageDir } from '../../src/views/licenses.mjs';

const modules = join(process.cwd(), 'node_modules');

describe('view licenses', () => {
  it('finds the package a module belongs to', () => {
    expect(packageDir(join(modules, 'leaflet/dist/leaflet-src.js'))).toBe(join(modules, 'leaflet'));
    expect(packageDir(`\0${join(modules, '@modelcontextprotocol/ext-apps/dist/src/app.js')}?commonjs`)).toBe(join(modules, '@modelcontextprotocol/ext-apps'));
    expect(packageDir(join(process.cwd(), 'src/views/workout/map.tsx'))).toBeNull();
  });

  it('puts each license in one HTML comment, once', () => {
    const comment: string = licenseComment([join(modules, 'zwift-data'), join(modules, 'leaflet'), join(modules, 'leaflet')]);
    expect(comment.match(/Volodymyr Agafonkin/g)).toHaveLength(1);
    expect(comment).toContain('Copyright (c) 2021 Andi Pätzold');
    expect(comment).toContain('zwiftmap');
    expect(comment.indexOf('-->')).toBe(comment.length - 3);
  });
});
