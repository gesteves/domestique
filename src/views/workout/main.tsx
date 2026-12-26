import { useEffect, useMemo, useRef, useState } from 'react';
import { bisectLeft, bisectRight } from 'd3-array';
import { mountView } from '../shared/mount.js';
import type { App } from '@modelcontextprotocol/ext-apps';
import { assistantName, callTool, useView } from '../shared/use-view.js';
import { LineChart, TooltipRow, type Scales } from '../shared/chart.js';
import { METRICS, leadChannel, type WorkoutChannel } from '../shared/metrics.js';
import { clock, longDay, minutes, parseClockTime, parseDay, parseDuration, parseNumber, parseUnit, round, shortDay } from '../shared/format.js';
import { RouteMap } from './map.js';
import { isZwift } from '../../utils/zwift-worlds.js';
import { buildRoute } from './route.js';
import { Button, ExpandButton, Header, Notice, Readouts, Segmented, Skeleton, ViewRoot, type ReadoutItem } from '../shared/ui.js';

interface Input {
  activity_id?: string;
}

interface Interval {
  type?: 'WORK' | 'RECOVERY';
  label?: string;
  start_offset?: string;
  duration?: string;
  distance?: string;
  average_power?: string;
  normalized_power?: string;
  average_hr?: string;
  average_cadence?: string;
  average_speed?: string;
  average_pace?: string;
  power_zone?: number;
}

/** One pass of a timed Zwift climb, sprint or other segment. */
interface SegmentEffort extends Omit<Interval, 'type'> {
  name: string;
  average_gradient?: string;
}

interface Workout {
  id?: string;
  name?: string;
  start_time?: string;
  activity_type?: string;
  is_indoor?: boolean;
  duration?: string;
  distance?: string;
  tss?: number;
  normalized_power?: string;
  average_power?: string;
  average_heart_rate?: string;
  average_speed?: string;
  average_cadence?: string;
  intervals?: Interval[];
  zwift_segments?: SegmentEffort[];
  intervals_icu_url?: string;
  zwift_url?: string;
  device?: string;
  unavailable?: boolean;
  unavailable_reason?: string;
}

interface Output {
  workout: Workout;
  segment?: Interval;
}

interface Channel {
  name: string;
  unit: string;
  values: Array<number | null>;
}

interface Streams {
  channels: Channel[];
  available_channels: string[];
}

const DISPLAY_MODES = ['inline', 'fullscreen'] as const;
/** Room above the first chart for the interval strip. */
const STRIP_SPACE = 28;

