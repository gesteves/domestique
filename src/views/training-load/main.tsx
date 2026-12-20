import { useEffect, useMemo, useRef, useState } from 'react';
import { mountView } from '../shared/mount.js';
import { useView, callTool } from '../shared/use-view.js';
import { LineChart, TooltipRow, type Scales } from '../shared/chart.js';
import { METRICS } from '../shared/metrics.js';
import { DAY_MS, longDay, parseDay, round, shortDay, signed } from '../shared/format.js';
import { ExpandButton, Header, Notice, Readouts, Segmented, Skeleton, Status, ViewRoot, type Choice, type Tone } from '../shared/ui.js';
import { formZone, FORM_ZONES } from './form-zones.js';

interface Input {
  oldest?: string;
  newest?: string;
  granularity?: 'day' | 'week';
}

interface Row {
  date?: string;
  end_date?: string;
  ctl?: number;
  atl?: number;
  tsb?: number;
  ramp_rate?: number;
  planned_load?: number;
  projected?: boolean;
}

interface Output {
  period: { start_date: string; end_date: string; days: number };
  summary: {
    current_ctl?: number;
    current_atl?: number;
    current_tsb?: number;
    avg_ramp_rate?: number;
    peak_ctl?: number;
    peak_ctl_date?: string;
    acwr?: number;
    acwr_status?: string;
  };
  data?: Row[];
  weeks?: Row[];
  projection?: { end_date: string; end_ctl: number; end_atl: number; end_tsb: number };
}

type Range = '42' | '90' | '182' | '365' | 'custom';
const RANGES: Choice<Range>[] = [
  { value: '42', label: '6 weeks', short: '6 wk' },
  { value: '90', label: '3 months', short: '3 mo' },
  { value: '182', label: '6 months', short: '6 mo' },
  { value: '365', label: '1 year', short: '1 yr' },
];

const DISPLAY_MODES = ['inline', 'fullscreen'] as const;

