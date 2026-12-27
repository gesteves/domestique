import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { scaleLinear, scaleLog, type ScaleContinuousNumeric } from 'd3-scale';
import { line as d3line, area as d3area } from 'd3-shape';
import { bisector, extent } from 'd3-array';
import { withUnit } from './format.js';

export type Scale = ScaleContinuousNumeric<number, number>;

export interface Scales {
  x: Scale;
  y: Scale;
  width: number;
  height: number;
  /** The plot's left and top edges inside the SVG. */
  left: number;
  top: number;
}

export interface Series {
  id: string;
  label: string;
  /** A CSS color: the metric's variable, e.g. var(--power). */
  color: string;
  values: Array<number | null>;
  /** Points from this index on are drawn dashed (planned, projected). */
  dashedFrom?: number;
  /** Dashed and neutral: a comparison period or a variant (feels like, gusts), not a second metric. */
  comparison?: boolean;
  /** Fill down to the baseline, faintly, under the line. */
  fill?: boolean;
  /** The values' unit, for the spoken readout (formatY gives bare numbers). */
  unit?: string;
}

export interface LineChartProps {
  x: number[];
  series: Series[];
  height: number;
  /** What the chart shows, for screen readers: the gist in a sentence. */
  label: string;
  xScale?: 'linear' | 'log';
  xDomain?: [number, number];
  yDomain?: [number, number];
  /** Larger values lower down (pace: faster is up). */
  yReverse?: boolean;
  yTicks?: number;
  /** Exact y tick values, e.g. whole minutes of pace; overrides yTicks for labels. */
  yTickValues?: (domain: [number, number]) => number[];
  xTicks?: number[];
  formatX: (x: number) => string;
  formatY: (y: number) => string;
  showXAxis?: boolean;
  hover: number | null;
  onHover: (index: number | null) => void;
  tooltip?: (index: number) => ReactNode;
  /** Drawn under the lines: bands, terrain, intervals. */
  under?: (scales: Scales) => ReactNode;
  /** Drawn over the lines: today, markers, direct labels. */
  over?: (scales: Scales) => ReactNode;
  /** Dragging across the plot selects an x range, or Enter at its start and at its end. */
  onSelect?: (from: number, to: number) => void;
  /** A point clicked, tapped, or reached with the arrow keys and chosen with Enter. */
  onPick?: (index: number) => void;
  selection?: [number, number] | null;
  /** Extra room above the plot, for a strip drawn at negative y (the intervals). */
  topSpace?: number;
}

const MARGIN = { top: 8, right: 8, bottom: 22, left: 40 };

/** The width of an element, kept current as the host resizes the view. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** Lines draw in once, on first render, unless the viewer prefers less motion (CSS). */
function useFirstRender(): boolean {
  const first = useRef(true);
  useEffect(() => {
    const t = setTimeout(() => (first.current = false), 800);
    return () => clearTimeout(t);
  }, []);
  return first.current;
}

