import { mountView } from '../shared/mount.js';
import { useView } from '../shared/use-view.js';
import { clock, longDay, parseClockTime, parseDay, parseDuration, parseNumber, parseUnit, round, signed } from '../shared/format.js';
import { Header, Notice, Readouts, Skeleton, Status, ViewRoot, type ReadoutItem } from '../shared/ui.js';
import { formZone } from '../training-load/form-zones.js';

interface Planned {
  name?: string;
  expected_tss?: number;
  expected_duration?: string;
  sport?: string;
  source?: string;
}

interface Completed {
  name?: string;
  start_time?: string;
  duration?: string;
  tss?: number;
  activity_type?: string;
}

interface Stat {
  average?: string;
  stddev?: string;
}

interface Output {
  current_time?: string;
  overview?: {
    training_phase?: { name: string; week: number; weeks_remaining?: number | null } | null;
    races?: Array<{ name?: string; sport?: string }>;
    annotations?: Array<{ category?: string; name?: string }>;
  };
  readiness?: {
    whoop?: {
      recovery?: { recovery_score?: string; recovery_level?: string; hrv_rmssd?: string } | null;
      sleep?: { sleep_performance?: string; sleep_summary?: { total_in_bed_time?: string; total_awake_time?: string } } | null;
    } | null;
    wellness?: { hrv?: string; sleep_duration?: string; sleep_score?: number; readiness?: number } | null;
    baseline?: { hrv?: Stat; sleep?: Stat } | null;
  };
  load?: { fitness?: { ctl?: number; tsb?: number } | null };
  workouts?: { planned?: Planned[]; completed?: Completed[] };
  weather?: Array<{
    location?: string;
    current_conditions?: { condition?: string; temperature?: string } | null;
    daily_summary?: { condition?: string; temperature_max?: string; temperature_min?: string; wind_speed?: string; precipitation_chance?: string };
  }>;
  data_status?: Record<string, 'not_configured' | 'fetch_failed' | 'no_data'>;
}

const DISPLAY_MODES = ['inline'] as const;

export function TodayView() {
  const view = useView<Record<string, never>, Output>('today', [...DISPLAY_MODES]);
  const data = view.output;

  if (view.failure) {
    return (
      <ViewRoot mode="inline">
        <Notice tone="error">{view.failure}</Notice>
      </ViewRoot>
    );
  }
  if (!data) {
    return (
      <ViewRoot mode="inline" busy>
        <Skeleton height={20} width={200} />
        <Skeleton height={44} />
        <Skeleton height={64} />
      </ViewRoot>
    );
  }

  const day = parseDay(data.current_time);
  const phase = data.overview?.training_phase;
  const race = data.overview?.races?.[0];
  const subtitle = race?.name
    ? `Race day: ${race.name}`
    : phase
      ? `${phase.name}, week ${phase.week}${phase.weeks_remaining != null ? ` of ${phase.week + phase.weeks_remaining}` : ''}`
      : undefined;
  const missing = missingNotes(data);

  return (
    <ViewRoot mode="inline">
      <Header title={day != null ? longDay(day) : 'Today'} subtitle={subtitle} />
      <Readouts items={readiness(data)} />
      {missing && <p className="subtitle">{missing}</p>}
      <WorkoutList planned={data.workouts?.planned ?? []} completed={data.workouts?.completed ?? []} />
      {(data.overview?.annotations ?? []).map((a, i) => (
        <p key={i} className="subtitle">
          {a.category ? `${a.category}: ` : ''}
          {a.name}
        </p>
      ))}
      {(data.weather ?? []).slice(0, 2).map((w, i) => (
        <p key={i} className="weather">
          {weatherLine(w)}
        </p>
      ))}
    </ViewRoot>
  );
}

/** Four readouts at most: recovery, sleep, HRV against its usual range, and form. */
function readiness(data: Output): ReadoutItem[] {
  const items: ReadoutItem[] = [];
  const whoop = data.readiness?.whoop;
  const wellness = data.readiness?.wellness;
  const baseline = data.readiness?.baseline;

  const recovery = whoop?.recovery?.recovery_score;
  if (recovery) {
    items.push({ label: 'Recovery', value: round(parseNumber(recovery) ?? 0, 0), unit: '%', note: whoop?.recovery?.recovery_level });
  } else if (wellness?.readiness != null) {
    items.push({ label: 'Readiness', value: wellness.readiness });
  }

  const asleep = sleepSeconds(data);
  if (asleep != null) {
    const usual = parseDuration(baseline?.sleep?.average);
    items.push({
      label: 'Sleep',
      value: hoursMinutes(asleep),
      note: whoop?.sleep?.sleep_performance
        ? `${whoop.sleep.sleep_performance} of need`
        : usual != null
          ? `Usual ${hoursMinutes(usual)}`
          : undefined,
    });
  }

  const hrv = whoop?.recovery?.hrv_rmssd ?? wellness?.hrv;
  const hrvValue = parseNumber(hrv);
  if (hrvValue != null) {
    const avg = parseNumber(baseline?.hrv?.average);
    const sd = parseNumber(baseline?.hrv?.stddev);
    const note =
      avg != null && sd != null ? (
        hrvValue < avg - sd ? (
          <Status tone="caution">Below usual {round(avg, 0)}</Status>
        ) : hrvValue > avg + sd ? (
          <Status tone="neutral">Above usual {round(avg, 0)}</Status>
        ) : (
          <Status tone="good">Usual range</Status>
        )
      ) : undefined;
    items.push({ label: 'HRV', value: round(hrvValue, 0), unit: parseUnit(hrv) || 'ms', note });
  }

  const fitness = data.load?.fitness;
  if (fitness?.tsb != null) {
    const zone = fitness.ctl != null ? formZone(fitness.tsb, fitness.ctl) : null;
    items.push({ label: 'Form', value: signed(fitness.tsb, 0), note: zone ? <Status tone={zone.tone}>{zone.label}</Status> : undefined });
  }
  return items.slice(0, 4);
}

