/**
 * Reading Domestique's formatted values, and writing the views' own. Tool
 * output is unit-in-value strings ("248 W", "1:00:35") and en-US dates
 * ("Saturday, December 12, 2026"); charts need numbers.
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "1:00:35" or "4:05" → seconds. */
export function parseDuration(value: string | undefined): number | null {
  if (!value) return null;
  const parts = value.trim().split(':').map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !Number.isFinite(p))) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

/** "248 W" → 248, "-0.9" → -0.9. */
export function parseNumber(value: string | number | undefined | null): number | null {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const match = value.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

/** The unit after a formatted number: "248 W" → "W", "173.7 lb" → "lb". */
export function parseUnit(value: string | undefined): string {
  return value?.replace(/^[^a-zA-Z%°/]*/, '').trim() ?? '';
}

/**
 * "Saturday, December 12, 2026" (or with " at 7:40 AM MST") → the calendar
 * day as a UTC midnight timestamp, so days are evenly spaced whatever the
 * viewer's timezone.
 */
export function parseDay(value: string | undefined): number | null {
  if (!value) return null;
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const match = value.match(/([A-Z][a-z]+) (\d{1,2}), (\d{4})/);
  if (!match) return null;
  const month = MONTHS.indexOf(match[1]);
  return month === -1 ? null : Date.UTC(Number(match[3]), month, Number(match[2]));
}

/** "Saturday, December 12, 2026 at 7:40 AM MST" → "7:40 AM". */
export function parseClockTime(value: string | undefined): string | null {
  return value?.match(/at (\d{1,2}:\d{2}\s?[AP]M)/)?.[1] ?? null;
}

export const DAY_MS = 86_400_000;

/** A day timestamp from parseDay, written short: "Dec 12". */
export function shortDay(day: number): string {
  return new Date(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** A day timestamp from parseDay, written out: "Saturday, December 12". */
export function longDay(day: number, withYear = false): string {
  return new Date(day).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  });
}

/** Seconds as a clock: 3635 → "1:00:35", 245 → "4:05". */
export function clock(seconds: number): string {
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Seconds in words for axes and labels: 5 → "5 s", 90 → "1.5 min", 3600 → "1 h". */
export function spanLabel(seconds: number): string {
  if (seconds < 60) return `${round(seconds)} s`;
  if (seconds < 3600) return `${round(seconds / 60)} min`;
  return `${round(seconds / 3600)} h`;
}

/** A value and its unit: "248 W", but "4:35/km" and "60%". */
export function withUnit(value: string | number, unit: string | undefined): string {
  if (!unit) return String(value);
  return /^[/%°]/.test(unit) ? `${value}${unit}` : `${value} ${unit}`;
}

/** A pace's unit on its own, for a chart's label: "/km" → "min/km". */
export function axisUnit(unit: string): string {
  return unit.startsWith('/') ? `min${unit}` : unit;
}

/** A length of time as whole hours, minutes and, under an hour, any seconds: 4800 → [[1, "h"], [20, "min"]]. */
export function durationParts(seconds: number): Array<[number, string]> {
  const total = seconds >= 3600 ? Math.round(seconds / 60) * 60 : Math.round(seconds);
  const parts: Array<[number, string]> = [
    [Math.floor(total / 3600), 'h'],
    [Math.floor((total % 3600) / 60), 'min'],
    [total % 60, 's'],
  ];
  const shown = parts.filter(([n]) => n > 0);
  return shown.length ? shown : [[0, 'min']];
}

/** A length of time in words: 4800 → "1 h 20 min", 150 → "2 min 30 s". */
export function durationLabel(seconds: number): string {
  return durationParts(seconds)
    .map(([n, unit]) => `${n} ${unit}`)
    .join(' ');
}

/** A recorded time as a clock, without a leading zero hour: "0:52:30" → "52:30". */
export function recordedTime(value: string | undefined): string {
  const seconds = parseDuration(value);
  return seconds == null ? (value ?? '—') : clock(seconds);
}

/** Google's "Partly Cloudy" → "Partly cloudy". */
export function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
}

/** Meters in words for axes: 400 → "400 m", 21097 → "Half marathon". */
export function distanceLabel(meters: number, imperial = false): string {
  const named: Record<number, string> = { 1609: 'Mile', 21097: 'Half marathon', 42195: 'Marathon', 1900: 'Half Ironman', 3800: 'Ironman' };
  if (named[Math.round(meters)]) return named[Math.round(meters)];
  if (imperial && meters >= 1609) return `${round(meters / 1609.344)} mi`;
  if (meters >= 1000) return `${round(meters / 1000)} km`;
  return `${Math.round(meters)} m`;
}

/** Seconds per unit as a pace: 272.4 → "4:32". */
export function pace(secondsPerUnit: number): string {
  return clock(secondsPerUnit);
}

/** Minutes, for the section text sent to the assistant: 2520 → "42". */
export function minutes(seconds: number): number {
  return Math.round(seconds / 60);
}

/** A signed number for deltas: 5 → "+5", -0.9 → "−0.9" (true minus sign). */
export function signed(value: number, digits = 0): string {
  const text = Math.abs(value).toFixed(digits);
  if (value > 0) return `+${text}`;
  if (value < 0) return `−${text}`;
  return text;
}

/** A number with at most `digits` decimals, trailing zeros dropped. */
export function round(value: number, digits = 1): string {
  return String(Number(value.toFixed(digits)));
}

/** A sport's name: "Running". Undefined for "Other", which says nothing. */
export function sportName(sport: string | undefined): string | undefined {
  return sport && !/^other$/i.test(sport) ? sentenceCase(sport) : undefined;
}

/** What an activity's subtitle is made of. */
export interface ActivityKind {
  activity_type?: string;
  is_indoor?: boolean;
  is_virtual?: boolean;
  virtual_app?: string;
  location?: string;
}

/**
 * What kind of activity it was and where: "Cycling · Boise, Idaho",
 * "Virtual Run · Zwift · Chili Pepper in Watopia", "Virtual Ride · MyWhoosh".
 * On Zwift and Rouvy it's virtual only once its place is known, else indoor.
 */
export function activitySubtitle(activity: ActivityKind): string | undefined {
  const { activity_type: type = '', virtual_app: app, location } = activity;
  const noun = /cycl/i.test(type) ? 'Ride' : /run/i.test(type) ? 'Run' : /^row/i.test(type) ? 'Row' : null;
  if (!noun || !(activity.is_indoor || activity.is_virtual)) {
    return [sportName(type), location].filter(Boolean).join(' · ') || undefined;
  }
  const hasPlaces = app === 'Zwift' || app === 'Rouvy';
  const virtual = hasPlaces ? !!location : activity.is_virtual;
  return [`${virtual ? 'Virtual' : 'Indoor'} ${noun}`, app, hasPlaces ? location : null].filter(Boolean).join(' · ');
}

/** A day and time together: "Sunday, December 27 at 3:44 PM". */
export function dayAndTime(day: number | null, time?: string | null): string | undefined {
  return day != null ? `${longDay(day)}${time ? ` at ${time}` : ''}` : undefined;
}
