import { useRef, useState } from 'react';
import { mountView } from '../shared/mount.js';
import { useView } from '../shared/use-view.js';
import { clock, longDay, parseClockTime, parseDay, parseDuration, parseNumber, parseUnit, round } from '../shared/format.js';
import { METRICS } from '../shared/metrics.js';
import { Button, ExpandButton, Header, Icon, Notice, Readouts, Skeleton, ViewRoot, type ReadoutItem } from '../shared/ui.js';
import { formSections, type FormSection } from '../../utils/form-workout.js';
import type { PlannedAxis, PlannedStep, PlannedWorkoutViewData } from '../../utils/planned-steps.js';
import type { PlannedWorkoutSummary } from '../../utils/workout-check.js';
import { StepChart } from './chart.js';
import { isRepeat, missingLine, stepLength, withoutTarget, type Step } from './steps.js';

interface Input {
  sport?: string;
  indoor?: boolean;
}

interface Output {
  name?: string;
  scheduled_for?: string;
  intervals_icu_url?: string;
  workout_doc?: string;
  planned?: PlannedWorkoutSummary;
}

const DISPLAY_MODES = ['inline', 'fullscreen'] as const;

export function PlannedWorkoutView() {
  const view = useView<Input, Output>('planned-workout', [...DISPLAY_MODES]);
  const workout = view.output;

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

  // A host may drop the view data: then the workout is shown as its text.
  const data = (view.viewData ?? {}) as PlannedWorkoutViewData;
  const { steps, axis } = data;
  const text = workout.workout_doc?.trim() ?? '';
  const swim = steps ? null : formSections(text);
  const planned = workout.planned ?? data.planned;
  const sport = data.sport ?? view.input?.sport ?? (swim ? 'swimming' : undefined);
  const fullscreen = view.displayMode === 'fullscreen';

  const missing = swim
    ? missingLine(planned?.steps_without_target ?? [], 'effort')
    : missingLine(steps ? withoutTarget(steps) : planned?.steps_without_target ?? [], 'target');

  return (
    <ViewRoot mode={view.displayMode}>
      <Header title={workout.name ?? 'Planned workout'} subtitle={subtitle(workout.scheduled_for, sport, data.indoor ?? view.input?.indoor)} />
      <PlanReadouts planned={planned} swim={swim} />
      {missing && (
        <p className="missing-target">
          <Icon name="alert" />
          <span>{missing}</span>
        </p>
      )}
      {steps ? (
        <Steps steps={steps} axis={axis} listed={fullscreen || !view.canFullscreen || !axis} />
      ) : swim ? (
        <SwimSets sections={swim} />
      ) : (
        text && <pre className="workout-text">{text}</pre>
      )}
      {swim && <CopyForForm text={workout.workout_doc!} />}
      <div className="actions">
        {steps && axis && view.canFullscreen && <ExpandButton mode={view.displayMode} onToggle={view.toggleFullscreen} />}
        {workout.intervals_icu_url && (
          <Button icon="external" onClick={() => void view.app?.openLink({ url: workout.intervals_icu_url! })}>
            Open in Intervals.icu
          </Button>
        )}
      </div>
    </ViewRoot>
  );
}

/** "Wednesday, December 30 at 6:30 AM, run". Midnight is a workout with no time set. */
export function subtitle(scheduledFor: string | undefined, sport: string | undefined, indoor: boolean | undefined): string {
  const day = parseDay(scheduledFor);
  const time = parseClockTime(scheduledFor);
  const noun = ({ cycling: 'ride', running: 'run', swimming: 'swim' } as Record<string, string>)[sport ?? ''];
  return [
    day != null ? `${longDay(day)}${time && !/^12:00\sAM$/.test(time) ? ` at ${time}` : ''}` : null,
    noun ? (indoor ? `indoor ${noun}` : noun) : null,
  ]
    .filter(Boolean)
    .join(', ');
}

function PlanReadouts({ planned, swim }: { planned?: PlannedWorkoutSummary; swim: FormSection[] | null }) {
  const items: ReadoutItem[] = [];
  const seconds = parseDuration(planned?.duration);
  if (seconds != null) items.push({ label: 'Duration', value: duration(seconds), unit: seconds >= 3600 ? 'h' : 'min' });
  // FORM text doesn't say whether the pool is in meters or yards.
  if (swim) items.push({ label: 'Distance', value: swim.reduce((sum, s) => sum + s.distance, 0).toLocaleString('en-US'), unit: 'm/yd' });
  else if (planned?.distance) items.push({ label: 'Distance', value: round(parseNumber(planned.distance) ?? 0), unit: parseUnit(planned.distance) });
  if (planned?.load != null) items.push({ label: 'Load', value: Math.round(planned.load) });
  if (items.length === 0) return null;
  return (
    <div className="plan-readouts">
      <Readouts items={items} />
    </div>
  );
}

