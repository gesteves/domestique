import { describe, it, expect } from 'vitest';
import { formatClockTime, isQuietTime, parseClockTime } from '../../src/users/quiet-hours.js';

const DENVER = 'America/Denver';
/** An instant at a Denver wall-clock time on 2026-07-09 (UTC-6). */
const denver = (clock: string) => Date.parse(`2026-07-09T${clock}:00-06:00`);

describe('isQuietTime', () => {
  const overnight = { start: '22:00', end: '07:00' };

  it.each([
    ['21:59', false],
    ['22:00', true],
    ['03:00', true],
    ['00:00', true],
    ['06:59', true],
    ['07:00', false],
    ['12:00', false],
  ])('counts %s in overnight quiet hours: %s', (clock, quiet) => {
    expect(isQuietTime(overnight, DENVER, denver(clock))).toBe(quiet);
  });

  it.each([
    ['12:59', false],
    ['13:00', true],
    ['14:30', true],
    ['15:00', false],
  ])('counts %s in same-day quiet hours: %s', (clock, quiet) => {
    expect(isQuietTime({ start: '13:00', end: '15:00' }, DENVER, denver(clock))).toBe(quiet);
  });

  it("reads the clock in the athlete's timezone, not UTC", () => {
    // 03:00 in Denver is 09:00 UTC.
    expect(isQuietTime(overnight, DENVER, denver('03:00'))).toBe(true);
    expect(isQuietTime(overnight, 'UTC', denver('03:00'))).toBe(false);
  });

  it('follows clock changes', () => {
    // 06:30 local in winter (UTC-7) and in summer (UTC-6).
    expect(isQuietTime(overnight, DENVER, Date.parse('2026-01-15T13:30:00Z'))).toBe(true);
    expect(isQuietTime(overnight, DENVER, Date.parse('2026-07-15T12:30:00Z'))).toBe(true);
    expect(isQuietTime(overnight, DENVER, Date.parse('2026-07-15T13:30:00Z'))).toBe(false);
  });

  it('is never quiet when quiet hours start and end at the same time', () => {
    expect(isQuietTime({ start: '07:00', end: '07:00' }, DENVER, denver('07:00'))).toBe(false);
  });
});

describe('parseClockTime', () => {
  it('takes a 24-hour time, dropping seconds', () => {
    expect(parseClockTime('07:00')).toBe('07:00');
    expect(parseClockTime(' 23:59:30 ')).toBe('23:59');
  });

  it.each(['', '7:00', '24:00', '12:60', 'noon', '10:00 PM'])('refuses %j', (raw) => {
    expect(parseClockTime(raw)).toBeNull();
  });
});

describe('formatClockTime', () => {
  it('writes a 12-hour time', () => {
    expect(formatClockTime('22:00')).toBe('10:00 PM');
    expect(formatClockTime('07:05')).toBe('7:05 AM');
    expect(formatClockTime('00:00')).toBe('12:00 AM');
  });
});
