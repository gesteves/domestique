import { describe, it, expect } from 'vitest';
import { eventEndForLastDay, lastDayOfEvent } from '../../src/utils/event-dates.js';

describe('lastDayOfEvent', () => {
  it.each([
    ['one day', '2026-12-14T00:00:00', '2026-12-15T00:00:00', '2026-12-14'],
    ['several days', '2026-12-20T00:00:00', '2026-12-24T00:00:00', '2026-12-23'],
    ['across a year', '2026-12-30T00:00:00', '2027-01-01T00:00:00', '2026-12-31'],
    ['date-only values', '2026-12-14', '2026-12-16', '2026-12-15'],
    ['an end during the day', '2026-12-14T09:00:00', '2026-12-16T18:00:00', '2026-12-16'],
    ['an end equal to the start', '2026-12-14T00:00:00', '2026-12-14T00:00:00', '2026-12-14'],
    ['no end', '2026-12-14T00:00:00', undefined, '2026-12-14'],
    ['a null end', '2026-12-14T00:00:00', null, '2026-12-14'],
  ])('%s', (_name, start, end, expected) => {
    expect(lastDayOfEvent(start, end)).toBe(expected);
  });
});

describe('eventEndForLastDay', () => {
  it('is midnight on the next day, and reads back as the same last day', () => {
    expect(eventEndForLastDay('2026-12-31')).toBe('2027-01-01T00:00:00');
    expect(lastDayOfEvent('2026-12-20T00:00:00', eventEndForLastDay('2026-12-23'))).toBe('2026-12-23');
  });
});
