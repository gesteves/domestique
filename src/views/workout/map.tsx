import { useEffect, useMemo, useRef, useState } from 'react';
import type { App } from '@modelcontextprotocol/ext-apps';
import type * as Leaflet from 'leaflet';
import { chooseGround, nearestSample, placeRoute, routeLines, type Ground, type LatLng, type Route } from './route.js';

/** Room around the route, in pixels, with more at the bottom for the credits. No closer than zoom 17, to keep its surroundings. */
const FIT: Leaflet.FitBoundsOptions = { paddingTopLeft: [20, 20], paddingBottomRight: [20, 40], maxZoom: 17, animate: false };
/** Every sample is drawn: Leaflet's own simplifying makes the curves angular. */
const LINE = { interactive: false, smoothFactor: 0 };
const MAPBOX_STYLES = { light: 'outdoors-v12', dark: 'dark-v11' } as const;

type L = typeof Leaflet;

interface Drawn {
  L: L;
  map: Leaflet.Map;
  dot: Leaflet.Marker;
  section: Leaflet.LayerGroup;
}

export interface RouteMapProps {
  app: App;
  route: Route;
  zwift: boolean;
  /** Where it took place, when recorded ("Chili Pepper in Watopia", "Boise, Idaho"). */
  place?: string | null;
  distance?: string;
  theme?: 'light' | 'dark';
  fullscreen: boolean;
  /** The sample under the charts' crosshair. */
  hover: number | null;
  onHover: (index: number | null) => void;
  /** First and last sample of the picked section. */
  section: [number, number] | null;
  /** The sample each Zwift segment starts at, in the order of the list beside the map. */
  segmentStarts?: number[];
}

/**
 * Where the activity went, sharing the charts' crosshair: a dot follows it
 * along the route, and pointing at the route moves it. Inline the map stays
 * put, so it never catches the conversation's scrolling; fullscreen it pans
 * and zooms.
 */
