import { describe, it, expect, vi } from 'vitest';
import { RegistryCache } from '../../src/users/registry-cache.js';

describe('RegistryCache', () => {
  function setup(maxEntries = 2, idleMs = 1000) {
    let now = 0;
    const cache = new RegistryCache<string>({ maxEntries, idleMs, now: () => now });
    return { cache, advance: (ms: number) => (now += ms) };
  }

  it('builds once per key and reuses the value', async () => {
    const { cache } = setup();
    const build = vi.fn(async () => 'a');
    expect(await cache.get('a', build)).toBe('a');
    expect(await cache.get('a', build)).toBe('a');
    expect(build).toHaveBeenCalledOnce();
  });

  it('shares one build between concurrent gets', async () => {
    const { cache } = setup();
    let resolve!: (v: string) => void;
    const build = vi.fn(() => new Promise<string>((r) => (resolve = r)));
    const both = Promise.all([cache.get('a', build), cache.get('a', build)]);
    resolve('a');
    expect(await both).toEqual(['a', 'a']);
    expect(build).toHaveBeenCalledOnce();
  });

  it('keeps values per key apart', async () => {
    const { cache } = setup();
    expect(await cache.get('a', async () => 'value-a')).toBe('value-a');
    expect(await cache.get('b', async () => 'value-b')).toBe('value-b');
  });

  it('rebuilds after invalidate', async () => {
    const { cache } = setup();
    await cache.get('a', async () => 'old');
    cache.invalidate('a');
    expect(await cache.get('a', async () => 'new')).toBe('new');
  });

  it('evicts the least recently used entry beyond the limit', async () => {
    const { cache } = setup(2);
    await cache.get('a', async () => 'a');
    await cache.get('b', async () => 'b');
    await cache.get('a', async () => 'unused'); // touch a
    await cache.get('c', async () => 'c'); // evicts b
    expect(cache.size).toBe(2);
    expect(await cache.get('a', async () => 'rebuilt')).toBe('a');
    expect(await cache.get('b', async () => 'rebuilt')).toBe('rebuilt');
  });

  it('drops entries left unused past the idle time', async () => {
    const { cache, advance } = setup(5, 1000);
    await cache.get('a', async () => 'old');
    advance(1001);
    expect(await cache.get('a', async () => 'new')).toBe('new');
  });

  it('does not cache a failed build', async () => {
    const { cache } = setup();
    await expect(cache.get('a', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await cache.get('a', async () => 'ok')).toBe('ok');
  });
});
