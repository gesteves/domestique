import { worlds, type World } from 'zwift-data';

/**
 * Which activities are Zwift ones, and where in Zwift. Shared by the server
 * and the workout view: keep it small.
 */

export type LatLng = [latitude: number, longitude: number];

/**
 * Whether an activity was recorded by Zwift. Never judged by coordinates:
 * many Zwift worlds sit on the real place they're modeled on.
 */
export function isZwift(workout: { zwift_url?: string; device?: string }): boolean {
  return !!workout.zwift_url || /^zwift/i.test(workout.device ?? '');
}

/** The Zwift world that holds most of the positions. */
export function zwiftWorld(positions: Array<LatLng | null>): World | null {
  const recorded = positions.filter((p): p is LatLng => p !== null);
  return (
    worlds.find(({ bounds: [[north, west], [south, east]] }) => {
      const inside = recorded.filter(([lat, lng]) => lat <= north && lat >= south && lng >= west && lng <= east);
      return inside.length > recorded.length / 2;
    }) ?? null
  );
}
