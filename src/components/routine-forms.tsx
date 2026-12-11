'use client';

import { useActionState, useState } from 'react';
import { runRoutine, saveRoutine, type RunRoutineFormState, type SettingsFormState } from '../web/settings-actions.js';
import { DEFAULT_ROUTINE_SPORTS, ROUTINE_SPORTS, ROUTINE_TRIGGERS, type RoutineTrigger } from '../users/routines.js';
import type { ActivityType } from '../types/index.js';
import { ActivityLink } from './activity-link.js';
import { LocalDate } from './local-date.js';
import { SignInButton } from './sign-in-button.js';
import { Actions, Choice, ChoiceGroup, Field, INPUT_CLASS, Notice, buttonClass } from './ui.js';

/** Each trigger, as the athlete reads it, with how often it runs. */
const TRIGGERS: Record<RoutineTrigger, { label: string; hint: string }> = {
  activity_uploaded: {
    label: 'You upload an activity to Intervals.icu',
    hint: "Once per activity, for activities from the last 2 days. If you use Whoop, it waits up to an hour for Whoop's strain.",
  },
  whoop_recovery: {
    label: 'Whoop scores your recovery',
    hint: 'Once a day, usually soon after you wake up.',
  },
  whoop_sleep: {
    label: 'Whoop scores your sleep',
    hint: "Once a day, for your main sleep. Naps don't count.",
  },
};

/** Sports by the names athletes use. */
export const SPORT_NAMES: Record<ActivityType, string> = {
  Cycling: 'Ride',
  Running: 'Run',
  Swimming: 'Swim',
  Strength: 'Strength',
  Rowing: 'Rowing',
  Hiking: 'Hiking',
  Skiing: 'Skiing',
  Other: 'Other',
};

/** A task as the edit form shows it: everything but the token. */
export interface RoutineFormValues {
  id: string;
  name: string;
  trigger: RoutineTrigger;
  sports: ActivityType[];
  url: string;
}

const INITIAL: SettingsFormState = { error: null, saved: false };

/**
 * Add a task, or edit one. `unavailable` gives, per trigger, why it can't be
 * picked here (no webhook secret, no Whoop); a task keeps the trigger it has.
 */
export function RoutineForm({
  routine,
  unavailable,
}: {
  routine?: RoutineFormValues;
  unavailable: Record<RoutineTrigger, string | null>;
}) {
  const [state, action, pending] = useActionState(saveRoutine, INITIAL);
  const firstAvailable = ROUTINE_TRIGGERS.find((t) => !unavailable[t]) ?? 'activity_uploaded';
  const [trigger, setTrigger] = useState<RoutineTrigger>(routine?.trigger ?? firstAvailable);
  const prefix = routine ? `routine-${routine.id}` : 'routine-new';
  const sports = routine?.trigger === 'activity_uploaded' ? routine.sports : DEFAULT_ROUTINE_SPORTS;

  return (
    <form action={action} className="space-y-5">
      {routine && <input type="hidden" name="routineId" value={routine.id} />}
      {state.error && <Notice tone="error">{state.error}</Notice>}
      {state.saved && <Notice tone="ok">{routine ? 'Task updated.' : 'Task added.'}</Notice>}

      <Field label="Name" htmlFor={`${prefix}-name`} hint="Just for you, so you can tell your tasks apart.">
        <input
          id={`${prefix}-name`}
          name="name"
          type="text"
          required
          maxLength={60}
          autoComplete="off"
          aria-describedby={`${prefix}-name-hint`}
          defaultValue={routine?.name ?? ''}
          placeholder="Workout analysis"
          className={INPUT_CLASS}
        />
      </Field>

      <ChoiceGroup legend="Runs when">
        {ROUTINE_TRIGGERS.map((t) => (
          <Choice
            key={t}
            type="radio"
            name="trigger"
            value={t}
            label={TRIGGERS[t].label}
            hint={TRIGGERS[t].hint}
            disabledReason={t === routine?.trigger ? null : unavailable[t]}
            checked={trigger === t}
            onChange={(checked) => checked && setTrigger(t)}
          />
        ))}
      </ChoiceGroup>

      {trigger === 'activity_uploaded' && (
        <ChoiceGroup legend="Sports" layout="inline">
          {ROUTINE_SPORTS.map((sport) => (
            <Choice
              key={sport}
              type="checkbox"
              name="sports"
              value={sport}
              label={SPORT_NAMES[sport]}
              defaultChecked={sports.includes(sport)}
              layout="inline"
            />
          ))}
        </ChoiceGroup>
      )}

      <Field label="Trigger URL" htmlFor={`${prefix}-url`} hint="From the task's API trigger in Claude Code. It ends in /fire.">
        <input
          id={`${prefix}-url`}
          name="url"
          type="url"
          required
          autoComplete="off"
          spellCheck={false}
          aria-describedby={`${prefix}-url-hint`}
          defaultValue={routine?.url ?? ''}
          placeholder="https://api.anthropic.com/v1/claude_code/routines/…/fire"
          className={INPUT_CLASS}
        />
      </Field>
      <Field
        label="Token"
        htmlFor={`${prefix}-token`}
        hint={routine ? 'Leave blank to keep the saved token.' : "The trigger's token. It's stored encrypted."}
      >
        <input
          id={`${prefix}-token`}
          name="token"
          type="password"
          required={!routine}
          autoComplete="off"
          aria-describedby={`${prefix}-token-hint`}
          className={INPUT_CLASS}
        />
      </Field>

      <button type="submit" disabled={pending} className={buttonClass('primary')}>
        {pending ? 'Saving…' : routine ? 'Save changes' : 'Add task'}
      </button>
    </form>
  );
}

/** Start a task now, even if it already ran for that activity or day, to try out changes. */
export function RunRoutineForm({ routineId, trigger }: { routineId: string; trigger: RoutineTrigger }) {
  const [state, action, pending] = useActionState<RunRoutineFormState, FormData>(runRoutine, {
    error: null,
    needsPermission: false,
    started: null,
  });
  const fieldId = `run-${routineId}-activity`;
  const intro =
    trigger === 'activity_uploaded'
      ? 'Run this task on any activity, even one it already ran for, to try out changes.'
      : `Run this task for ${trigger === 'whoop_recovery' ? 'your latest recovery' : 'your latest sleep'}, even if it already ran for it, to try out changes.`;

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="routineId" value={routineId} />
      <p className="text-muted">{intro}</p>
      {state.error && <Notice tone="error">{state.error}</Notice>}
      {state.started && (
        <Notice tone="ok">
          {'activityId' in state.started ? (
            <>
              Task started for {state.started.latest ? 'your latest activity, ' : 'activity '}
              <ActivityLink id={state.started.activityId} />.
            </>
          ) : (
            <>
              Task started for <LocalDate iso={state.started.date} allDay />.
            </>
          )}
        </Notice>
      )}
      {trigger === 'activity_uploaded' && (
        <Field
          label="Activity ID (optional)"
          htmlFor={fieldId}
          hint="An ID like i12345678, or the activity's Intervals.icu link. Leave blank for your latest activity."
        >
          <input
            id={fieldId}
            name="activityId"
            type="text"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${fieldId}-hint`}
            placeholder="i12345678"
            className={INPUT_CLASS}
          />
        </Field>
      )}
      <Actions>
        {state.needsPermission && <SignInButton label="Reconnect Intervals.icu" large={false} />}
        <button type="submit" disabled={pending} className={buttonClass(state.needsPermission ? 'secondary' : 'primary')}>
          {pending ? 'Starting…' : 'Run task'}
        </button>
      </Actions>
    </form>
  );
}
