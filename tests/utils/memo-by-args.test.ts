import { describe, it, expect, vi } from 'vitest';
import { memoizeByArgs } from '../../src/utils/memo.js';

describe('memoizeByArgs', () => {
  it('caches per arguments until the time is up, and never caches a failure', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn(async (a: number, b?: number) => `${a}/${b}`);
      const read = memoizeByArgs(fetcher, 1000);

      expect(await Promise.all([read(1, 2), read(1, 2), read(1, 3)])).toEqual(['1/2', '1/2', '1/3']);
      expect(fetcher).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(1001);
      fetcher.mockRejectedValueOnce(new Error('down'));
      await expect(read(1, 2)).rejects.toThrow('down');
      expect(await read(1, 2)).toBe('1/2');
    } finally {
      vi.useRealTimers();
    }
  });
});
