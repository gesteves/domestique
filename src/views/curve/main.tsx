import { useMemo, useState } from 'react';
import { mountView } from '../shared/mount.js';
import { useView } from '../shared/use-view.js';
import { LineChart, TooltipRow, edgeAnchor, type Scales } from '../shared/chart.js';
import { METRICS } from '../shared/metrics.js';
import { clock, distanceLabel, parseDay, parseDuration, parseNumber, parseUnit, round, shortDay, spanLabel } from '../shared/format.js';
import { Button, ExpandButton, Header, Notice, Readouts, Segmented, Skeleton, ViewRoot, type ReadoutItem } from '../shared/ui.js';

export type Kind = 'power' | 'pace' | 'hr';

interface CurveSeries {
  start_date: string;
  end_date: string;
  x: number[];
  y: number[];
  activity_ids: string[];
}

interface CurveViewData {
  kind: Kind;
  x_unit: 's' | 'm';
  unit: string;
  current: CurveSeries;
  comparison?: CurveSeries;
}

interface Best {
  power?: string;
  power_to_weight?: string;
  hr?: string;
  time?: string;
  pace?: string;
  activity_id?: string;
  date?: string;
}

interface Change {
  duration_label?: string;
  distance_label?: string;
  change_power?: string;
  change_time?: string;
  change_percent?: string;
  improved?: boolean;
}

interface Output {
  period: { start_date: string; end_date: string };
  sport?: string | null;
  activity_count?: number;
  summary?: Record<string, Best | string | null | undefined>;
  models?: Array<{ model: string; critical_power?: string; w_prime?: string; ftp?: string; pmax?: string; critical_pace?: string; d_prime?: string }>;
  comparison?: { previous_period?: { start_date: string; end_date: string }; previous_activity_count?: number; changes?: Change[] } | null;
}

/** The summary's canonical bests: where they sit on the x-axis. */
const POWER_KEYS: Record<string, number> = { best_5s: 5, best_30s: 30, best_1min: 60, best_5min: 300, best_20min: 1200, best_60min: 3600, best_2hr: 7200 };
const HR_KEYS: Record<string, number> = { max_5s: 5, max_30s: 30, max_1min: 60, max_5min: 300, max_20min: 1200, max_60min: 3600, max_2hr: 7200 };
const PACE_KEYS: Record<string, number> = {
  best_100m: 100,
  best_200m: 200,
  best_400m: 400,
  best_800m: 800,
  best_1km: 1000,
  best_1500m: 1500,
  best_mile: 1609,
  best_half_iron_swim: 1900,
  best_iron_swim: 3800,
  best_5km: 5000,
  best_10km: 10000,
  best_half_marathon: 21097,
  best_marathon: 42195,
};

const DURATION_TICKS = [5, 15, 30, 60, 120, 300, 1200, 3600, 7200, 14400];
const DISTANCE_TICKS = [100, 200, 400, 800, 1000, 1609, 3000, 5000, 10000, 21097, 42195];
/** At most four direct labels on the line. */
const LABELED = { power: [5, 60, 300, 1200], hr: [5, 300, 1200, 3600], pace: [400, 1000, 5000, 21097] };

const DISPLAY_MODES = ['inline', 'fullscreen'] as const;