export function WorkoutView() {
  const view = useView<Input, Output>('workout', [...DISPLAY_MODES]);
  const workout = view.output?.workout;
  const [streams, setStreams] = useState<Streams | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const fullscreen = view.displayMode === 'fullscreen';

  useEffect(() => {
    if (!view.app || !workout?.id || workout.unavailable) return;
    let current = true;
    setStreamError(null);
    const run = /run|walk|hike/i.test(workout.activity_type ?? '');
    const swim = /swim/i.test(workout.activity_type ?? '');
    callTool<Streams>(view.app, 'get_activity_streams', {
      activity_id: workout.id,
      channels: ['power', 'heart_rate', run || swim ? 'pace' : 'speed', 'cadence', 'altitude', 'position'],
      points: 1000,
    })
      .then(({ output }) => current && setStreams(output))
      .catch((e: Error) => current && setStreamError(e.message));
    return () => {
      current = false;
    };
  }, [view.app, workout?.id, workout?.unavailable, workout?.activity_type, attempt]);

  if (view.failure) {
    return (
      <ViewRoot mode={view.displayMode}>
        <Notice tone="error">{view.failure}</Notice>
      </ViewRoot>
    );
  }
  if (!workout) {
    return (
      <ViewRoot mode={view.displayMode} busy>
        <Skeleton height={20} width={220} />
        <Skeleton height={44} />
        <Skeleton height={190} />
      </ViewRoot>
    );
  }

  const day = parseDay(workout.start_time);
  const time = parseClockTime(workout.start_time);
  const kind = sportNoun(workout.activity_type, workout.is_indoor);
  const subtitle = [day != null ? `${longDay(day)}${time ? ` at ${time}` : ''}` : null, kind].filter(Boolean).join(', ');

  return (
    <ViewRoot mode={view.displayMode} busy={!streams && !streamError && !workout.unavailable}>
      <Header title={workout.name ?? 'Workout'} subtitle={subtitle} />
      <Readouts items={readouts(workout, fullscreen)} />
      {workout.unavailable ? (
        <Notice>{workout.unavailable_reason ?? 'Intervals.icu doesn’t have this workout’s recorded data.'}</Notice>
      ) : streamError ? (
        <Notice tone="error" onRetry={() => setAttempt((a) => a + 1)}>
          Couldn’t load the recorded data from Intervals.icu. {streamError}
        </Notice>
      ) : !streams ? (
        <Skeleton height={fullscreen ? 520 : 200} />
      ) : (
        <WorkoutCharts app={view.app!} workout={workout} streams={streams} fullscreen={fullscreen} theme={view.context.theme} />
      )}
      <div className="actions">
        {view.canFullscreen && <ExpandButton mode={view.displayMode} onToggle={view.toggleFullscreen} />}
        {workout.intervals_icu_url && (
          <Button icon="external" onClick={() => void view.app?.openLink({ url: workout.intervals_icu_url! })}>
            Open in Intervals.icu
          </Button>
        )}
      </div>
    </ViewRoot>
  );
}

function sportNoun(type: string | undefined, indoor: boolean | undefined): string | null {
  if (!type) return null;
  const noun = /cycl|ride/i.test(type) ? 'ride' : /run/i.test(type) ? 'run' : /swim/i.test(type) ? 'swim' : type.toLowerCase();
  return indoor ? `indoor ${noun}` : noun;
}

function split(value: string | undefined): Pick<ReadoutItem, 'value' | 'unit'> {
  const n = parseNumber(value);
  return n == null ? { value: value ?? '—' } : { value: round(n), unit: parseUnit(value) };
}

/** At most five readouts inline; what matters most for the sport first. */
function readouts(w: Workout, fullscreen: boolean): ReadoutItem[] {
  const items: ReadoutItem[] = [{ label: 'Duration', value: w.duration ?? '—' }];
  if (w.distance) items.push({ label: 'Distance', ...split(w.distance) });
  if (w.normalized_power) items.push({ label: 'Normalized power', ...split(w.normalized_power) });
  else if (w.average_power) items.push({ label: 'Average power', ...split(w.average_power) });
  else if (w.average_speed) items.push({ label: 'Average speed', ...split(w.average_speed) });
  if (w.average_heart_rate) items.push({ label: 'Average heart rate', ...split(w.average_heart_rate) });
  if (w.tss != null) items.push({ label: 'Load', value: Math.round(w.tss) });
  if (fullscreen && w.average_cadence) items.push({ label: 'Average cadence', ...split(w.average_cadence) });
  return fullscreen ? items : items.slice(0, 5);
}

interface Section {
  from: number;
  to: number;
  label?: string;
  stats?: Interval;
  loading?: boolean;
  error?: string;
}

