/** Every Zwift route's track, by "World/Name". Made by src/views/zwift-tracks.mjs as the view is built. */
declare module 'virtual:zwift-tracks' {
  export interface PackedRoute {
    /** Listed length and climbing of one pass, without the lead-in. */
    km: number;
    climb: number;
    /** Latitude, longitude, distance and altitude, packed; null when there's no usable track. */
    track: string | null;
    /** Timed segments in the order they come up, in kilometers from the start of the route. */
    segments: Array<{ name: string; type: 'sprint' | 'climb' | 'segment'; from: number; to: number }>;
  }
  export const ZWIFT_TRACKS: Record<string, PackedRoute>;
}