function sleepSeconds(data: Output): number | null {
  const summary = data.readiness?.whoop?.sleep?.sleep_summary;
  const inBed = parseDuration(summary?.total_in_bed_time);
  const awake = parseDuration(summary?.total_awake_time);
  if (inBed != null) return inBed - (awake ?? 0);
  return parseDuration(data.readiness?.wellness?.sleep_duration);
}

function hoursMinutes(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function WorkoutList({ planned, completed }: { planned: Planned[]; completed: Completed[] }) {
  // A planned workout already done shows once, as done.
  const pending = planned.filter((p) => !isDone(p, completed));
  if (pending.length === 0 && completed.length === 0) {
    return <p className="subtitle">Nothing planned today.</p>;
  }
  return (
    <ul className="day-list" aria-label="Today’s workouts">
      {completed.map((w, i) => (
        <li key={`c${i}`}>
          <span className="day-name">{w.name ?? w.activity_type ?? 'Workout'}</span>
          <span className="day-meta">{[shortDuration(w.duration), w.tss != null ? `${Math.round(w.tss)} load` : null].filter(Boolean).join(', ')}</span>
          <Status tone="good">{parseClockTime(w.start_time) ? `Done at ${parseClockTime(w.start_time)}` : 'Done'}</Status>
        </li>
      ))}
      {pending.map((w, i) => (
        <li key={`p${i}`}>
          <span className="day-name">{w.name ?? w.sport ?? 'Workout'}</span>
          <span className="day-meta">
            {[shortDuration(w.expected_duration), w.expected_tss != null ? `${w.expected_tss} load` : null].filter(Boolean).join(', ')}
          </span>
          <Status tone="neutral">Planned</Status>
        </li>
      ))}
    </ul>
  );
}

/** Whether a planned workout is done: matched loosely by name, since TrainerRoad rides arrive renamed. */
function isDone(planned: Planned, completed: Completed[]): boolean {
  const name = planned.name?.toLowerCase();
  return !!name && completed.some((c) => c.name?.toLowerCase().includes(name));
}

function shortDuration(value: string | undefined): string | null {
  const seconds = parseDuration(value);
  if (seconds == null) return null;
  return seconds >= 3600 ? hoursMinutes(seconds) : `${clock(seconds).replace(/:\d\d$/, '')} min`;
}

function weatherLine(w: NonNullable<Output['weather']>[number]): string {
  const d = w.daily_summary;
  const now = w.current_conditions;
  const parts = [
    now?.condition ?? d?.condition,
    now?.temperature ? `${tidy(now.temperature)} now` : null,
    d?.temperature_min && d?.temperature_max ? `${tidy(d.temperature_min)} to ${tidy(d.temperature_max)}` : null,
    d?.wind_speed ? `wind ${tidy(d.wind_speed)}` : null,
  ].filter(Boolean);
  return `${w.location ? `${w.location}: ` : ''}${parts.join(', ')}`.replace(/: (\w)/, (_, c: string) => `: ${c.toLowerCase()}`);
}

/** "17.1 °F" → "17°F", "-0.0 °F" → "0°F". */
function tidy(value: string): string {
  const n = parseNumber(value);
  const unit = parseUnit(value);
  if (n == null) return value;
  const rounded = Math.round(n) === 0 ? 0 : Math.round(n);
  return unit.startsWith('°') ? `${rounded}${unit.replace(' ', '')}` : `${rounded} ${unit}`;
}

/** What each data_status section is called on the card. */
const SOURCE_NAMES: Record<string, string> = {
  whoop_recovery: 'Whoop',
  whoop_sleep: 'Whoop',
  whoop_strain: 'Whoop',
  fitness: 'fitness',
  wellness: 'wellness',
  completed_workouts: 'workouts',
  planned_workouts: 'workouts',
  weather: 'the weather',
};

/** What failed to load, and an offer to connect Whoop only when no other source has recovery or sleep. */
function missingNotes(data: Output): string | null {
  const status = data.data_status ?? {};
  const notConnected = ['whoop_recovery', 'whoop_sleep'].some((k) => status[k] === 'not_configured');
  const wellness = data.readiness?.wellness;
  const covered = sleepSeconds(data) != null || wellness?.readiness != null || wellness?.hrv != null;
  const offer = notConnected && !covered && status.wellness !== 'fetch_failed' ? 'Connect Whoop to see recovery and sleep.' : null;
  const failed = [...new Set(Object.entries(status).filter(([, v]) => v === 'fetch_failed').map(([k]) => SOURCE_NAMES[k] ?? k.replace(/_/g, ' ')))];
  if (failed.length === 0) return offer;
  const list = failed.length === 1 ? failed[0] : `${failed.slice(0, -1).join(', ')} and ${failed[failed.length - 1]}`;
  return [`Couldn’t load ${list} just now. Ask again in a moment.`, offer].filter(Boolean).join(' ');
}

mountView(TodayView);
