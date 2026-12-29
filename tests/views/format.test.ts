import { describe, it, expect } from 'vitest';
import {
  axisUnit,
  clock,
  distanceLabel,
  durationLabel,
  longDay,
  parseClockTime,
  parseDay,
  parseDuration,
  parseNumber,
  parseUnit,
  recordedTime,
  round,
  shortDay,
  signed,
  spanLabel,
  withUnit,
  activitySubtitle,
} from '../../src/views/shared/format.js';
import { formZone } from '../../src/views/training-load/form-zones.js';

describe('reading tool output', () => {
  it('parses durations', () => {
    expect(parseDuration('1:00:35')).toBe(3635);
    expect(parseDuration('4:05')).toBe(245);
    expect(parseDuration('soon')).toBeNull();
    expect(parseDuration(undefined)).toBeNull();
  });

  it('splits unit-in-value strings into number and unit', () => {
    expect(parseNumber('248 W')).toBe(248);
    expect(parseNumber('-0.9')).toBe(-0.9);
    expect(parseNumber('1,393 kJ')).toBe(1393);
    expect(parseNumber('n/a')).toBeNull();
    expect(parseUnit('248 W')).toBe('W');
    expect(parseUnit('45%')).toBe('%');
    expect(parseUnit('17.2 °F')).toBe('°F');
  });

  it('reads en-US and ISO dates as UTC calendar days', () => {
    const day = Date.UTC(2026, 11, 12);
    expect(parseDay('Saturday, December 12, 2026')).toBe(day);
    expect(parseDay('Saturday, December 12, 2026 at 7:40 AM MST')).toBe(day);
    expect(parseDay('2026-12-12')).toBe(day);
    expect(parseDay('tomorrow')).toBeNull();
    expect(parseClockTime('Saturday, December 12, 2026 at 7:40 AM MST')).toBe('7:40 AM');
  });
});

describe('writing view text', () => {
  it('writes days short and long', () => {
    const day = Date.UTC(2026, 11, 12);
    expect(shortDay(day)).toBe('Dec 12');
    expect(longDay(day)).toBe('Saturday, December 12');
  });

  it('writes clocks, spans and distances', () => {
    expect(clock(3635)).toBe('1:00:35');
    expect(clock(245)).toBe('4:05');
    expect(spanLabel(5)).toBe('5 s');
    expect(spanLabel(1200)).toBe('20 min');
    expect(spanLabel(7200)).toBe('2 h');
    expect(distanceLabel(400)).toBe('400 m');
    expect(distanceLabel(5000)).toBe('5 km');
    expect(distanceLabel(21097)).toBe('Half marathon');
  });

  it('writes planned time in words and recorded time as a clock', () => {
    expect(durationLabel(3000)).toBe('50 min');
    expect(durationLabel(4800)).toBe('1 h 20 min');
    expect(durationLabel(7199)).toBe('2 h');
    expect(durationLabel(150)).toBe('2 min 30 s');
    expect(durationLabel(0)).toBe('0 min');
    expect(recordedTime('0:52:30')).toBe('52:30');
    expect(recordedTime('1:00:00')).toBe('1:00:00');
    expect(recordedTime(undefined)).toBe('—');
  });

  it('writes units the same way everywhere', () => {
    expect(withUnit('4:35', '/km')).toBe('4:35/km');
    expect(withUnit(60, '%')).toBe('60%');
    expect(withUnit(248, 'W')).toBe('248 W');
    expect(axisUnit('/km')).toBe('min/km');
    expect(axisUnit('bpm')).toBe('bpm');
  });

  it('signs deltas with a true minus and drops trailing zeros', () => {
    expect(signed(5)).toBe('+5');
    expect(signed(-0.9, 1)).toBe('−0.9');
    expect(signed(0)).toBe('0');
    expect(round(34.30)).toBe('34.3');
    expect(round(248.0)).toBe('248');
  });
});

describe('formZone', () => {
  it('places form in Intervals.icu’s zones, as a share of fitness', () => {
    expect(formZone(-25, 70).label).toBe('High risk');
    expect(formZone(-14, 70).label).toBe('Optimal');
    expect(formZone(-1, 70).label).toBe('Grey zone');
    expect(formZone(8, 70).label).toBe('Fresh');
    expect(formZone(20, 70).label).toBe('Transition');
  });

  it('falls back to the grey zone without fitness', () => {
    expect(formZone(5, 0).label).toBe('Grey zone');
  });
});

describe('activitySubtitle', () => {
  const ride = { activity_type: 'Cycling', is_indoor: true, is_virtual: true };
  const run = { ...ride, activity_type: 'Running' };

  it.each([
    ['outdoors', { activity_type: 'Cycling', is_indoor: false, location: 'Boise, Idaho' }, 'Cycling · Boise, Idaho'],
    ['outdoors, place unknown', { activity_type: 'Running', is_indoor: false }, 'Running'],
    ['Rouvy', { ...ride, virtual_app: 'Rouvy', location: 'Girona, Spain' }, 'Virtual Ride · Rouvy · Girona, Spain'],
    ['Rouvy, place unknown', { ...ride, virtual_app: 'Rouvy' }, 'Indoor Ride · Rouvy'],
    ['Zwift', { ...run, virtual_app: 'Zwift', location: 'Chili Pepper in Watopia' }, 'Virtual Run · Zwift · Chili Pepper in Watopia'],
    ['Zwift, place unknown', { ...ride, virtual_app: 'Zwift' }, 'Indoor Ride · Zwift'],
    ['another app', { ...ride, virtual_app: 'MyWhoosh' }, 'Virtual Ride · MyWhoosh'],
    ['an unknown app', run, 'Virtual Run'],
    ['a plain trainer ride', { activity_type: 'Cycling', is_indoor: true }, 'Indoor Ride'],
    ['a pool swim', { activity_type: 'Swimming', is_indoor: true }, 'Swimming'],
    ['an unknown sport', { activity_type: 'Other', location: 'Boise, Idaho' }, 'Boise, Idaho'],
    ['nothing known', {}, undefined],
  ])('%s', (_name, activity, expected) => {
    expect(activitySubtitle(activity)).toBe(expected);
  });
});
