import { describe, it, expect } from 'vitest';
import { whoopCycleDate } from '../../src/utils/whoop-cycle.js';

describe('whoopCycleDate', () => {
  const TZ = 'America/Denver';

  it.each([
    ['before midnight', '2026-07-08T04:30:00Z', '2026-07-08'], // 22:30 on the 7th
    ['just after midnight', '2026-07-08T06:20:00Z', '2026-07-08'], // 00:20 on the 8th
    ['very late', '2026-07-08T10:00:00Z', '2026-07-08'], // 04:00 on the 8th
    ['early in the evening', '2026-07-08T01:30:00Z', '2026-07-08'], // 19:30 on the 7th
  ])('belongs to the day the athlete wakes up to, for a bedtime %s', (_label, start, date) => {
    expect(whoopCycleDate({ start }, TZ)).toBe(date);
  });
});