export function TrainingLoadView() {
  const view = useView<Input, Output>('training load', [...DISPLAY_MODES]);
  const [data, setData] = useState<Output | null>(null);
  const [range, setRange] = useState<Range | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);

  // Each range keeps the data it first showed, so coming back to the range
  // Claude asked for shows the same chart instead of refetching the preset's
  // own, slightly different dates.
  const loaded = useRef(new Map<Range, Output>());

  const fetchingDaily = useRef(false);
  // The latest range asked for: a slower answer for an earlier pick is dropped.
  const latest = useRef(0);

  useEffect(() => {
    if (!view.output) return;
    // The chart is always daily. When Claude asked for weekly rows, the server
    // sends the daily ones alongside, out of the model's sight; a host that
    // doesn't pass them on gets them fetched for the same dates instead.
    const daily = view.viewData?.daily as Row[] | undefined;
    const weekly = !daily && !view.output.data && !!view.output.weeks;
    const output = daily ? { ...view.output, data: daily, weeks: undefined } : view.output;
    const initial = matchRange(output);
    setRange((current) => current ?? initial);
    if (!weekly) {
      if (!loaded.current.has(initial)) loaded.current.set(initial, output);
      setData(output);
      return;
    }
    if (!view.app || fetchingDaily.current) return;
    fetchingDaily.current = true;
    const request = latest.current;
    const { start_date, end_date } = view.output.period;
    callTool<Output>(view.app, 'get_training_load_trends', { oldest: start_date, newest: end_date })
      .then(({ output: dailyOutput }) => {
        if (!loaded.current.has(initial)) loaded.current.set(initial, dailyOutput);
        // Unless another range was picked while this loaded.
        if (request === latest.current) setData(dailyOutput);
      })
      .catch((e: Error) => {
        // Better weekly points than no chart.
        loaded.current.set(initial, output);
        if (request !== latest.current) return;
        setData(output);
        setError(e.message);
      });
  }, [view.output, view.viewData, view.app]);

  const load = (next: Range) => {
    if (!view.app) return;
    const request = ++latest.current;
    setRange(next);
    setError(null);
    setHover(null);
    const kept = loaded.current.get(next);
    if (kept) {
      setData(kept);
      setLoading(false);
      return;
    }
    if (next === 'custom') return;
    setLoading(true);
    const future = view.input?.newest && data?.projection ? { newest: view.input.newest } : {};
    callTool<Output>(view.app, 'get_training_load_trends', { oldest: `${Number(next) - 1} days ago`, ...future })
      .then(({ output }) => {
        loaded.current.set(next, output);
        if (request === latest.current) setData(output);
      })
      .catch((e: Error) => {
        if (request === latest.current) setError(e.message);
      })
      .finally(() => {
        if (request === latest.current) setLoading(false);
      });
  };

  const fullscreen = view.displayMode === 'fullscreen';

  if (view.failure) {
    return (
      <ViewRoot mode={view.displayMode}>
        <Notice tone="error">{view.failure}</Notice>
      </ViewRoot>
    );
  }
  if (!data) return <LoadingView mode={view.displayMode} />;

  return (
    <ViewRoot mode={view.displayMode} busy={loading}>
      <TrainingLoad
        data={data}
        fullscreen={fullscreen}
        hover={hover}
        onHover={setHover}
        table={table}
        controls={
          <div className="controls">
            <Segmented
              label="Range"
              choices={loaded.current.has('custom') ? [{ value: 'custom', label: 'Custom' }, ...RANGES] : RANGES}
              value={range}
              onChange={load}
            />
            {fullscreen && (
              <Segmented
                label="Show as"
                choices={[
                  { value: 'chart', label: 'Chart' },
                  { value: 'table', label: 'Table' },
                ]}
                value={table ? 'table' : 'chart'}
                onChange={(v) => setTable(v === 'table')}
              />
            )}
          </div>
        }
        loading={loading}
      />
      {error && (
        <Notice tone="error" onRetry={() => range && load(range)}>
          Couldn’t load that range from Intervals.icu. {error}
        </Notice>
      )}
      {view.canFullscreen && (
        <div className="actions">
          <ExpandButton mode={view.displayMode} onToggle={view.toggleFullscreen} />
        </div>
      )}
    </ViewRoot>
  );
}

/**
 * The preset Claude's range is, if it's exactly one: the same number of days,
 * ending today, with no planned days after. Anything else is Custom, its own
 * choice, so a preset's label never stands for a range it doesn't load.
 */
function matchRange(output: Output): Range {
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const endsToday = parseDay(output.period.end_date) === today && !output.projection;
  const match = endsToday ? RANGES.find((r) => Number(r.value) === output.period.days) : undefined;
  return match?.value ?? 'custom';
}

interface Point {
  day: number;
  ctl: number | null;
  atl: number | null;
  tsb: number | null;
  ramp: number | null;
  planned: number | null;
  projected: boolean;
}

function toPoints(data: Output): Point[] {
  const rows = data.data ?? data.weeks ?? [];
  return rows
    .map((r) => ({
      day: parseDay(r.date ?? r.end_date) ?? NaN,
      ctl: r.ctl ?? null,
      atl: r.atl ?? null,
      tsb: r.tsb ?? null,
      ramp: r.ramp_rate ?? null,
      planned: r.planned_load ?? null,
      projected: r.projected === true,
    }))
    .filter((p) => Number.isFinite(p.day));
}

