import type { ReactNode } from 'react';
import type { SavedRoutine, RoutineTrigger } from '../users/routines.js';
import { INTERVALS_SPORTS, SPORT_GROUPS } from '../users/activity-types.js';
import { MAX_ROUTINES } from '../users/routines.js';
import { formatClockTime } from '../users/quiet-hours.js';
import type { RoutineRun } from '../webhooks/routine-last-run.js';
import type { TriggerAvailability } from '../web/task-availability.js';
import { deleteRoutine, setRoutinePaused } from '../web/settings-actions.js';
import { ActivityLink } from './activity-link.js';
import { ActionButton, ConfirmButton, FormDialog } from './confirm-button.js';
import { LocalDate } from './local-date.js';
import { RoutineForm, RunRoutineForm, type RoutineFormValues } from './routine-forms.js';
import { Actions, EmptyState, Row, RowList, type Status } from './ui.js';

export type { TriggerAvailability };

/** "a", "a or b", "a, b or c". */
function either(words: string[]): string {
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
}

/** The most kinds of activity the sentence names before it counts the rest. */
const MAX_NAMED = 4;

/**
 * What an upload task runs for, as "each ___": a family's noun when it takes
 * the whole family ("ride"), else each type's ("virtual ride").
 */
export function sportsPhrase(sports: readonly string[]): string {
  const picked = new Set(sports);
  if (INTERVALS_SPORTS.every((s) => picked.has(s.type))) return 'activity';
  const words = SPORT_GROUPS.flatMap((group) => {
    const types = group.sports.filter((s) => picked.has(s.type));
    if (types.length === 0) return [];
    return types.length === group.sports.length ? [group.noun] : types.map((s) => s.noun);
  });
  if (words.length <= MAX_NAMED) return either(words);
  const rest = words.length - (MAX_NAMED - 1);
  return either([...words.slice(0, MAX_NAMED - 1), `${rest} other kinds of activity`]);
}

/** When the task runs, in one sentence, without its quiet hours. Without Whoop, there's nothing to wait for. */
function whenItRuns(routine: SavedRoutine, whoopLinked: boolean): string {
  switch (routine.trigger) {
    case 'activity_uploaded': {
      const sports = sportsPhrase(routine.sports);
      return routine.waitForWhoop && whoopLinked
        ? `Runs once for each ${sports} you upload to Intervals.icu, after Whoop scores it`
        : `Runs once for each ${sports}, as soon as you upload it to Intervals.icu`;
    }
    case 'whoop_recovery':
      return 'Runs once a day, when Whoop scores your recovery';
    case 'whoop_sleep':
      return 'Runs once a day, when Whoop scores your main sleep';
  }
}

/** When the task runs, in one sentence, quiet hours included. */
export function triggerSentence(routine: SavedRoutine, whoopLinked: boolean): string {
  const quiet = routine.quietHours;
  const except = quiet ? `, except from ${formatClockTime(quiet.start)} to ${formatClockTime(quiet.end)}` : '';
  return `${whenItRuns(routine, whoopLinked)}${except}.`;
}

const WAITING: Record<RoutineTrigger, string> = {
  activity_uploaded: 'Waiting for your next upload.',
  whoop_recovery: 'Waiting for Whoop to score your recovery.',
  whoop_sleep: 'Waiting for Whoop to score your sleep.',
};

/** What the run was for: an activity link, or a day. */
function Subject({ run }: { run: RoutineRun }) {
  if (run.activityId) {
    return (
      <>
        activity <ActivityLink id={run.activityId} />
      </>
    );
  }
  return <LocalDate iso={run.date!} allDay />;
}

/** Why a run was skipped for quiet hours, after "Didn't run for …:". */
const SKIPPED: Record<RoutineTrigger, string> = {
  activity_uploaded: 'you uploaded it during quiet hours.',
  whoop_recovery: 'Whoop scored your recovery during quiet hours.',
  whoop_sleep: 'Whoop scored your sleep during quiet hours.',
};

