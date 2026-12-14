import type { ActivityType } from '../types/index.js';
import { normalizeActivityType } from './activity-matcher.js';

// Stride's values as Domestique reads them. Kept apart from the client so
// code that only matches or formats Stride data doesn't load it.

/**
 * Read a Stride timestamp as the local wall-clock time it is: Stride marks
 * local times with `Z`, so `2026-12-14T06:30:00Z` means 6:30 AM where the
 * session happened, not UTC. Returns `YYYY-MM-DDTHH:MM:SS`, or null when the
 * value isn't a timestamp.
 */
export function strideLocal(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?/.exec(value);
  if (!match) return null;
  return `${match[1]}T${match[2]}:${match[3] ?? '00'}`;
}

/**
 * The timestamp Stride expects for a local date and time: the wall-clock
 * time marked `Z`. Sending a real offset makes Stride convert it to UTC and
 * then read the result as local time.
 */
export function toStrideLocal(date: string, time = '00:00:00'): string {
  const hms = /^\d{2}:\d{2}$/.test(time) ? `${time}:00` : time;
  return `${date}T${hms}Z`;
}

/** Stride session types as Domestique sports. */
const SPORTS: Record<string, ActivityType> = {
  RIDE: 'Cycling',
  VIRTUAL_RIDE: 'Cycling',
  RUN: 'Running',
  VIRTUAL_RUN: 'Running',
  SWIM: 'Swimming',
};

/** A Stride session type as a Domestique sport. */
export function strideSport(type: string | undefined): ActivityType | undefined {
  if (!type) return undefined;
  const sport = SPORTS[type] ?? normalizeActivityType(type);
  return sport === 'Other' ? undefined : sport;
}
