import { describe, it, expect } from 'vitest';
import { CALENDAR_COLORS, CALENDAR_COLOR_PATTERN } from '../../src/utils/calendar-events.js';

describe('CALENDAR_COLOR_PATTERN', () => {
  it.each([...CALENDAR_COLORS, '#2196f3', '#2196F3'])('accepts %s', (color) => {
    expect(CALENDAR_COLOR_PATTERN.test(color)).toBe(true);
  });

  it.each(['', 'pink', 'Purple', 'dark blue', '2196f3', '#fff', '#2196f3ff', 'purple;'])('refuses "%s"', (color) => {
    expect(CALENDAR_COLOR_PATTERN.test(color)).toBe(false);
  });
});
