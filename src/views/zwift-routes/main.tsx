import { useMemo, useState } from 'react';
import type { App } from '@modelcontextprotocol/ext-apps';
import { ZWIFT_TRACKS } from 'virtual:zwift-tracks';
import { mountView } from '../shared/mount.js';
import { useView } from '../shared/use-view.js';
import { LineChart, TooltipRow, type Scales } from '../shared/chart.js';
import { clock, parseDuration, parseNumber, parseUnit, round } from '../shared/format.js';
import { Button, ExpandButton, Header, Notice, Readouts, Skeleton, ViewRoot, type ReadoutItem } from '../shared/ui.js';
import { RouteMap } from '../workout/map.js';
import { buildRoute, samplesBetween } from '../workout/route.js';
import { planRide, type Ride } from './ride.js';

interface ZwiftRoute {
  name: string;
  world: string;
  distance: string;
  elevation_gain: string;
  climbing_ratio?: string;
  lead_in_distance?: string;
  is_loop?: boolean;
  event_only?: boolean;
  xp?: number;
  zwift_insider_url?: string;
}

interface PlannedInterval {
  label: string;
  start_offset?: string;
  duration?: string;
  start_distance: string;
  end_distance: string;
}

interface Output {
  plan?: { distance: string; expected_speed?: string; intervals?: PlannedInterval[] };
  total_matches: number;
  routes: ZwiftRoute[];
}

const DISPLAY_MODES = ['inline', 'fullscreen'] as const;
const INLINE_ROUTES = 5;
/** Room above the profile for the interval strip. */
const STRIP_SPACE = 24;
/** The least height the profile spans, in meters, so a flat route looks flat. */
const MIN_PROFILE_SPAN = 60;

/** The athlete's units, as the tool wrote them. */
interface Units {
  /** Kilometers in one unit of distance. */
  km: number;
  distance: string;
  /** Meters in one unit of height. */
  m: number;
  height: string;
}

function unitsOf(route: ZwiftRoute): Units {
  const [distance, height] = [parseUnit(route.distance), parseUnit(route.elevation_gain)];
  return { km: distance === 'mi' ? 1.609344 : 1, distance, m: height === 'ft' ? 0.3048 : 1, height };
}

const inKm = (value: string | undefined, units: Units) => {
  const n = parseNumber(value);
  return n == null ? null : n * units.km;
};

/** Zwift routes a search found, and the picked one ridden for the planned distance. */
export function ZwiftRoutesView() {
  const view = useView<Record<string, unknown>, Output>('zwift-routes', [...DISPLAY_MODES]);
  const [picked, setPicked] = useState(0);
  const fullscreen = view.displayMode === 'fullscreen';
  const output = view.output;

  if (view.failure) {
    return (
      <ViewRoot mode={view.displayMode}>
        <Notice tone="error">{view.failure}</Notice>
      </ViewRoot>
    );
  }
  if (!output) {
    return (
      <ViewRoot mode={view.displayMode} busy>
        <Skeleton height={20} width={180} />
        <Skeleton height={160} />
        <Skeleton height={180} />
      </ViewRoot>
    );
  }
  const route = output.routes[picked] ?? output.routes[0];
  if (!route) {
    return (
      <ViewRoot mode={view.displayMode}>
        <Header title="Zwift routes" />
        <Notice>No routes match. Try a wider range of distance or climbing, or another world.</Notice>
      </ViewRoot>
    );
  }

  const shown = fullscreen ? output.routes : output.routes.slice(0, INLINE_ROUTES);
  // Collapsing keeps the picked route, even one past the inline list.
  const list = shown.includes(route) ? shown : [...shown.slice(0, -1), route];
  return (
    <ViewRoot mode={view.displayMode}>
      <Header title="Zwift routes" subtitle={summary(output, list.length)} />
      <RoutePreview
        key={`${route.world}/${route.name}`}
        app={view.app}
        route={route}
        plan={output.plan}
        theme={view.context.theme}
        fullscreen={fullscreen}
        list={
          output.routes.length > 1 ? (
            <RouteList routes={list} picked={route} plan={output.plan} onPick={(r) => setPicked(output.routes.indexOf(r))} />
          ) : null
        }
      />
      <div className="actions">
        {view.canFullscreen && <ExpandButton mode={view.displayMode} onToggle={view.toggleFullscreen} />}
        {route.zwift_insider_url && (
          <Button icon="external" onClick={() => void view.app?.openLink({ url: route.zwift_insider_url! })}>
            Open in Zwift Insider
          </Button>
        )}
      </div>
    </ViewRoot>
  );
}