function TrainingLoad({
  data,
  fullscreen,
  hover,
  onHover,
  controls,
  loading,
  table,
}: {
  data: Output;
  fullscreen: boolean;
  hover: number | null;
  onHover: (i: number | null) => void;
  controls: React.ReactNode;
  loading: boolean;
  table: boolean;
}) {
  const points = useMemo(() => toPoints(data), [data]);
  const x = useMemo(() => points.map((p) => p.day), [points]);
  const firstProjected = points.findIndex((p) => p.projected);
  const todayIndex = firstProjected > 0 ? firstProjected - 1 : points.length - 1;
  const today = points[todayIndex];
  const s = data.summary;
  const ctl = s.current_ctl ?? today?.ctl ?? null;
  const atl = s.current_atl ?? today?.atl ?? null;
  const tsb = s.current_tsb ?? today?.tsb ?? null;
  const zone = ctl != null && tsb != null ? formZone(tsb, ctl) : null;
  const weekly = !data.data && !!data.weeks;
  const start = parseDay(data.period.start_date);
  const end = parseDay(data.period.end_date);

  const xTicks = useMemo(() => dayTicks(x, fullscreen ? 8 : 5), [x, fullscreen]);
  const dashedFrom = firstProjected > 0 ? firstProjected : undefined;

  const todayLine = (scales: Scales) =>
    firstProjected > 0 && today ? (
      <g>
        <line className="crosshair" x1={scales.x(today.day)} x2={scales.x(today.day)} y1={0} y2={scales.height} strokeDasharray="2 3" />
        <text className="direct-label" x={scales.x(today.day) + 4} y={10}>
          Today
        </text>
      </g>
    ) : null;

  const tooltip = (i: number) => {
    const p = points[i];
    const z = p.ctl != null && p.tsb != null ? formZone(p.tsb, p.ctl) : null;
    return (
      <>
        <div className="when">
          {weekly ? `Week ending ${longDay(p.day)}` : longDay(p.day)}
          {p.projected ? ', planned' : ''}
        </div>
        <TooltipRow color={METRICS.fitness.color} label="Fitness (CTL)" value={p.ctl != null ? round(p.ctl) : '—'} />
        <TooltipRow color={METRICS.fatigue.color} label="Fatigue (ATL)" value={p.atl != null ? round(p.atl) : '—'} />
        <TooltipRow label="Form (TSB)" value={p.tsb != null ? signed(p.tsb, 1) : '—'} />
        {z && <TooltipRow label="" value={<Status tone={z.tone}>{z.label}</Status>} />}
        {p.planned != null && <TooltipRow label="Planned load" value={p.planned} />}
      </>
    );
  };

  return (
    <>
      <Header
        title="Training load"
        subtitle={
          start != null && end != null
            ? `${rangeLabel(start, end)}${firstProjected > 0 ? ', with planned workouts after today' : ''}`
            : undefined
        }
      />
      <Readouts
        items={[
          { label: 'Fitness', value: ctl != null ? round(ctl, 0) : '—' },
          { label: 'Fatigue', value: atl != null ? round(atl, 0) : '—' },
          {
            label: 'Form',
            value: tsb != null ? signed(tsb, 0) : '—',
            note: zone ? <Status tone={zone.tone}>{zone.label}</Status> : undefined,
          },
          ...(fullscreen
            ? [
                { label: 'Ramp rate', value: s.avg_ramp_rate != null ? signed(s.avg_ramp_rate, 1) : '—', note: 'Fitness per week, average' },
                {
                  label: 'Acute to chronic',
                  value: s.acwr != null ? round(s.acwr, 2) : '—',
                  note: s.acwr_status ? <Status tone={acwrTone(s.acwr_status)}>{acwrLabel(s.acwr_status)}</Status> : undefined,
                },
              ]
            : []),
        ]}
      />
      {controls}
      {points.length < 2 ? (
        <Notice>No training load in this range. Pick a longer range.</Notice>
      ) : table ? (
        <LoadTable points={points} weekly={weekly} />
      ) : (
        <div style={{ opacity: loading ? 0.5 : 1, transition: 'opacity 150ms' }}>
          {/* The chart's numbers, for screen readers, where the table toggle (fullscreen only) isn't. */}
          <div className="visually-hidden">
            <LoadTable points={points} weekly={weekly} />
          </div>
          <div className="panel-label">
            <span>
              <i className="swatch" style={{ color: METRICS.fitness.color }} /> Fitness
            </span>
            <span>
              <i className="swatch" style={{ color: METRICS.fatigue.color }} /> Fatigue
            </span>
          </div>
          <LineChart
            label={`Fitness and fatigue from ${shortDay(x[0])} to ${shortDay(x[x.length - 1])}. Fitness ${ctl != null ? round(ctl, 0) : 'unknown'}, fatigue ${atl != null ? round(atl, 0) : 'unknown'}.`}
            x={x}
            series={[
              { id: 'ctl', label: 'Fitness', color: METRICS.fitness.color, values: points.map((p) => p.ctl), dashedFrom },
              { id: 'atl', label: 'Fatigue', color: METRICS.fatigue.color, values: points.map((p) => p.atl), dashedFrom },
            ]}
            height={fullscreen ? 280 : 150}
            xTicks={xTicks}
            showXAxis={false}
            formatX={shortDay}
            formatY={(v) => round(v, 0)}
            hover={hover}
            onHover={onHover}
            tooltip={tooltip}
            over={todayLine}
          />
          <div className="panel-label" style={{ marginTop: 12 }}>
            <strong>Form</strong>
            <span>fitness minus fatigue</span>
          </div>
          <FormChart points={points} x={x} xTicks={xTicks} fullscreen={fullscreen} hover={hover} onHover={onHover} tooltip={tooltip} dashedFrom={dashedFrom} todayLine={todayLine} />
        </div>
      )}
      {data.projection && (
        <p className="subtitle">
          If you do the planned workouts: fitness {round(data.projection.end_ctl, 0)} and form {signed(data.projection.end_tsb, 0)} on{' '}
          {shortDay(parseDay(data.projection.end_date) ?? 0)}.
        </p>
      )}
    </>
  );
}