export function CurveView() {
  const view = useView<Record<string, unknown>, Output>('curve', [...DISPLAY_MODES]);
  const [hover, setHover] = useState<number | null>(null);
  // The point clicked or tapped, whose activity the button opens.
  const [picked, setPicked] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const output = view.output;
  const data = view.viewData as CurveViewData | null;
  const toolName = view.context.toolInfo?.tool.name;
  const kind: Kind | null = data?.kind ?? kindOf(toolName, output);
  const fullscreen = view.displayMode === 'fullscreen';

  const curve = useMemo(() => (output && kind ? buildCurve(kind, output, data) : null), [output, kind, data]);

  if (view.failure) {
    return (
      <ViewRoot mode={view.displayMode}>
        <Notice tone="error">{view.failure}</Notice>
      </ViewRoot>
    );
  }
  if (!output || !kind || !curve) {
    return (
      <ViewRoot mode={view.displayMode} busy>
        <Skeleton height={20} width={180} />
        <Skeleton height={44} />
        <Skeleton height={220} />
      </ViewRoot>
    );
  }

  const metric = kind === 'power' ? METRICS.power : kind === 'hr' ? METRICS.heart_rate : METRICS.pace;
  const start = parseDay(output.period.start_date);
  const end = parseDay(output.period.end_date);
  const previous = output.comparison?.previous_period;
  const pStart = parseDay(previous?.start_date ?? data?.comparison?.start_date);
  const pEnd = parseDay(previous?.end_date ?? data?.comparison?.end_date);
  const currentName = start != null && end != null ? `${shortDay(start)} to ${shortDay(end)}${yearOf(end)}` : 'This period';
  const previousName = pStart != null && pEnd != null ? `${shortDay(pStart)} to ${shortDay(pEnd)}${yearOf(pEnd)}` : 'Earlier period';
  const sportWord = kind === 'pace' ? (output.sport === 'swimming' ? 'swims' : 'runs') : kind === 'power' ? 'rides' : output.sport ? sportPlural(output.sport) : 'workouts';
  const title = kind === 'power' ? 'Power curve' : kind === 'hr' ? 'Heart rate curve' : output.sport === 'swimming' ? 'Swim pace curve' : 'Run pace curve';
  const yFormat = (v: number) => (kind === 'pace' ? clock(v) : round(v, 0));
  const xFormat = (v: number) => (kind === 'pace' ? axisDistance(v) : spanLabel(v));
  const xName = (v: number) => (kind === 'pace' ? distanceLabel(v) : spanLabel(v));
  const hasComparison = curve.comparison.some((v) => v != null);

  const pickedActivity = picked != null ? curve.activities[picked] : undefined;
  const pickedValue = picked != null ? curve.current[picked] : null;

  const tooltip = (i: number) => (
    <CurveTooltip curve={curve} i={i} kind={kind} color={metric.color} currentName={hasComparison ? currentName : 'Best'} previousName={hasComparison ? previousName : null} yFormat={yFormat} />
  );

  const labels = (scales: Scales) => (
    <g>
      {curve.marks.map((m) => {
        const cx = scales.x(m.x);
        const cy = scales.y(m.y);
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
        return (
          <g key={m.x}>
            <circle className="marker" cx={cx} cy={cy} r={3.5} fill={metric.color} />
            {m.label && (
              <text className="direct-label" x={cx} y={cy - 9} textAnchor={edgeAnchor(cx, scales.width)}>
                {m.label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );

  return (
    <ViewRoot mode={view.displayMode}>
      <Header
        title={title}
        subtitle={`Best efforts from ${output.activity_count ?? 'your'} ${sportWord}, ${currentName}${output.sport === undefined || kind !== 'hr' || output.sport ? '' : ', all sports'}`}
      />
      <Readouts items={readouts(kind, output, fullscreen)} />
      {(hasComparison || fullscreen) && (
        <div className="controls">
          {hasComparison ? (
            <div className="panel-label" style={{ margin: 0 }}>
              <span>
                <i className="swatch" style={{ color: metric.color }} /> {currentName}
              </span>
              <span>
                <i className="swatch dashed" /> {previousName}
              </span>
            </div>
          ) : (
            <span />
          )}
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
      )}
      {curve.x.length < 2 ? (
        <Notice>No {sportWord} with this data in the range. Pick a longer range.</Notice>
      ) : table ? (
        <CurveTable curve={curve} kind={kind} currentName={currentName} previousName={hasComparison ? previousName : null} yFormat={yFormat} />
      ) : (
        <div style={{ cursor: hover != null && curve.activities[hover] ? 'pointer' : undefined }}>
          <LineChart
            label={`${title}: ${curve.marks.map((m) => `${m.name} ${yFormat(m.y)} ${curve.unit}`).join(', ')}.`}
            x={curve.x}
            xScale="log"
            series={[
              ...(hasComparison ? [{ id: 'previous', label: previousName, color: 'var(--ink-3)', values: curve.comparison, comparison: true, unit: curve.unit }] : []),
              { id: 'current', label: currentName, color: metric.color, values: curve.current, unit: curve.unit },
            ]}
            height={fullscreen ? 420 : 220}
            yReverse={kind === 'pace'}
            yTickValues={kind === 'pace' ? paceTicks : undefined}
            xTicks={(kind === 'pace' ? DISTANCE_TICKS : DURATION_TICKS).filter((t) => t >= curve.x[0] && t <= curve.x[curve.x.length - 1])}
            formatX={xFormat}
            formatY={yFormat}
            hover={hover ?? picked}
            onHover={setHover}
            onPick={(i) => setPicked(curve.activities[i] ? i : null)}
            tooltip={tooltip}
            over={labels}
            topSpace={10}
          />
          {kind === 'pace' && <p className="subtitle">Pace in min{curve.unit}. Faster is higher.</p>}
          <div className="visually-hidden">
            <CurveTable curve={curve} kind={kind} currentName={currentName} previousName={hasComparison ? previousName : null} yFormat={yFormat} />
          </div>
        </div>
      )}
      {!table && picked != null && pickedActivity && pickedValue != null && (
        <p className="subtitle" role="status">
          Selected: {xName(curve.x[picked])}, {yFormat(pickedValue)} {curve.unit}
        </p>
      )}
      {(view.canFullscreen || (!table && pickedActivity)) && (
        <div className="actions">
          {view.canFullscreen && <ExpandButton mode={view.displayMode} onToggle={view.toggleFullscreen} />}
          {!table && pickedActivity && (
            <Button icon="external" onClick={() => void view.app?.openLink({ url: `https://intervals.icu/activities/${pickedActivity}` })}>
              Open in Intervals.icu
            </Button>
          )}
        </div>
      )}
    </ViewRoot>
  );
}

/**
 * The tooltip at one point of the curve. Either period can lack a value
 * there: the earlier one often reaches durations this one doesn't.
 */
export function CurveTooltip({
  curve,
  i,
  kind,
  color,
  currentName,
  previousName,
  yFormat,
}: {
  curve: Curve;
  i: number;
  kind: Kind;
  color: string;
  currentName: string;
  previousName: string | null;
  yFormat: (v: number) => string;
}) {
  const value = (v: number | null | undefined) => (v == null ? '—' : `${yFormat(v)} ${curve.unit}`);
  return (
    <>
      <div className="when">{kind === 'pace' ? distanceLabel(curve.x[i]) : spanLabel(curve.x[i])}</div>
      <TooltipRow color={color} label={currentName} value={value(curve.current[i])} />
      {previousName && curve.comparison[i] != null && <TooltipRow color="var(--ink-3)" label={previousName} value={value(curve.comparison[i])} />}
      {curve.activities[i] && <div className="when" style={{ marginTop: 4, marginBottom: 0 }}>Select for the activity</div>}
    </>
  );
}

function kindOf(tool: string | undefined, output: Output | null): Kind | null {
  if (tool === 'get_power_curve') return 'power';
  if (tool === 'get_pace_curve') return 'pace';
  if (tool === 'get_hr_curve') return 'hr';
  const keys = Object.keys(output?.summary ?? {});
  if (keys.some((k) => k in POWER_KEYS)) return 'power';
  if (keys.some((k) => k in HR_KEYS)) return 'hr';
  if (keys.some((k) => k in PACE_KEYS)) return 'pace';
  return null;
}

export interface Curve {
  x: number[];
  current: Array<number | null>;
  comparison: Array<number | null>;
  activities: string[];
  unit: string;
  marks: Array<{ x: number; y: number; name: string; label?: string }>;
}

/**
 * The curve to draw: the full curve from the view data when the server sent
 * it, else the summary's handful of bests. Both periods share one x-axis.
 */
function buildCurve(kind: Kind, output: Output, data: CurveViewData | null): Curve {
  const keys = kind === 'power' ? POWER_KEYS : kind === 'hr' ? HR_KEYS : PACE_KEYS;
  const bests = Object.entries(keys)
    .map(([key, x]) => ({ x, best: output.summary?.[key] as Best | null | undefined, key }))
    .filter((b) => b.best && typeof b.best === 'object');
  const valueOf = (b: Best): number | null =>
    kind === 'power' ? parseNumber(b.power) : kind === 'hr' ? parseNumber(b.hr) : parseDuration(b.pace?.split('/')[0]);
  const unit =
    data?.unit ??
    (kind === 'power' ? 'W' : kind === 'hr' ? 'bpm' : `/${(bests[0]?.best?.pace ?? '/km').split('/')[1] ?? 'km'}`);

  let x: number[];
  let current: Array<number | null>;
  let comparison: Array<number | null> = [];
  let activities: string[];
  if (data?.current?.x.length) {
    const xs = [...new Set([...data.current.x, ...(data.comparison?.x ?? [])])].sort((a, b) => a - b);
    // Each period is sampled at its own durations; fill the shared grid by
    // interpolating in log x, so neither line breaks where the other has a point.
    const at = (s: CurveSeries | undefined) => {
      if (!s?.x.length) return xs.map(() => null);
      return xs.map((v) => {
        const j = s.x.findIndex((sx) => sx >= v);
        if (j === -1) return null;
        if (s.x[j] === v) return s.y[j];
        if (j === 0) return null;
        const [x0, x1] = [Math.log(s.x[j - 1]), Math.log(s.x[j])];
        const t = (Math.log(v) - x0) / (x1 - x0);
        return s.y[j - 1] + (s.y[j] - s.y[j - 1]) * t;
      });
    };
    const ids = new Map(data.current.x.map((v, i) => [v, data.current.activity_ids[i]]));
    x = xs;
    current = at(data.current);
    comparison = data.comparison ? at(data.comparison) : [];
    activities = xs.map((v) => ids.get(v) ?? '');
  } else {
    x = bests.map((b) => b.x);
    current = bests.map((b) => valueOf(b.best as Best));
    activities = bests.map((b) => (b.best as Best).activity_id ?? '');
  }

  const marks = bests
    .map((b) => {
      const y = valueOf(b.best as Best);
      if (y == null) return null;
      const name = kind === 'pace' ? distanceLabel(b.x) : spanLabel(b.x);
      return { x: b.x, y, name, label: LABELED[kind].includes(b.x) ? `${kind === 'pace' ? clock(y) : round(y, 0)}` : undefined };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);

  return { x, current, comparison, activities, unit, marks };
}

function readouts(kind: Kind, output: Output, fullscreen: boolean): ReadoutItem[] {
  const s = output.summary ?? {};
  const best = (key: string) => (s[key] && typeof s[key] === 'object' ? (s[key] as Best) : null);
  const change = (label: string) => output.comparison?.changes?.find((c) => (c.duration_label ?? c.distance_label) === label);
  const delta = (label: string) => {
    const c = change(label);
    const value = c?.change_power ?? c?.change_time;
    return c && value ? `${value.startsWith('-') ? value.replace('-', '−') : `+${value}`} vs. earlier` : undefined;
  };
  const split = (value: string | undefined, note?: string): Pick<ReadoutItem, 'value' | 'unit' | 'note'> => {
    const n = parseNumber(value);
    return n == null ? { value: value ?? '—', note } : { value: round(n), unit: parseUnit(value), note };
  };
  const model = output.models?.find((m) => m.critical_power || m.critical_pace);
  const items: ReadoutItem[] = [];

  if (kind === 'power') {
    const b5 = best('best_5s');
    const b20 = best('best_20min');
    const b60 = best('best_60min');
    if (b5) items.push({ label: 'Best 5 s', ...split(b5.power, delta('5s')) });
    if (b20) items.push({ label: 'Best 20 min', ...split(b20.power, delta('20min') ?? b20.power_to_weight) });
    if (fullscreen && b60) items.push({ label: 'Best 60 min', ...split(b60.power, delta('60min')) });
    if (model?.critical_power) items.push({ label: 'Critical power', ...split(model.critical_power) });
    if (model?.w_prime) items.push({ label: 'W′', ...split(model.w_prime) });
  } else if (kind === 'hr') {
    for (const [key, label, short] of [
      ['max_5s', 'Peak 5 s', '5s'],
      ['max_5min', 'Best 5 min', '5min'],
      ['max_20min', 'Best 20 min', '20min'],
      ['max_60min', 'Best 60 min', '60min'],
    ] as const) {
      const b = best(key);
      if (b) items.push({ label, ...split(b.hr, delta(short)) });
    }
  } else {
    const keys =
      output.sport === 'swimming'
        ? ([['best_100m', '100 m'], ['best_400m', '400 m'], ['best_1500m', '1500 m']] as const)
        : ([['best_1km', '1 km'], ['best_5km', '5 km'], ['best_10km', '10 km'], ['best_half_marathon', 'half marathon']] as const);
    for (const [key, label] of keys) {
      const b = best(key);
      if (b?.time) items.push({ label: `Best ${label}`, value: b.time.replace(/^0:/, '').replace(/^0(\d)/, '$1'), note: b.pace });
    }
    if (model?.critical_pace) items.push({ label: 'Critical pace', value: model.critical_pace.split('/')[0], unit: `/${model.critical_pace.split('/')[1] ?? ''}` });
  }
  return items.slice(0, fullscreen ? 6 : 4);
}

function CurveTable({
  curve,
  kind,
  currentName,
  previousName,
  yFormat,
}: {
  curve: Curve;
  kind: Kind;
  currentName: string;
  previousName: string | null;
  yFormat: (v: number) => string;
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">{kind === 'pace' ? 'Distance' : 'Duration'}</th>
            <th scope="col">{currentName}</th>
            {previousName && <th scope="col">{previousName}</th>}
          </tr>
        </thead>
        <tbody>
          {curve.marks.map((m) => {
            const i = curve.x.indexOf(m.x);
            const previous = i >= 0 ? curve.comparison[i] : null;
            return (
              <tr key={m.x}>
                <td>{m.name}</td>
                <td>
                  {yFormat(m.y)} {curve.unit}
                </td>
                {previousName && <td>{previous != null ? `${yFormat(previous)} ${curve.unit}` : '—'}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Pace ticks on whole half-minutes, so the axis reads like a watch. */
function paceTicks([lo, hi]: [number, number]): number[] {
  const step = hi - lo > 240 ? 60 : 30;
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
  return ticks;
}

function axisDistance(meters: number): string {
  if (meters >= 1000) return `${round(meters / 1000)} km`;
  return `${Math.round(meters)} m`;
}

function yearOf(day: number): string {
  return new Date(day).getUTCFullYear() !== new Date().getUTCFullYear() ? `, ${new Date(day).getUTCFullYear()}` : '';
}

function sportPlural(sport: string): string {
  return sport === 'cycling' ? 'rides' : sport === 'running' ? 'runs' : sport === 'swimming' ? 'swims' : 'workouts';
}

mountView(CurveView);
