import type { StrideClient } from '../clients/stride.js';
import type { Annotation, Race } from '../types/index.js';
import { logWarn } from './logger.js';

/**
 * Stride's calendar entries (illness, injury, holidays, notes) between two
 * dates, or none when Stride isn't connected or can't be read.
 */
export function strideAnnotationsOrEmpty(
  stride: StrideClient | null,
  start: string,
  end: string,
  scope: string
): Promise<Annotation[]> {
  if (!stride) return Promise.resolve([]);
  return stride.getAnnotations(start, end).catch((e) => {
    logWarn(scope, 'Error fetching Stride calendar entries', e);
    return [];
  });
}

/**
 * Stride's races between two dates, or none when Stride isn't connected or
 * can't be read.
 */
export function strideRacesOrEmpty(
  stride: StrideClient | null,
  start: string,
  end: string,
  timezone: string,
  scope: string
): Promise<Race[]> {
  if (!stride) return Promise.resolve([]);
  return stride.getRaces(start, end, timezone).catch((e) => {
    logWarn(scope, 'Error fetching Stride races', e);
    return [];
  });
}