/** Why a run was refused, from the task's HTTP status. */
function rejectionReason(status: number | undefined): string {
  if (status === 401 || status === 403) return 'the task rejected its token. Paste a new token under Edit.';
  if (status === 404) return "the task wasn't found. Check its trigger URL under Edit.";
  return `the task refused it${status ? ` (HTTP ${status})` : ''}. Check it under Edit.`;
}

/** The latest run, in words. */
function LastRun({ trigger, run, now }: { trigger: RoutineTrigger; run: RoutineRun | undefined; now: number }) {
  if (!run) return <p>{WAITING[trigger]}</p>;
  const httpStatus = run.status ? ` (HTTP ${run.status})` : '';
  switch (run.outcome) {
    case 'rejected':
      return (
        <p>
          Didn't run for <Subject run={run} />: {rejectionReason(run.status)}
        </p>
      );
    case 'skipped':
      return (
        <p>
          Didn't run for <Subject run={run} />: {SKIPPED[trigger]}
        </p>
      );
    case 'failed':
      return run.retryUntil && Date.parse(run.retryUntil) > now ? (
        <p>
          Didn't start for <Subject run={run} />
          {httpStatus}. Domestique keeps trying until <LocalDate iso={run.retryUntil} time />.
        </p>
      ) : (
        <p>
          Didn't run for <Subject run={run} />: the task kept failing{httpStatus}, so Domestique stopped trying.
        </p>
      );
    default:
      return (
        <p>
          Last ran <LocalDate iso={run.at} time />, for <Subject run={run} />.
        </p>
      );
  }
}

/** What the edit form starts with: everything but the token. */
export function routineFormValues(routine: SavedRoutine): RoutineFormValues {
  return {
    id: routine.id,
    name: routine.name,
    trigger: routine.trigger,
    sports: routine.sports,
    waitForWhoop: routine.waitForWhoop,
    quietHours: routine.quietHours,
    url: routine.url ?? '',
    hasToken: !routine.needsSetup && !routine.tokenUnreadable,
  };
}


function RoutineRow({
  routine,
  run,
  unavailable,
  whoopLinked,
  timezoneNote,
}: {
  routine: SavedRoutine;
  run: RoutineRun | undefined;
  unavailable: TriggerAvailability;
  whoopLinked: boolean;
  timezoneNote: ReactNode;
}) {
  const isWhoop = routine.trigger !== 'activity_uploaded';
  let status: Status = 'active';
  let problem: ReactNode = null;
  if (routine.paused) {
    status = 'paused';
    problem = <p>It won't run until you resume it.</p>;
  } else if (routine.needsSetup) {
    status = 'attention';
    problem = <p>Claude added this task. To finish setting it up, add its trigger URL and token under Edit.</p>;
  } else if (routine.tokenUnreadable) {
    status = 'attention';
    problem = <p>Domestique can't read the saved token, so this task won't run. Paste the token again under Edit.</p>;
  } else if (isWhoop && !whoopLinked) {
    status = 'attention';
    problem = <p>This task needs Whoop. Connect it under Services.</p>;
  } else if (unavailable[routine.trigger]) {
    status = 'unavailable';
    problem = <p>This task's trigger isn't available on this server anymore, so it won't run.</p>;
  } else if (run?.outcome === 'rejected' || run?.outcome === 'failed') {
    status = 'attention';
  }
  const headingId = `task-${routine.id}`;

  return (
    <Row id={headingId} name={routine.name} status={status}>
      <p className="text-muted">{triggerSentence(routine, whoopLinked)}</p>
      {problem ?? <LastRun trigger={routine.trigger} run={run} now={Date.now()} />}
      <Actions>
        {!routine.needsSetup && (
          <FormDialog trigger={{ label: 'Run now', icon: 'play' }} label={`Run ${routine.name}`}>
            <RunRoutineForm routineId={routine.id} trigger={routine.trigger} />
          </FormDialog>
        )}
        <FormDialog
          // A refused run is fixed under Edit, so it's the button to press (unless Resume is).
          trigger={{ label: 'Edit', icon: 'pen', variant: !routine.paused && (routine.needsSetup || routine.tokenUnreadable || run?.outcome === 'rejected') ? 'brand' : 'neutral' }}
          label={`Edit ${routine.name}`}
        >
          <RoutineForm
            routine={routineFormValues(routine)}
            unavailable={unavailable}
            whoopLinked={whoopLinked}
            timezoneNote={timezoneNote}
          />
        </FormDialog>
        <ActionButton
          action={setRoutinePaused}
          fields={{ routineId: routine.id, paused: String(!routine.paused) }}
          label={routine.paused ? 'Resume' : 'Pause'}
          icon={routine.paused ? 'circle-play' : 'circle-pause'}
          // A paused task is waiting on this button.
          variant={routine.paused ? 'brand' : 'neutral'}
          done={routine.paused ? 'Task resumed.' : 'Task paused.'}
          failure={`Couldn't ${routine.paused ? 'resume' : 'pause'} the task. Try again, or reload the page.`}
        />
        <ConfirmButton
          action={deleteRoutine}
          fields={{ routineId: routine.id }}
          label="Delete"
          icon="trash-can"
          confirmLabel="Delete task"
          question={`Delete ${routine.name}?`}
          detail="Domestique won't start it anymore. It stays in Claude Code."
          done="Task deleted."
          failure="Couldn't delete the task. Try again, or reload the page."
        />
      </Actions>
    </Row>
  );
}