function WorkoutCharts({
  app,
  workout,
  streams,
  fullscreen,
  theme,
}: {
  app: App;
  workout: Workout;
  streams: Streams;
  fullscreen: boolean;
  theme?: 'light' | 'dark';
}) {
  const elapsed = streams.channels.find((c) => c.name === 'elapsed_time')?.values ?? [];
  const x = useMemo(() => elapsed.map((v, i) => v ?? i), [elapsed]);
  const recorded = streams.channels.filter((c) => c.name !== 'elapsed_time' && c.values.some((v) => v != null));
  const channels = (['power', 'heart_rate', 'speed', 'pace', 'cadence'] as WorkoutChannel[])
    .map((name) => recorded.find((c) => c.name === name))
    .filter((c): c is Channel => !!c);
  const altitude = recorded.find((c) => c.name === 'altitude');
  const [selected, setSelected] = useState<string>(() => leadChannel(workout.activity_type, channels.map((c) => c.name)));
  const [hover, setHover] = useState<number | null>(null);
  const [section, setSection] = useState<Section | null>(null);
  // The latest section asked for: a slower answer for an earlier one is dropped.
  const latest = useRef(0);
  const intervals = useMemo(() => toBlocks(workout.intervals ?? []), [workout.intervals]);
  const segments = useMemo(() => groupSegments(workout.zwift_segments ?? []), [workout.zwift_segments]);

  const route = useMemo(() => {
    const values = (name: string) => streams.channels.find((c) => c.name === name)?.values;
    return buildRoute(values('latitude'), values('longitude'));
  }, [streams]);
  const segmentStarts = useMemo(() => segments.map((s) => bisectLeft(x, s.efforts[0].start)), [segments, x]);
  const map = route && (
    <RouteMap
      app={app}
      route={route}
      zwift={isZwift(workout)}
      distance={workout.distance}
      theme={theme}
      fullscreen={fullscreen}
      hover={hover}
      onHover={setHover}
      section={section ? samplesBetween(x, section.from, section.to) : null}
      segmentStarts={fullscreen ? segmentStarts : undefined}
    />
  );

  if (channels.length === 0) {
    return (
      <div className="route-and-chart">
        {map}
        <Notice>This workout has no recorded power, heart rate, speed or cadence.</Notice>
      </div>
    );
  }

  const selectRange = (from: number, to: number, label?: string, stats?: Interval) => {
    const request = ++latest.current;
    if (stats) {
      setSection({ from, to, label, stats });
      return;
    }
    setSection({ from, to, loading: true });
    callTool<Output>(app, 'get_workout_details', {
      activity_id: workout.id,
      from_minute: Math.round((from / 60) * 10) / 10,
      to_minute: Math.round((to / 60) * 10) / 10,
    })
      .then(({ output }) => request === latest.current && setSection({ from, to, stats: output.segment }))
      .catch((e: Error) => request === latest.current && setSection({ from, to, error: e.message }));
  };

  const tooltip = (shown: Channel[]) => (i: number) => (
    <>
      <div className="when">{clock(x[i])}</div>
      {shown.map((c) => (
        <TooltipRow
          key={c.name}
          color={style(c.name).color}
          label={style(c.name).label}
          value={c.values[i] == null ? '—' : `${formatValue(c, c.values[i]!)} ${unitLabel(c)}`}
        />
      ))}
    </>
  );

  const strip = (scales: Scales) => <IntervalStrip blocks={intervals} scales={scales} onPick={fullscreen ? selectRange : undefined} />;

  if (!fullscreen) {
    const channel = channels.find((c) => c.name === selected) ?? channels[0];
    return (
      <div className="route-and-chart">
        {map}
        <div>
          {channels.length > 1 && (
            <div className="controls" style={{ marginBottom: 8 }}>
              <Segmented
                label="Metric"
                choices={channels.map((c) => ({ value: c.name, label: style(c.name).label, color: style(c.name).color }))}
                value={channel.name}
                onChange={setSelected}
              />
            </div>
          )}
          <LineChart
            label={chartLabel(channel, x)}
            x={x}
            series={[{ id: channel.name, label: style(channel.name).label, color: style(channel.name).color, values: channel.values, unit: unitLabel(channel) }]}
            height={intervals.length ? 200 : 180}
            yReverse={channel.name === 'pace'}
            formatX={clock}
            formatY={(v) => formatValue(channel, v)}
            hover={hover}
            onHover={setHover}
            tooltip={tooltip([channel])}
            under={intervals.length ? strip : undefined}
            topSpace={intervals.length ? STRIP_SPACE : 0}
          />
        </div>
      </div>
    );
  }

  const panels = altitude ? [...channels, altitude] : channels;
  return (
    <div className="workout-layout" data-sidebar={intervals.length > 0 || segments.length > 0 || section !== null || undefined}>
      {/* minmax(0, …): the charts have to shrink when the section card appears beside them. */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12, alignContent: 'start' }}>
        {map}
        {panels.map((c, index) => {
          const last = index === panels.length - 1;
          return (
            <div key={c.name}>
              <div className="panel-label">
                <i className="swatch" style={{ color: style(c.name).color }} aria-hidden="true" />
                <strong>{style(c.name).label}</strong>
                <span>{unitLabel(c)}</span>
              </div>
              <LineChart
                label={chartLabel(c, x)}
                x={x}
                series={[
                  {
                    id: c.name,
                    label: style(c.name).label,
                    color: style(c.name).color,
                    values: c.values,
                    fill: c.name === 'altitude',
                    unit: unitLabel(c),
                  },
                ]}
                height={c.name === 'altitude' ? 60 : index === 0 ? 90 + (intervals.length ? STRIP_SPACE : 0) : 76}
                yTicks={c.name === 'altitude' ? 2 : 3}
                yReverse={c.name === 'pace'}
                showXAxis={last}
                formatX={clock}
                formatY={(v) => formatValue(c, v)}
                hover={hover}
                onHover={setHover}
                tooltip={tooltip(panels)}
                under={index === 0 && intervals.length ? strip : undefined}
                topSpace={index === 0 && intervals.length ? STRIP_SPACE : 0}
                onSelect={(from, to) => selectRange(from, to)}
                selection={section ? [section.from, section.to] : null}
              />
            </div>
          );
        })}
        <p className="subtitle">{sectionHint(intervals.some((b) => b.work), segments.length > 0)}</p>
      </div>
      {(intervals.length > 0 || segments.length > 0 || section) && (
        <aside aria-label="Section" style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
          {section ? (
            <SectionCard
              section={section}
              workout={workout}
              app={app}
              onRetry={() => selectRange(section.from, section.to)}
              onClear={() => {
                latest.current++;
                setSection(null);
              }}
            />
          ) : null}
          <SegmentList segments={segments} onPick={selectRange} active={section} />
          <IntervalList blocks={intervals} onPick={selectRange} active={section} />
        </aside>
      )}
    </div>
  );
}