function FormChart({
  points,
  x,
  xTicks,
  fullscreen,
  hover,
  onHover,
  tooltip,
  dashedFrom,
  todayLine,
}: {
  points: Point[];
  x: number[];
  xTicks: number[];
  fullscreen: boolean;
  hover: number | null;
  onHover: (i: number | null) => void;
  tooltip: (i: number) => React.ReactNode;
  dashedFrom?: number;
  todayLine: (scales: Scales) => React.ReactNode;
}) {
  const tsb = points.map((p) => p.tsb);
  const values = tsb.filter((v): v is number => v != null);
  // Always show the optimal zone below zero, so where form sits reads at a glance.
  const fitness = [...points].reverse().find((p) => p.ctl != null)?.ctl ?? 0;
  const lo = Math.min(...values, -0.35 * fitness);
  const hi = Math.max(...values, 0.1 * fitness);
  return (
    <LineChart
      label={`Form from ${shortDay(x[0])} to ${shortDay(x[x.length - 1])}, with the form zones shaded.`}
      x={x}
      series={[{ id: 'tsb', label: 'Form', color: METRICS.form.color, values: tsb, dashedFrom }]}
      height={fullscreen ? 170 : 100}
      yDomain={[lo, hi]}
      yTicks={4}
      xTicks={xTicks}
      formatX={shortDay}
      formatY={(v) => signed(v, 0)}
      hover={hover}
      onHover={onHover}
      tooltip={tooltip}
      under={(scales) => <FormBands points={points} scales={scales} />}
      over={todayLine}
    />
  );
}

