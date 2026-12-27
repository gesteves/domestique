import { describe, it, expect } from 'vitest';
import { nullNonFinite } from '../../src/utils/non-finite.js';

describe('nullNonFinite', () => {
  it('replaces non-finite numbers sent as text, at any depth', () => {
    expect(nullNonFinite({ a: 'NaN', b: [{ c: 'Infinity', d: 1 }], data: [1, '-Infinity', null] })).toEqual({
      a: null,
      b: [{ c: null, d: 1 }],
      data: [1, null, null],
    });
  });

  it('keeps text that people wrote', () => {
    const activity = { name: 'Infinity', description: 'NaN', tags: ['NaN'], type: 'Ride' };
    expect(nullNonFinite(structuredClone(activity))).toEqual(activity);
  });

  it('passes null and undefined through', () => {
    expect(nullNonFinite(null)).toBeNull();
    expect(nullNonFinite(undefined)).toBeUndefined();
  });
});