function style(name: string) {
  if (name === 'altitude') return { label: 'Elevation', color: 'var(--ink-3)' };
  return METRICS[name as WorkoutChannel] ?? { label: name, color: 'var(--ink-2)' };
}

function unitLabel(c: Channel): string {
  return c.name === 'pace' ? c.unit.replace(/^s/, '') : c.unit;
}

function formatValue(c: Channel, v: number): string {
  return c.name === 'pace' ? clock(v) : round(v, c.name === 'speed' ? 1 : 0);
}

function chartLabel(c: Channel, x: number[]): string {
  const values = c.values.filter((v): v is number => v != null);
  const avg = values.reduce((a, b) => a + b, 0) / Math.max(values.length, 1);
  return `${style(c.name).label} over ${clock(x[x.length - 1] ?? 0)}, averaging ${formatValue(c, avg)} ${unitLabel(c)}.`;
}

interface Block {
  start: number;
  end: number;
  work: boolean;
  zone: number | null;
  interval: Interval;
}

function toBlocks(intervals: Interval[]): Block[] {
  return intervals
    .map((iv) => {
      const start = parseDuration(iv.start_offset);
      const length = parseDuration(iv.duration);
      return start == null || length == null || length < 5
        ? null
        : { start, end: start + length, work: iv.type === 'WORK', zone: iv.power_zone ?? null, interval: iv };
    })
    .filter((b): b is Block => b !== null);
}

/**
 * The workout's shape: one block per interval along the top of the chart,
 * taller and more opaque the higher its power zone, like a workout profile.
 */