function summary({ total_matches: total, plan }: Output, shown: number): string {
  const count = total > shown ? `${shown} of ${total} matches` : total === 1 ? '1 match' : `${total} matches`;
  return plan ? `${count}, for a planned ${plan.distance}` : count;
}

/** The ride on a route, or null when there's no track of it. */
function rideOn(route: ZwiftRoute, plan: Output['plan'], units: Units): Ride | null {
  const packed = ZWIFT_TRACKS[`${route.world}/${route.name}`];
  if (!packed?.track) return null;
  const leadIn = inKm(route.lead_in_distance, units) ?? 0;
  return planRide({ ...packed, track: packed.track }, { planned: inKm(plan?.distance, units), leadIn, loop: !!route.is_loop });
}

/** Passes of a route that a distance covers. Counted without its track, which a few routes lack. */
export function lapsFor(route: ZwiftRoute, planned: string): number {
  const units = unitsOf(route);
  const laps = ((inKm(planned, units) ?? 0) - (inKm(route.lead_in_distance, units) ?? 0)) / (inKm(route.distance, units) || 1);
  return Math.max(0, route.is_loop ? laps : Math.min(1, laps));
}

function RouteList({ routes, picked, plan, onPick }: { routes: ZwiftRoute[]; picked: ZwiftRoute; plan: Output['plan']; onPick: (route: ZwiftRoute) => void }) {
  return (
    <div className="route-list" data-laps={plan ? true : undefined} role="group" aria-label="Routes">
      <div className="route-list-head" aria-hidden="true">
        <span>Route</span>
        <span>Length</span>
        <span>Climbing</span>
        {plan && <span>Laps</span>}
      </div>
      {routes.map((r) => {
        const laps = plan ? lapsFor(r, plan.distance).toFixed(1) : null;
        return (
          <button
            key={`${r.world}/${r.name}`}
            type="button"
            aria-pressed={r === picked}
            aria-label={`${r.name}, ${r.world}: ${r.distance}, ${r.elevation_gain} of climbing${laps ? `, ${laps} ${laps === '1.0' ? 'lap' : 'laps'}` : ''}`}
            onClick={() => onPick(r)}
          >
            <span className="route-name">
              <strong>{r.name}</strong> {r.world}
            </span>
            <span>{r.distance}</span>
            <span>{r.elevation_gain}</span>
            {laps && <span>{laps}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** A stretch of the ride picked from a list, in kilometers. */
interface Stretch {
  from: number;
  to: number;
}

function RoutePreview({
  app,
  route,
  plan,
  theme,
  fullscreen,
  list,
}: {
  app: App | null;
  route: ZwiftRoute;
  plan: Output['plan'];
  theme?: 'light' | 'dark';
  fullscreen: boolean;
  list: React.ReactNode;
}) {
  const units = useMemo(() => unitsOf(route), [route]);
  const ride = useMemo(() => rideOn(route, plan, units), [route, plan, units]);
  const map = useMemo(() => ride && buildRoute(ride.points.map((p) => p[0]), ride.points.map((p) => p[1])), [ride]);
  const [hover, setHover] = useState<number | null>(null);
  const [stretch, setStretch] = useState<Stretch | null>(null);
  const segments = useMemo(() => groupPasses(ride?.segments ?? []), [ride]);
  const segmentStarts = useMemo(() => (ride ? segments.map((s) => samplesBetween(ride.x, s.passes[0].from, s.passes[0].to)[0]) : []), [ride, segments]);
  const end = ride ? ride.x[ride.x.length - 1] : 0;
  const leadIn = plan && ride ? ride.x[0] : 0;
  const intervals = useMemo(
    () =>
      (plan?.intervals ?? []).flatMap((i) => {
        const [from, to] = [inKm(i.start_distance, units), inKm(i.end_distance, units)];
        return from == null || to == null ? [] : [{ ...i, from, to, placed: to > leadIn && from < end }];
      }),
    [plan, units, leadIn, end]
  );
  const pick = (next: Stretch) => setStretch((now) => (now?.from === next.from && now.to === next.to ? null : next));

  const label = (km: number, digits = 1) => `${round(km / units.km, digits)} ${units.distance}`;
  const main = (
    <div className="route-and-chart">
      <div>
        <h2 className="route-title">{route.name}</h2>
        <p className="subtitle">{describe(route)}</p>
      </div>
      <Readouts items={readouts(route, plan, ride, units, fullscreen)} />
      {ride && map && app ? (
        <RouteMap
          app={app}
          route={map}
          zwift
          distance={label(end)}
          theme={theme}
          fullscreen={fullscreen}
          hover={hover}
          onHover={setHover}
          section={stretch ? samplesBetween(ride.x, stretch.from, stretch.to) : null}
          segmentStarts={fullscreen ? segmentStarts : undefined}
        />
      ) : null}
      {!ride && <Notice>There’s no map or elevation profile of this route yet.</Notice>}
      {ride && !ride.altitude && <Notice>There’s no elevation profile of this route yet.</Notice>}
      {ride?.altitude && (
        <Profile
          ride={ride}
          altitude={ride.altitude}
          units={units}
          intervals={intervals.filter((i) => i.placed)}
          segments={segments}
          numbered={fullscreen}
          stretch={stretch}
          hover={hover}
          onHover={setHover}
          height={fullscreen ? 170 : 130}
        />
      )}
      {ride && ride.beyond > 0.05 && <p className="subtitle">This route isn’t a loop: it ends {label(ride.beyond)} before the planned distance.</p>}
      {intervals.length > 0 && plan?.expected_speed && (
        <p className="subtitle">Interval positions are estimates, at a steady {plan.expected_speed}. Hills and drafting will move them.</p>
      )}
    </div>
  );

  if (!fullscreen) {
    return (
      <>
        {list}
        {main}
      </>
    );
  }
  const sidebar = list || intervals.length > 0 || segments.length > 0;
  return (
    <div className="workout-layout zwift-routes-layout" data-sidebar={sidebar ? true : undefined}>
      {main}
      {sidebar && (
        <aside aria-label="Routes and what’s on this one" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
          {list}
          {intervals.length > 0 && ride && (
            <div>
              <div className="panel-label">
                <strong>Intervals</strong>
                <span>Estimated</span>
              </div>
              <div className="stretch-list">
                {intervals.map((i, n) => (
                  <button key={n} type="button" className="interval-row" disabled={!i.placed} aria-pressed={stretch?.from === i.from && stretch.to === i.to} onClick={() => pick(i)}>
                    <span>{i.label}</span>
                    <span>{duration(i.duration)}</span>
                    <strong>{i.placed ? `At ${label(i.from)}` : i.to <= leadIn ? 'In the lead-in' : 'After the route'}</strong>
                  </button>
                ))}
              </div>
            </div>
          )}
          {segments.length > 0 && (
            <div>
              <div className="panel-label">
                <strong>Climbs and sprints</strong>
                <span>{segments.length}</span>
              </div>
              <ol className="segment-list">
                {segments.map((s, n) => (
                  <li key={s.name}>
                    <div className="segment-name">
                      <span className="segment-number" aria-hidden="true">
                        {n + 1}
                      </span>
                      <strong>{s.name}</strong>
                      <span>{label(s.passes[0].to - s.passes[0].from)}</span>
                    </div>
                    <div className="passes">
                      {s.passes.map((p) => (
                        <button
                          key={p.from}
                          type="button"
                          aria-label={`${s.name} at ${label(p.from)}`}
                          aria-pressed={stretch?.from === p.from && stretch.to === p.to}
                          onClick={() => pick(p)}
                        >
                          {label(p.from)}
                        </button>
                      ))}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

function describe(route: ZwiftRoute): string {
  return [route.world, route.is_loop ? 'loop' : 'one way', route.event_only ? 'events only' : null].filter(Boolean).join(', ');
}

/** "0:03:00" → "3:00". */
function duration(value: string | undefined): string {
  const seconds = parseDuration(value);
  return seconds == null ? '' : clock(seconds);
}

const split = (value: string | undefined): Pick<ReadoutItem, 'value' | 'unit'> => ({ value: parseNumber(value) ?? '—', unit: parseUnit(value) });

/** At most five: with a plan, what riding it takes; without, the route itself. */
function readouts(route: ZwiftRoute, plan: Output['plan'], ride: Ride | null, units: Units, fullscreen: boolean): ReadoutItem[] {
  const items: ReadoutItem[] = [];
  if (plan) {
    items.push({ label: 'Laps', value: lapsFor(route, plan.distance).toFixed(1) });
    if (ride) items.push({ label: 'Total climbing', value: Math.round(ride.climb / units.m), unit: units.height });
    items.push({ label: 'Route length', ...split(route.distance) });
  } else {
    items.push({ label: 'Length', ...split(route.distance) }, { label: 'Climbing', ...split(route.elevation_gain) });
  }
  if (route.climbing_ratio) items.push({ label: 'Hilliness', ...split(route.climbing_ratio) });
  if (route.lead_in_distance && (fullscreen || !plan)) items.push({ label: 'Lead-in', ...split(route.lead_in_distance) });
  if (route.xp != null && (fullscreen || !plan)) items.push({ label: 'XP', value: route.xp });
  return items;
}

interface Passes {
  name: string;
  passes: Stretch[];
}

/** The segments of a ride in the order they first come up, each with all its passes. */
export function groupPasses(segments: Ride['segments']): Passes[] {
  const groups = new Map<string, Passes>();
  for (const { name, from, to } of segments) {
    const group = groups.get(name) ?? { name, passes: [] };
    group.passes.push({ from, to });
    groups.set(name, group);
  }
  return [...groups.values()];
}

/** The ride's elevation, with its laps, its climbs and sprints, and the planned intervals along the top. */
function Profile({
  ride,
  altitude,
  units,
  intervals,
  segments,
  numbered,
  stretch,
  hover,
  onHover,
  height,
}: {
  ride: Ride;
  altitude: number[];
  units: Units;
  intervals: Array<Stretch & { label: string }>;
  segments: Passes[];
  numbered: boolean;
  stretch: Stretch | null;
  hover: number | null;
  onHover: (index: number | null) => void;
  height: number;
}) {
  const x = useMemo(() => ride.x.map((d) => d / units.km), [ride, units]);
  const values = useMemo(() => altitude.map((h) => h / units.m), [altitude, units]);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const span = Math.max(high - low, MIN_PROFILE_SPAN / units.m);
  const unit = (km: number) => km / units.km;

  const under = (scales: Scales) => (
    <g aria-hidden="true">
      {segments.flatMap((s, n) =>
        s.passes.map((p) => {
          const [x0, x1] = [scales.x(unit(p.from)), scales.x(unit(p.to))];
          return (
            <g key={`${n}-${p.from}`}>
              <rect x={x0} width={Math.max(1.5, x1 - x0)} y={0} height={scales.height} fill="var(--terrain)" />
              {numbered && x1 - x0 > 10 && (
                <text className="direct-label" x={(x0 + x1) / 2} y={11} textAnchor="middle">
                  {n + 1}
                </text>
              )}
            </g>
          );
        })
      )}
      {ride.lapStarts.map((km) => (
        <line key={km} x1={scales.x(unit(km))} x2={scales.x(unit(km))} y1={0} y2={scales.height} stroke="var(--line-2)" strokeDasharray="2 3" />
      ))}
      {intervals.map((i, n) => {
        const [from, to] = [Math.max(i.from, ride.x[0]), Math.min(i.to, ride.x[ride.x.length - 1])];
        const x0 = scales.x(unit(from));
        return <rect key={n} x={x0} y={-STRIP_SPACE + 6} width={Math.max(2, scales.x(unit(to)) - x0 - 1)} height={12} rx={1.5} fill="var(--power)" opacity={0.8} />;
      })}
    </g>
  );

  const tooltip = (i: number) => {
    const at = ride.x[i];
    const within = (s: Stretch) => at >= s.from && at <= s.to;
    const segment = segments.find((s) => s.passes.some(within));
    const interval = intervals.find(within);
    const lap = ride.lapStarts.filter((km) => km <= at).length + 1;
    return (
      <>
        <div className="when">
          {round(x[i])} {units.distance}
          {ride.lapStarts.length > 0 && `, lap ${lap}`}
        </div>
        <TooltipRow color="var(--ink-3)" label="Elevation" value={`${Math.round(values[i])} ${units.height}`} />
        {segment && <TooltipRow label="Segment" value={segment.name} />}
        {interval && <TooltipRow color="var(--power)" label="Interval" value={interval.label} />}
      </>
    );
  };

  return (
    <div>
      <div className="panel-label">
        <i className="swatch" style={{ color: 'var(--ink-3)' }} aria-hidden="true" />
        <strong>Elevation</strong>
        <span>{units.height}</span>
        {intervals.length > 0 && (
          <>
            <i className="swatch" style={{ color: 'var(--power)' }} aria-hidden="true" />
            <strong>Intervals</strong>
            <span>estimated</span>
          </>
        )}
      </div>
      <LineChart
        label={`Elevation over ${round(x[x.length - 1])} ${units.distance}, from ${Math.round(low)} to ${Math.round(high)} ${units.height}.`}
        x={x}
        series={[{ id: 'altitude', label: 'Elevation', color: 'var(--ink-3)', values, fill: true, unit: units.height }]}
        height={height + (intervals.length ? STRIP_SPACE : 0)}
        yDomain={[Math.floor(low / 10) * 10, low + span * 1.1]}
        yTicks={3}
        formatX={(v) => `${round(v)} ${units.distance}`}
        formatY={(v) => String(Math.round(v))}
        hover={hover}
        onHover={onHover}
        tooltip={tooltip}
        under={under}
        topSpace={intervals.length ? STRIP_SPACE : 0}
        selection={stretch ? [unit(stretch.from), unit(stretch.to)] : null}
      />
    </div>
  );
}

mountView(ZwiftRoutesView);
