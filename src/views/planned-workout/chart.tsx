import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { scaleLinear } from 'd3-scale';
import type { PlannedAxis } from '../../utils/planned-steps.js';
import { edgeAnchor, Tooltip, useWidth } from '../shared/chart.js';
import { METRICS } from '../shared/metrics.js';
import { height, layOut, stepLength, tickLabel, xTicks, yDomain, yTicks, type Block, type Step } from './steps.js';

const MARGIN = { top: 20, right: 4, bottom: 24, left: 40 };
/** Room for the repeats' brackets, between the plot and the time axis. */
const BRACKETS = 18;
const PLOT = 132;
/** The thinnest a target is drawn: a single value, or a narrow range. */
const MIN_BAND = 5;

const describe = ({ step, repeat }: Block) => ({
  name: step.name ?? 'Step',
  detail: `${stepLength(step)}, ${step.target?.text ?? 'no target'}`,
  repeat: repeat ? `Repeat ${repeat.rep} of ${repeat.of}` : null,
});

/**
 * The planned steps in order: width is time, and the solid band is the target
 * range, over a faint body down to the axis. A step with no target is an
 * outline, so it's never taken for an easy one.
 */
export function StepChart({ steps, axis, label }: { steps: Step[]; axis: PlannedAxis; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const { blocks, brackets, total } = layOut(steps);
  const color = METRICS[axis.metric].color;
  const under = brackets.length > 0 ? BRACKETS : 0;

  const inner = Math.max(width - MARGIN.left - MARGIN.right, 10);
  const domain = yDomain(blocks, axis);
  const x = scaleLinear().domain([0, total]).range([0, inner]);
  const y = scaleLinear().domain(domain).range([PLOT, 0]).clamp(true);

  // The hardest step gets its target written on it, once.
  const top = (block: Block) => (block.step.target ? Math.max(height(block.step.target.from, axis), height(block.step.target.to, axis)) : 0);
  const hardest = blocks.reduce((best, block, i) => (top(block) > top(blocks[best]) ? i : best), 0);

  const blockAt = (clientX: number): number | null => {
    const el = ref.current;
    if (!el) return null;
    const time = x.invert(clientX - el.getBoundingClientRect().left - MARGIN.left);
    if (time < 0 || time > total) return null;
    const i = blocks.findIndex((b) => time < b.start + b.duration);
    return i === -1 ? blocks.length - 1 : i;
  };
  const onPointer = (event: PointerEvent<HTMLDivElement>) => {
    setKeyboard(false);
    setActive(blockAt(event.clientX));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = blocks.length - 1;
    const next: Record<string, number | null> = {
      ArrowRight: Math.min(last, (active ?? -1) + 1),
      ArrowLeft: Math.max(0, (active ?? blocks.length) - 1),
      Home: 0,
      End: last,
      Escape: null,
    };
    if (!(event.key in next)) return;
    event.preventDefault();
    setKeyboard(true);
    setActive(next[event.key]);
  };

  const current = active != null ? blocks[active] : null;
  const shown = current && describe(current);

  return (
    <div
      ref={ref}
      className="chart"
      tabIndex={0}
      role="group"
      aria-roledescription="chart"
      aria-label={`${label} Use the arrow keys to read the steps.`}
      onPointerMove={onPointer}
      onPointerDown={onPointer}
      onPointerLeave={() => setActive(null)}
      onKeyDown={onKeyDown}
      onBlur={() => {
        setKeyboard(false);
        setActive(null);
      }}
    >
      {width > 0 && (
        <svg width={width} height={MARGIN.top + PLOT + under + MARGIN.bottom} aria-hidden="true">
          <g transform={`translate(${MARGIN.left},${MARGIN.top})`}>
            {yTicks(domain, axis).map((t) => (
              <g key={t}>
                <g className="grid">
                  <line x1={0} x2={inner} y1={y(height(t, axis))} y2={y(height(t, axis))} />
                </g>
                <text className="tick" x={-8} y={y(height(t, axis))} dy="0.32em" textAnchor="end">
                  {tickLabel(t, axis)}
                </text>
              </g>
            ))}
            {blocks.map((block, i) => (
              <g key={i} className="planned-step" data-dimmed={(active != null && active !== i) || undefined}>
                <StepShape block={block} axis={axis} color={color} left={x(block.start)} right={x(block.start + block.duration)} y={y} />
              </g>
            ))}
            {blocks[hardest]?.step.target && (
              <text
                className="direct-label"
                x={labelX(x(blocks[hardest].start + blocks[hardest].duration / 2), blocks[hardest].step.target!.text, inner)}
                y={y(top(blocks[hardest])) - 7}
                textAnchor="middle"
              >
                {blocks[hardest].step.target!.text}
              </text>
            )}
            {brackets.map((b) => (
              <g key={b.start}>
                <path d={`M${x(b.start) + 1} ${PLOT + 5}v4H${x(b.end) - 1}v-4`} fill="none" stroke="var(--line-2)" />
                <text className="direct-label" x={(x(b.start) + x(b.end)) / 2} y={PLOT + 21} textAnchor="middle">
                  {b.reps}×
                </text>
              </g>
            ))}
            {xTicks(total, inner).map((t) => (
              <text key={t} className="tick" x={x(t)} y={PLOT + under + 20} textAnchor={edgeAnchor(x(t), inner)}>
                {t / 60}
                {t === 0 ? ' min' : ''}
              </text>
            ))}
          </g>
        </svg>
      )}
      <div className="visually-hidden" aria-live="polite">
        {keyboard && shown ? [shown.name, shown.detail, shown.repeat].filter(Boolean).join(', ') : ''}
      </div>
      {current && shown && width > 0 && (
        <Tooltip anchor={MARGIN.left + x(current.start + current.duration)} width={width}>
          <strong>{shown.name}</strong>
          <div>{shown.detail}</div>
          {shown.repeat && <div className="when">{shown.repeat}</div>}
        </Tooltip>
      )}
    </div>
  );
}

function StepShape({ block, axis, color, left, right, y }: { block: Block; axis: PlannedAxis; color: string; left: number; right: number; y: (value: number) => number }) {
  const { target, ramp } = block.step;
  // A gap between steps, unless the step is too short to spare it.
  const gap = Math.min(1, (right - left) / 4);
  const x = left + gap;
  const width = Math.max(right - left - gap * 2, 0.5);
  if (!target) {
    return <rect x={x + 0.75} y={PLOT - 46} width={Math.max(width - 1.5, 0.5)} height={45} rx={3} fill="none" stroke="var(--ink-3)" strokeWidth={1.5} strokeDasharray="4 3" />;
  }
  const [from, to] = [y(height(target.from, axis)), y(height(target.to, axis))];
  if (ramp) {
    const half = MIN_BAND / 2;
    return (
      <>
        <path d={`M${x} ${PLOT}V${from}L${x + width} ${to}V${PLOT}Z`} fill={color} opacity={0.14} />
        <path d={`M${x} ${from - half}L${x + width} ${to - half}v${MIN_BAND}L${x} ${from + half}Z`} fill={color} />
      </>
    );
  }
  const top = Math.min(from, to);
  const band = Math.max(MIN_BAND, Math.abs(from - to));
  const radius = Math.min(2.5, width / 2);
  return (
    <>
      <rect x={x} y={top} width={width} height={Math.max(PLOT - top, band)} rx={radius} fill={color} opacity={0.14} />
      <rect x={x} y={top} width={width} height={band} rx={radius} fill={color} />
    </>
  );
}

/** A label centered on its step, moved in from the edges when it would run past them. */
function labelX(center: number, text: string, width: number): number {
  const half = text.length * 3.2;
  return Math.max(half, Math.min(width - half, center));
}