function IntervalStrip({ blocks, scales, onPick }: { blocks: Block[]; scales: Scales; onPick?: (from: number, to: number, label?: string, stats?: Interval) => void }) {
  const band = 18;
  return (
    <g aria-hidden="true">
      {blocks.map((b, i) => {
        const level = b.zone != null ? Math.min(b.zone, 7) / 7 : b.work ? 0.7 : 0.25;
        const h = Math.max(3, band * level);
        const x0 = scales.x(b.start);
        const w = Math.max(1, scales.x(b.end) - x0 - 1);
        return (
          <rect
            key={i}
            x={x0}
            y={-band - 6 + (band - h)}
            width={w}
            height={h}
            rx={1.5}
            fill="var(--power)"
            opacity={0.25 + level * 0.65}
            style={onPick ? { cursor: 'pointer' } : undefined}
            onClick={onPick ? () => onPick(b.start, b.end, intervalName(b, i, blocks), b.interval) : undefined}
          />
        );
      })}
    </g>
  );
}

function intervalName(b: Block, index: number, blocks: Block[]): string {
  if (b.interval.label) return b.interval.label;
  if (!b.work) return 'Recovery';
  const n = blocks.slice(0, index + 1).filter((x) => x.work).length;
  return `Interval ${n}`;
}