/** 3000 → "50", 3150 → "52:30", 4800 → "1:20". */
function duration(seconds: number): string {
  if (seconds % 60 !== 0) return clock(seconds);
  return seconds >= 3600 ? clock(seconds).slice(0, -3) : String(seconds / 60);
}

function Steps({ steps, axis, listed }: { steps: Step[]; axis?: PlannedAxis; listed: boolean }) {
  const estimated = steps.flatMap((s) => (isRepeat(s) ? s.steps : [s])).some((s) => s.distance);
  return (
    <>
      {axis && (
        <div>
          <div className="panel-label">
            <i className="swatch" style={{ color: METRICS[axis.metric].color }} aria-hidden="true" />
            <strong>{METRICS[axis.metric].label}</strong>
            <span>{axisNote(axis)}</span>
          </div>
          <StepChart steps={steps} axis={axis} label={`The workout’s steps by ${METRICS[axis.metric].label.toLowerCase()} target.`} />
          {estimated && <p className="subtitle">Steps set by distance are drawn at their estimated time.</p>}
        </div>
      )}
      <div className={listed ? undefined : 'visually-hidden'}>
        <StepList steps={steps} />
      </div>
    </>
  );
}

function axisNote(axis: PlannedAxis): string {
  if (axis.scale === 'zone') return 'target zone';
  if (axis.scale === 'pace') return `min${axis.unit}, target range`;
  return `${axis.unit.trim()}, target range`;
}

function StepRow({ step, inside }: { step: PlannedStep; inside?: boolean }) {
  return (
    <tr data-inside={inside || undefined}>
      <th scope="row">{step.name ?? 'Step'}</th>
      <td>{stepLength(step)}</td>
      <td>{step.target?.text ?? 'No target'}</td>
    </tr>
  );
}

export function StepList({ steps }: { steps: Step[] }) {
  return (
    <table className="step-list">
      <thead className="visually-hidden">
        <tr>
          <th scope="col">Step</th>
          <th scope="col">Length</th>
          <th scope="col">Target</th>
        </tr>
      </thead>
      {steps.map((step, i) =>
        isRepeat(step) ? (
          <tbody key={i}>
            <tr>
              <th colSpan={3} scope="rowgroup" className="repeat">
                {step.name ? `${step.name}, ${step.reps} times` : `${step.reps} times`}
              </th>
            </tr>
            {step.steps.map((inner, j) => (
              <StepRow key={j} step={inner} inside />
            ))}
          </tbody>
        ) : (
          <tbody key={i}>
            <StepRow step={step} />
          </tbody>
        )
      )}
    </table>
  );
}

function SwimSets({ sections }: { sections: FormSection[] }) {
  return (
    <div className="swim-sets">
      {sections.map((section, i) => (
        <section key={i}>
          <h2>
            <span>{section.header}</span>
            <span>{section.distance.toLocaleString('en-US')}</span>
          </h2>
          <ul>
            {section.lines.map((line, j) => (
              <li key={j}>{line}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

type CopyState = 'idle' | 'copied' | 'blocked';

/**
 * Copies a swim for the FORM app, exactly as saved. A host may refuse the
 * clipboard, so there's an older way to try, and then the text itself,
 * already selected.
 */
function CopyForForm({ text }: { text: string }) {
  const [state, setState] = useState<CopyState>('idle');
  const field = useRef<HTMLTextAreaElement>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
      return;
    } catch {
      // Refused, or not available in this frame.
    }
    const el = field.current;
    if (!el) return;
    // Focusable only while shown, and execCommand copies what's selected.
    el.hidden = false;
    el.focus();
    el.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      // Refused too.
    }
    if (copied) el.hidden = true;
    setState(copied ? 'copied' : 'blocked');
  };

  return (
    <div className="copy-for-form">
      <textarea ref={field} className="workout-text" readOnly rows={8} value={text} hidden={state !== 'blocked'} aria-label="Workout text for the FORM app" />
      <div className="actions">
        <Button icon={state === 'copied' ? 'check' : 'copy'} onClick={() => void copy()}>
          {state === 'copied' ? 'Copied' : 'Copy text for FORM'}
        </Button>
      </div>
      <p className="subtitle" role="status">
        {state === 'blocked'
          ? 'This app blocked the copy. The text is selected, so copy it from here.'
          : 'In the FORM app, paste it into “Create from text”.'}
      </p>
    </div>
  );
}

mountView(PlannedWorkoutView);