export function RouteMap({ app, route: recorded, zwift, place, distance, theme, fullscreen, hover, onHover, section, segmentStarts }: RouteMapProps) {
  const element = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const [failed, setFailed] = useState(false);
  const scheme = theme ?? systemTheme();
  const ground = useMemo<Ground>(() => (failed ? { kind: 'plain' } : chooseGround(recorded, zwift, mapboxToken())), [recorded, zwift, failed]);
  const route = useMemo(() => placeRoute(recorded, ground), [recorded, ground]);
  // Zwift's maps don't follow the theme, so neither does the route on them.
  const tone = ground.kind === 'zwift' ? 'light' : scheme;
  // The map's own listeners outlive a render: they read the latest values here.
  const live = useRef({ hover, onHover });
  live.current = { hover, onHover };

  useEffect(() => {
    let current = true;
    let map: Leaflet.Map | null = null;
    // Leaflet reads `window` as it loads, so it can't be imported outside a browser.
    void import('leaflet').then((module) => {
      const L = (module.default ?? module) as L;
      if (!current || !element.current) return;
      map = L.map(element.current, {
        attributionControl: false,
        zoomControl: fullscreen,
        dragging: fullscreen,
        touchZoom: fullscreen,
        doubleClickZoom: fullscreen,
        keyboard: fullscreen,
        boxZoom: false,
        scrollWheelZoom: false,
        zoomSnap: 0.25,
        zoomAnimation: !reducedMotion(),
        fadeAnimation: !reducedMotion(),
        inertia: !reducedMotion(),
      });
      map.fitBounds(route.bounds, FIT);
      addGround(L, map, ground, scheme, () => current && setFailed(true));

      const lines = routeLines(route.points);
      L.polyline(lines, { className: 'route-casing', ...LINE }).addTo(map);
      L.polyline(lines, { className: 'route-line', ...LINE }).addTo(map);
      const sectionLayer = L.layerGroup().addTo(map);
      marker(L, route.finish, 'route-finish').addTo(map);
      marker(L, route.start, 'route-start', 100).addTo(map);
      const dot = marker(L, route.start, 'route-dot', 1000);

      let pixels: Array<{ x: number; y: number } | null> | null = null;
      map.on('zoomend moveend resize', () => (pixels = null));
      const point = (event: Leaflet.LeafletMouseEvent) => {
        pixels ??= route.points.map((p) => (p ? map!.latLngToContainerPoint(p) : null));
        live.current.onHover(nearestSample(pixels, event.containerPoint, live.current.hover));
      };
      map.on('mousemove', point);
      map.on('click', point);
      map.on('mouseout', () => live.current.onHover(null));
      setDrawn({ L, map, dot, section: sectionLayer });
    });
    return () => {
      current = false;
      setDrawn(null);
      map?.remove();
    };
  }, [route, ground, scheme, fullscreen]);

  // The host resizes the view without telling Leaflet.
  useEffect(() => {
    if (!drawn || !element.current) return;
    const observer = new ResizeObserver(() => {
      drawn.map.invalidateSize({ animate: false });
      if (!fullscreen) drawn.map.fitBounds(route.bounds, FIT);
    });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [drawn, route, fullscreen]);

  useEffect(() => {
    if (!drawn) return;
    const point = hover != null ? route.points[hover] : null;
    if (point) drawn.dot.setLatLng(point).addTo(drawn.map);
    else drawn.dot.remove();
  }, [drawn, route, hover]);

  const [from, to] = section ?? [null, null];
  useEffect(() => {
    if (!drawn) return;
    drawn.section.clearLayers();
    if (from == null || to == null) return;
    const lines = routeLines(route.points, from, to);
    for (const className of ['route-casing', 'route-line']) {
      drawn.L.polyline(lines, { className: `${className} picked`, ...LINE }).addTo(drawn.section);
    }
  }, [drawn, route, from, to]);

  useEffect(() => {
    if (!drawn || !segmentStarts?.length) return;
    const layer = drawn.L.layerGroup().addTo(drawn.map);
    segmentStarts.forEach((index, i) => {
      const at = route.points[index];
      if (!at) return;
      const icon = drawn.L.divIcon({ className: 'segment-number', html: String(i + 1), iconSize: [18, 18] });
      // Where segments share a start, the first number is on top.
      drawn.L.marker(at, { icon, interactive: false, keyboard: false, zIndexOffset: 500 - i }).addTo(layer);
    });
    return () => void layer.remove();
  }, [drawn, route, segmentStarts]);

  const where = place ? `, ${place}${zwift ? ' on Zwift' : ''}` : ground.kind === 'zwift' ? ` in ${ground.world.name} on Zwift` : '';
  return (
    <div
      className="route-map"
      data-tone={tone}
      data-ground={ground.kind}
      data-section={section ? true : undefined}
      role="group"
      aria-label={`Route map${distance ? `, ${distance}` : ''}${where}. The arrow keys on a chart also move along the route.`}
      style={ground.kind === 'zwift' ? { background: ground.color } : undefined}
    >
      <div ref={element} className="route-canvas" />
      <Attribution app={app} ground={ground} route={route} />
    </div>
  );
}

/** Zwift's image of the world, or Mapbox's tiles. If none of it loads, the route stands alone. */
function addGround(L: L, map: Leaflet.Map, ground: Ground, scheme: 'light' | 'dark', onFail: () => void): void {
  if (ground.kind === 'zwift') {
    const bounds = ground.world.bounds as [LatLng, LatLng];
    L.imageOverlay(ground.world.imageUrl, bounds, { alt: '' }).on('error', onFail).addTo(map);
  } else if (ground.kind === 'mapbox') {
    let loaded = false;
    L.tileLayer(`https://api.mapbox.com/styles/v1/mapbox/${MAPBOX_STYLES[scheme]}/tiles/512/{z}/{x}/{y}@2x?access_token=${ground.token}`, {
      tileSize: 512,
      zoomOffset: -1,
      minZoom: 1,
      maxZoom: 20,
    })
      .on('tileload', () => (loaded = true))
      .on('tileerror', () => !loaded && onFail())
      .addTo(map);
  }
}

function marker(L: L, at: LatLng, className: string, zIndexOffset = 0): Leaflet.Marker {
  const icon = L.divIcon({ className, iconSize: [14, 14] });
  return L.marker(at, { icon, interactive: false, keyboard: false, zIndexOffset });
}

/** The credits Mapbox, OpenStreetMap and Zwift ask for. Links open through the host, from a click. */
function Attribution({ app, ground, route }: { app: App; ground: Ground; route: Route }) {
  const link = (text: string, url: string) => (
    <button type="button" onClick={() => void app.openLink({ url })}>
      {text}
    </button>
  );
  if (ground.kind === 'plain') return null;
  if (ground.kind === 'zwift') return <div className="route-credits">{link('© Zwift', 'https://www.zwift.com')}</div>;
  const [[south, west], [north, east]] = route.bounds;
  const center = `${((west + east) / 2).toFixed(4)}/${((south + north) / 2).toFixed(4)}/13`;
  return (
    <>
      <button type="button" className="mapbox-logo" aria-label="Mapbox" onClick={() => void app.openLink({ url: 'https://www.mapbox.com/' })} />
      <div className="route-credits">
        {link('© Mapbox', 'https://www.mapbox.com/about/maps')}
        {link('© OpenStreetMap', 'https://www.openstreetmap.org/copyright')}
        {link('Improve this map', `https://apps.mapbox.com/feedback/#/${center}`)}
      </div>
    </>
  );
}

/** The token the server put in the page (src/tools/views.ts). */
function mapboxToken(): string | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector<HTMLMetaElement>('meta[name="mapbox-token"]')?.content || null;
}

function systemTheme(): 'light' | 'dark' {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function reducedMotion(): boolean {
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}
