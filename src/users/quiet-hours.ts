/**
 * A task's quiet hours: a daily stretch, in the athlete's Intervals.icu
 * timezone, when its trigger doesn't start it. A trigger then skips the run
 * without marking it done, so the same trigger after quiet hours (Whoop
 * scoring the recovery again, say) still starts it. No dependencies, so
 * the task form in the browser can share it.
 */
/** When quiet hours start and end, as 24-hour `HH:mm` local times. An end before the start runs overnight. */
export interface QuietHours {
  start: string;
  end: string;
}

/** `HH:mm`, with the seconds `<input type="time">` may add. */
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/;

/**
 * A 24-hour `HH:mm` time, as `<wa-time-input>` submits it (seconds, if any,
 * are dropped).
 * @returns the normalized `HH:mm`, or null when it isn't a time.
 */
export function parseClockTime(raw: string): string | null {
  const value = raw.trim();
  return CLOCK.test(value) ? value.slice(0, 5) : null;
}

function minutesOf(clock: string): number {
  const [h, m] = clock.split(':').map(Number);
  return h * 60 + m;
}

/**
 * Whether an instant falls in quiet hours. The start is inside them and the
 * end isn't; an end before the start wraps past midnight.
 * @param timezone - The athlete's IANA timezone.
 */
export function isQuietTime(quiet: QuietHours, timezone: string, instant: number): boolean {
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  if (start === end) return false;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(instant);
  const part = (type: 'hour' | 'minute') => Number(parts.find((p) => p.type === type)?.value);
  const current = part('hour') * 60 + part('minute');
  return end < start ? current >= start || current < end : current >= start && current < end;
}

/** "10:00 PM", for a 24-hour `HH:mm`. */
export function formatClockTime(clock: string): string {
  const [h, m] = clock.split(':').map(Number);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' }).format(Date.UTC(2000, 0, 1, h, m));
}