function IntervalList({ blocks, onPick, active }: { blocks: Block[]; onPick: (from: number, to: number, label?: string, stats?: Interval) => void; active: Section | null }) {
  const work = blocks.map((b, i) => ({ b, i })).filter(({ b }) => b.work);
  if (work.length === 0) return null;
  return (
    <div>
      <div className="panel-label">
        <strong>Intervals</strong>
        <span>{work.length}</span>
      </div>
      <div style={{ display: 'grid', gap: 2, maxHeight: 420, overflow: 'auto' }}>
        {work.map(({ b, i }) => {
          const isActive = active?.from === b.start && active?.to === b.end;
          return (
            <button
              key={i}
              type="button"
              className="interval-row"
              aria-pressed={isActive}
              onClick={() => onPick(b.start, b.end, intervalName(b, i, blocks), b.interval)}
            >
              <span>{intervalName(b, i, blocks)}</span>
              <span>{clock(b.end - b.start)}</span>
              <strong>{b.interval.average_power ?? b.interval.average_hr ?? ''}</strong>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface ZwiftSegment {
  name: string;
  /** Length and, for climbs, gradient: "1.2 km at 4.2%". */
  detail: string;
  efforts: Array<{ start: number; end: number; stats: SegmentEffort }>;
}

/** The segments ridden, in the order they first came up, each with all its passes. */
export function groupSegments(efforts: SegmentEffort[]): ZwiftSegment[] {
  const groups = new Map<string, ZwiftSegment>();
  for (const stats of efforts) {
    const start = parseDuration(stats.start_offset);
    const length = parseDuration(stats.duration);
    if (start == null || length == null) continue;
    const group = groups.get(stats.name) ?? {
      name: stats.name,
      detail: [stats.distance, stats.average_gradient].filter(Boolean).join(' at '),
      efforts: [],
    };
    group.efforts.push({ start, end: start + length, stats });
    groups.set(stats.name, group);
  }
  return [...groups.values()];
}

/** First and last sample of a section: at least the two around it, so a short sprint still shows on the map. */
export function samplesBetween(x: number[], from: number, to: number): [number, number] {
  const [first, last] = [bisectLeft(x, from), bisectRight(x, to) - 1];
  return last - first >= 1 ? [first, last] : [Math.max(0, bisectRight(x, from) - 1), Math.min(x.length - 1, bisectLeft(x, to))];
}

function sectionHint(intervals: boolean, segments: boolean): string {
  const pick = [intervals && 'an interval', segments && 'a Zwift segment'].filter(Boolean).join(' or ');
  return pick ? `Drag across a chart, or pick ${pick}, to see that section.` : 'Drag across a chart to see that section.';
}

/** Every pass of each Zwift segment, together so they're easy to compare. The numbers are the map's. */
function SegmentList({ segments, onPick, active }: { segments: ZwiftSegment[]; onPick: (from: number, to: number, label?: string, stats?: Interval) => void; active: Section | null }) {
  if (segments.length === 0) return null;
  return (
    <div>
      <div className="panel-label">
        <strong>Zwift segments</strong>
        <span>{segments.length}</span>
      </div>
      <ol className="segment-list">
        {segments.map((segment, i) => (
          <li key={segment.name}>
            <div className="segment-name">
              <span className="segment-number" aria-hidden="true">
                {i + 1}
              </span>
              <strong>{segment.name}</strong>
              <span>{segment.detail}</span>
            </div>
            {segment.efforts.map(({ start, end, stats }) => {
              const { name, average_gradient: _gradient, ...interval } = stats;
              return (
                <button
                  key={start}
                  type="button"
                  className="interval-row"
                  aria-pressed={active?.from === start && active?.to === end}
                  aria-label={`${name} at ${clock(start)}, ${clock(end - start)}${stats.average_power ? `, ${stats.average_power}` : ''}`}
                  onClick={() => onPick(start, end, name, interval)}
                >
                  <span>At {clock(start)}</span>
                  <span>{clock(end - start)}</span>
                  <strong>{stats.average_power ?? stats.average_hr ?? ''}</strong>
                </button>
              );
            })}
          </li>
        ))}
      </ol>
    </div>
  );
}

function SectionCard({
  section,
  workout,
  app,
  onRetry,
  onClear,
}: {
  section: Section;
  workout: Workout;
  app: App;
  onRetry: () => void;
  onClear: () => void;
}) {
  const [asked, setAsked] = useState(false);
  const assistant = assistantName(app);
  const stats = section.stats;
  const rows: Array<[string, string | undefined]> = stats
    ? [
        ['Duration', (stats.duration ?? clock(section.to - section.from)).replace(/^0:/, '').replace(/^0(\d)/, '$1')],
        ['Average power', stats.average_power],
        ['Normalized power', stats.normalized_power],
        ['Average heart rate', stats.average_hr],
        ['Average cadence', stats.average_cadence],
        ['Average speed', stats.average_speed],
        ['Average pace', stats.average_pace],
      ]
    : [];
  const shown = rows.filter((r): r is [string, string] => !!r[1]);
  const name = section.label ?? `${clock(section.from)} to ${clock(section.to)}`;

  // Only on a click: hosts ignore messages a view sends on its own.
  const ask = () => {
    const day = parseDay(workout.start_time);
    const summary = shown
      .slice(1)
      .map(([label, value]) => `${label.toLowerCase()} ${value}`)
      .join(', ');
    const text = `Look at minutes ${minutes(section.from)} to ${minutes(section.to)} of ${workout.name ?? 'this workout'}${
      day != null ? ` (${shortDay(day)})` : ''
    }, activity ${workout.id}${summary ? `: ${summary}` : ''}. How did that section go?`;
    setAsked(true);
    void app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
  };

  return (
    <section className="section-card" aria-live="polite">
      <div className="panel-label" style={{ justifyContent: 'space-between' }}>
        <strong>{name}</strong>
        <button type="button" className="link" onClick={onClear}>
          Clear
        </button>
      </div>
      {section.label && (
        <p className="subtitle" style={{ marginTop: 0 }}>
          {clock(section.from)} to {clock(section.to)}
        </p>
      )}
      {section.loading ? (
        <Skeleton height={96} />
      ) : section.error ? (
        <Notice tone="error" onRetry={onRetry}>
          Couldn’t load this section from Intervals.icu. {section.error}
        </Notice>
      ) : (
        <dl className="section-stats">
          {shown.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {assistant !== null && !section.loading && !section.error && (
        <Button icon="message" onClick={ask}>
          {asked ? `Sent${assistant ? ` to ${assistant}` : ''}` : assistant ? `Ask ${assistant}` : 'Ask about this'}
        </Button>
      )}
    </section>
  );
}

mountView(WorkoutView);