export function LineChart(props: LineChartProps) {
  const {
    x,
    series,
    height,
    label,
    xScale = 'linear',
    yReverse = false,
    yTicks = 4,
    formatX,
    formatY,
    showXAxis = true,
    hover,
    onHover,
    tooltip,
    under,
    over,
    onSelect,
    onPick,
    selection,
    topSpace = 0,
  } = props;
  const [ref, width] = useWidth<HTMLDivElement>();
  const firstRender = useFirstRender();
  const drag = useRef<number | null>(null);
  // Charts that share a crosshair show the tooltip only on the one under the pointer.
  const [owner, setOwner] = useState(false);
  // Stepping with the arrow keys: the point reached is read out.
  const [keyboard, setKeyboard] = useState(false);
  const [dragging, setDragging] = useState<[number, number] | null>(null);
  // Where a section selected with the keyboard starts, until its end is chosen.
  const [anchor, setAnchor] = useState<number | null>(null);

  const margin = { ...MARGIN, top: MARGIN.top + topSpace, bottom: showXAxis ? MARGIN.bottom : 4 };
  const innerWidth = Math.max(width - margin.left - margin.right, 10);
  const innerHeight = Math.max(height - margin.top - margin.bottom, 10);

  const scales = useMemo<Scales>(() => {
    const xd = props.xDomain ?? (extent(x) as [number, number]);
    const xs = (xScale === 'log' ? scaleLog() : scaleLinear()).domain(xd).range([0, innerWidth]);
    let yd = props.yDomain;
    if (!yd) {
      const all = series.flatMap((s) => s.values.filter((v): v is number => v != null));
      const [lo, hi] = all.length ? (extent(all) as [number, number]) : [0, 1];
      const pad = (hi - lo || Math.abs(hi) || 1) * 0.08;
      // Never pad a non-negative series below zero: −200 W reads as data.
      yd = [lo >= 0 ? Math.max(0, lo - pad) : lo - pad, hi + pad];
    }
    const ys = scaleLinear()
      .domain(yd)
      .range(yReverse ? [0, innerHeight] : [innerHeight, 0])
      .nice(yTicks);
    // nice() can round a zero floor back below zero; clamp it again.
    if (!props.yDomain && ys.domain()[0] < 0 && series.every((s) => s.values.every((v) => v == null || v >= 0))) {
      ys.domain([0, ys.domain()[1]]);
    }
    return { x: xs, y: ys, width: innerWidth, height: innerHeight, left: margin.left, top: margin.top };
  }, [x, series, props.xDomain, props.yDomain, xScale, yReverse, yTicks, innerWidth, innerHeight, margin.left, margin.top]);

  const indexAt = (clientX: number): number | null => {
    const el = ref.current;
    if (!el || x.length === 0) return null;
    const px = clientX - el.getBoundingClientRect().left - margin.left;
    const value = scales.x.invert(Math.max(0, Math.min(innerWidth, px)));
    const i = bisector((d: number) => d).center(x, value);
    return Math.max(0, Math.min(x.length - 1, i));
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    setOwner(true);
    setKeyboard(false);
    const i = indexAt(event.clientX);
    onHover(i);
    if (drag.current != null && i != null) setDragging([Math.min(drag.current, i), Math.max(drag.current, i)]);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    setAnchor(null);
    if (!onSelect || event.button !== 0) return;
    // Keep the drag when the pointer leaves the chart, and end it on release anywhere.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = indexAt(event.clientX);
  };
  const onPointerUp = () => {
    if (drag.current != null && dragging && onSelect && dragging[1] - dragging[0] >= 2) {
      onSelect(x[dragging[0]], x[dragging[1]]);
    }
    drag.current = null;
    setDragging(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (x.length === 0) return;
    setOwner(true);
    setKeyboard(true);
    const step = event.shiftKey ? Math.max(1, Math.round(x.length / 10)) : 1;
    if (event.key === 'ArrowRight') onHover(Math.min(x.length - 1, (hover ?? -1) + step));
    else if (event.key === 'ArrowLeft') onHover(Math.max(0, (hover ?? x.length) - step));
    else if (event.key === 'Home') onHover(0);
    else if (event.key === 'End') onHover(x.length - 1);
    else if (event.key === 'Escape') {
      // A section being selected goes first, then the crosshair.
      if (anchor != null) setAnchor(null);
      else onHover(null);
    } else if (event.key === 'Enter' && onPick && hover != null) onPick(hover);
    else if (event.key === 'Enter' && onSelect && hover != null) {
      if (anchor == null) setAnchor(hover);
      else {
        if (Math.abs(hover - anchor) >= 2) onSelect(x[Math.min(anchor, hover)], x[Math.max(anchor, hover)]);
        setAnchor(null);
      }
    }
    else return;
    event.preventDefault();
  };

  const yDomainNow = scales.y.domain() as [number, number];
  const yTickValues = props.yTickValues ? props.yTickValues([Math.min(...yDomainNow), Math.max(...yDomainNow)]) : scales.y.ticks(yTicks);
  const xTickValues = spaced(
    props.xTicks ?? scales.x.ticks(Math.max(2, Math.floor(innerWidth / 90))),
    (t) => scales.x(t),
    (t) => formatX(t)
  );
  const hoverX = hover != null && x[hover] != null ? scales.x(x[hover]) : null;
  const selecting = dragging ?? (anchor != null && hover != null ? [Math.min(anchor, hover), Math.max(anchor, hover)] : null);
  const shownSelection = selecting ? ([x[selecting[0]], x[selecting[1]]] as [number, number]) : selection;
  const readout =
    keyboard && hover != null && x[hover] != null
      ? `${formatX(x[hover])}: ${[...series]
          // The period shown first, then any comparison.
          .sort((a, b) => Number(!!a.comparison) - Number(!!b.comparison))
          .map((s) => {
            const v = s.values[hover];
            return `${s.label} ${v == null ? 'no value' : withUnit(formatY(v), s.unit)}`;
          })
          .join(', ')}${anchor != null ? `. Section starts at ${formatX(x[anchor])}. Press Enter at its end.` : ''}`
      : '';

  return (
    <div
      ref={ref}
      className="chart"
      tabIndex={0}
      role="group"
      aria-roledescription="chart"
      aria-label={`${label} Use the arrow keys to read the values.${onSelect ? ' To select a section, press Enter at its start and at its end.' : ''}`}
      onPointerMove={onPointerMove}
      onPointerLeave={() => {
        setOwner(false);
        if (!drag.current) onHover(null);
      }}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      // From the click itself: a tap may come with no pointer move before it.
      onClick={(event) => {
        const i = onPick ? indexAt(event.clientX) : null;
        if (i != null) onPick?.(i);
      }}
      onBlur={() => {
        setOwner(false);
        setKeyboard(false);
        setAnchor(null);
        onHover(null);
      }}
    >
      {width > 0 && (
        <svg width={width} height={height} aria-hidden="true">
          <g transform={`translate(${margin.left},${margin.top})`}>
            <g className="grid">
              {yTickValues.map((t) => (
                <line key={t} x1={0} x2={innerWidth} y1={scales.y(t)} y2={scales.y(t)} />
              ))}
            </g>
            {under?.(scales)}
            {shownSelection && (
              <rect
                x={Math.min(scales.x(shownSelection[0]), scales.x(shownSelection[1]))}
                width={Math.abs(scales.x(shownSelection[1]) - scales.x(shownSelection[0]))}
                y={0}
                height={innerHeight}
                fill="var(--wash)"
                stroke="var(--line-2)"
                strokeWidth={0.5}
              />
            )}
            {series.map((s) => (
              <SeriesPath key={s.id} series={s} x={x} scales={scales} animate={firstRender} />
            ))}
            {over?.(scales)}
            {hoverX != null && (
              <g>
                <line className="crosshair" x1={hoverX} x2={hoverX} y1={0} y2={innerHeight} />
                {series.map((s) => {
                  const v = s.values[hover!];
                  return v == null ? null : (
                    <circle key={s.id} className="marker" cx={hoverX} cy={scales.y(v)} r={4} fill={s.comparison ? 'var(--ink-3)' : s.color} />
                  );
                })}
              </g>
            )}
            <g className="axis">
              {yTickValues.map((t) => (
                <text key={t} x={-8} y={scales.y(t)} dy="0.32em" textAnchor="end">
                  {formatY(t)}
                </text>
              ))}
              {showXAxis &&
                xTickValues.map((t) => (
                  <text key={t} x={scales.x(t)} y={innerHeight + 16} textAnchor={edgeAnchor(scales.x(t), innerWidth)}>
                    {formatX(t)}
                  </text>
                ))}
            </g>
          </g>
        </svg>
      )}
      <div className="visually-hidden" aria-live="polite">
        {readout}
      </div>
      {owner && hover != null && tooltip && hoverX != null && (
        <Tooltip anchor={hoverX + margin.left} width={width}>
          {tooltip(hover)}
        </Tooltip>
      )}
    </div>
  );
}

/**
 * The tooltip sits to the right of the crosshair, or to its left when it
 * would run past the chart's edge; it measures itself to decide.
 */
export function Tooltip({ anchor, width, children }: { anchor: number; width: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useState(0);
  useLayoutEffect(() => {
    if (ref.current) setOwn(ref.current.offsetWidth);
  });
  const gap = 12;
  const fitsRight = anchor + gap + own <= width;
  const left = fitsRight ? anchor + gap : Math.max(0, anchor - gap - own);
  return (
    <div ref={ref} className="tooltip" style={{ left, visibility: own ? 'visible' : 'hidden' }}>
      {children}
    </div>
  );
}

export function SeriesPath({ series, x, scales, animate }: { series: Series; x: number[]; scales: Scales; animate: boolean }) {
  const defined = (i: number) => series.values[i] != null && Number.isFinite(series.values[i]!);
  const path = (from: number, to: number) =>
    d3line<number>()
      .defined((i) => defined(i) && i >= from && i <= to)
      .x((i) => scales.x(x[i]))
      .y((i) => scales.y(series.values[i]!))(x.map((_, i) => i)) ?? '';
  const last = x.length - 1;
  const split = series.dashedFrom != null && series.dashedFrom > 0 && series.dashedFrom <= last ? series.dashedFrom : null;
  const color = series.comparison ? 'var(--ink-3)' : series.color;
  const baseline = scales.y(Math.max(scales.y.domain()[0], Math.min(0, scales.y.domain()[1])));
  return (
    <g>
      {series.fill && (
        <path
          d={
            d3area<number>()
              .defined(defined)
              .x((i) => scales.x(x[i]))
              .y0(baseline)
              .y1((i) => scales.y(series.values[i]!))(x.map((_, i) => i)) ?? ''
          }
          fill={color}
          opacity={0.1}
        />
      )}
      <path
        className={`series${animate && !series.comparison ? ' draw-in' : ''}`}
        d={path(0, split ?? last)}
        // Only for the draw-in: it rescales dashes too, which would turn a comparison's into a solid line.
        pathLength={series.comparison ? undefined : 1}
        stroke={color}
        strokeDasharray={series.comparison ? '4 4' : undefined}
        style={series.comparison ? { strokeDashoffset: 0, animation: 'none' } : undefined}
      />
      {split != null && <path className="series" d={path(split - 1, last)} stroke={color} strokeDasharray="3 4" opacity={0.8} />}
    </g>
  );
}

/** One row of a tooltip: the metric, with its color, and its value. */
export function TooltipRow({ color, label, value }: { color?: string; label: string; value: ReactNode }) {
  return (
    <div className="row">
      <span>
        {color && <i className="swatch" style={{ color }} />}
        {label}
      </span>
      <strong>{value}</strong>
    </div>
  );
}

/** Keep the first and last x labels inside the plot instead of clipping them. */
export function edgeAnchor(x: number, width: number): 'start' | 'middle' | 'end' {
  if (x < 24) return 'start';
  if (x > width - 24) return 'end';
  return 'middle';
}

/** Drop x labels that would collide with the one before them. */
function spaced(ticks: number[], at: (t: number) => number, label: (t: number) => string): number[] {
  const kept: number[] = [];
  let lastRight = -Infinity;
  for (const t of ticks) {
    const half = (label(t).length * 7 + 8) / 2;
    const x = at(t);
    if (x - half < lastRight) continue;
    kept.push(t);
    lastRight = x + half;
  }
  return kept;
}