/**
 * The athlete's Claude Code tasks: one row each, with Run now, Edit,
 * Pause or Resume, and Delete, then a button to add another.
 */
export function RoutineList({
  routines,
  runs,
  unavailable,
  whoopLinked,
  offered,
  isOwner,
  timezoneNote,
}: {
  routines: SavedRoutine[];
  runs: Map<string, RoutineRun>;
  unavailable: TriggerAvailability;
  whoopLinked: boolean;
  /** Whether this server offers any trigger at all. */
  offered: boolean;
  isOwner: boolean;
  /** Which timezone quiet hours are in (TimezoneNote). */
  timezoneNote: ReactNode;
}) {
  const anyAvailable = Object.values(unavailable).some((reason) => reason === null);
  if (routines.length === 0 && !offered) {
    return (
      <EmptyState icon="ban">
        Tasks aren't available on this server.
        {isOwner && (
          <>
            {' '}
            Set <code className="font-semibold text-ink">INTERVALS_WEBHOOK_SECRET</code> or connect a Whoop app to turn them on.
          </>
        )}
      </EmptyState>
    );
  }

  const canAdd = routines.length < MAX_ROUTINES && anyAvailable;
  const add = canAdd && (
    <FormDialog trigger={{ label: 'Add task', icon: 'plus', variant: routines.length === 0 ? 'brand' : 'neutral' }} label="Add task">
      <RoutineForm unavailable={unavailable} whoopLinked={whoopLinked} timezoneNote={timezoneNote} />
    </FormDialog>
  );

  return (
    <div className="space-y-4">
      {routines.length === 0 ? (
        <EmptyState icon="sparkles" action={add}>
          No tasks yet. Add one to have Claude analyze each workout, or check in when Whoop scores your recovery.
        </EmptyState>
      ) : (
        <>
          <RowList>
            {routines.map((routine) => (
              <RoutineRow
                key={routine.id}
                routine={routine}
                run={runs.get(routine.id)}
                unavailable={unavailable}
                whoopLinked={whoopLinked}
                timezoneNote={timezoneNote}
              />
            ))}
          </RowList>
          {routines.length >= MAX_ROUTINES ? (
            <p className="text-muted">You've reached the limit of {MAX_ROUTINES} tasks. Delete one to add another.</p>
          ) : (
            add
          )}
        </>
      )}
    </div>
  );
}