/** Intervals.icu's form zones, as a share of fitness: faint bands whose edges follow fitness day by day. */
function FormBands({ points, scales }: { points: Point[]; scales: Scales }) {
  const [yMin, yMax] = scales.y.domain();
  const clamp = (v: number) => Math.max(Math.min(v, Math.max(yMin, yMax)), Math.min(yMin, yMax));
  const withCtl = points.filter((p) => p.ctl != null);
  if (withCtl.length < 2) return null;
  const last = withCtl[withCtl.length - 1];
  return (
    <g>
      {FORM_ZONES.filter((z) => z.fill).map((zone) => {
        const top = withCtl.map((p) => `${scales.x(p.day)},${scales.y(clamp(zone.max * p.ctl!))}`);
        const bottom = [...withCtl].reverse().map((p) => `${scales.x(p.day)},${scales.y(clamp(zone.min * p.ctl!))}`);
        // Label the visible part of the band at today's end, if there's room for text.
        const y0 = scales.y(clamp(zone.max * last.ctl!));
        const y1 = scales.y(clamp(zone.min * last.ctl!));
        const labelY = (y0 + y1) / 2;
        const tall = Math.abs(y1 - y0) >= 16;
        return (
          <g key={zone.label}>
            <polygon points={[...top, ...bottom].join(' ')} fill={zone.fill} />
            {tall && (
              <text className="direct-label" x={scales.width - 4} y={labelY} dy="0.32em" textAnchor="end">
                {zone.label}
              </text>
            )}
          </g>
        );
      })}
      <line x1={0} x2={scales.width} y1={scales.y(0)} y2={scales.y(0)} stroke="var(--line-2)" strokeWidth={1} />
    </g>
  );
}

function LoadTable({ points, weekly }: { points: Point[]; weekly: boolean }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">{weekly ? 'Week ending' : 'Day'}</th>
            <th scope="col">Fitness</th>
            <th scope="col">Fatigue</th>
            <th scope="col">Form</th>
            <th scope="col">Zone</th>
          </tr>
        </thead>
        <tbody>
          {[...points].reverse().map((p) => {
            const z = p.ctl != null && p.tsb != null ? formZone(p.tsb, p.ctl) : null;
            return (
              <tr key={p.day}>
                <td>
                  {shortDay(p.day)}
                  {p.projected ? ', planned' : ''}
                </td>
                <td>{p.ctl != null ? round(p.ctl) : '—'}</td>
                <td>{p.atl != null ? round(p.atl) : '—'}</td>
                <td>{p.tsb != null ? signed(p.tsb, 1) : '—'}</td>
                <td>{z?.label ?? '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function acwrTone(status: string): Tone {
  if (status === 'optimal') return 'good';
  if (status === 'high_risk') return 'critical';
  if (status === 'caution') return 'caution';
  return 'neutral';
}

function acwrLabel(status: string): string {
  return { optimal: 'Optimal', low_risk: 'Low', caution: 'Caution', high_risk: 'High risk' }[status] ?? status;
}

/** Evenly spaced day ticks, at most `count`. */
function dayTicks(days: number[], count: number): number[] {
  if (days.length <= count) return days;
  const span = days[days.length - 1] - days[0];
  const step = Math.max(1, Math.round(span / DAY_MS / (count - 1))) * DAY_MS;
  const ticks: number[] = [];
  for (let t = days[0]; t <= days[days.length - 1]; t += step) ticks.push(t);
  return ticks;
}

function LoadingView({ mode }: { mode: 'inline' | 'fullscreen' | 'pip' }) {
  return (
    <ViewRoot mode={mode} busy>
      <Skeleton height={20} width={140} />
      <div style={{ display: 'flex', gap: 16 }}>
        <Skeleton height={40} width={80} />
        <Skeleton height={40} width={80} />
        <Skeleton height={40} width={80} />
      </div>
      <Skeleton height={150} />
      <Skeleton height={100} />
    </ViewRoot>
  );
}


/** "Sep 14 to Dec 12", with years once the range crosses one. */
function rangeLabel(start: number, end: number): string {
  const y0 = new Date(start).getUTCFullYear();
  const y1 = new Date(end).getUTCFullYear();
  return y0 === y1 ? `${shortDay(start)} to ${shortDay(end)}` : `${shortDay(start)}, ${y0} to ${shortDay(end)}, ${y1}`;
}

mountView(TrainingLoadView);
