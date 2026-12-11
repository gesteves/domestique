'use client';

import { useActionState, useId, useState } from 'react';
import { runRoutine, saveRoutine, type RunRoutineFormState, type SettingsFormState } from '../web/settings-actions.js';
import { DEFAULT_ROUTINE_SPORTS, ROUTINE_SPORTS, ROUTINE_TRIGGERS, type RoutineTrigger } from '../users/routines.js';
import type { ActivityType } from '../types/index.js';
import { SAVED_TOKEN_MASK } from '../web/routine-form.js';
import { FormButtons, useDone } from './form-buttons.js';
import { SignInButton } from './sign-in-button.js';
import { Notice } from './ui.js';
import { useWaEvents } from './wa.js';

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

/** "Dec 11", for a calendar day. */
function dayText(date: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(date));
}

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
  useDone(state, state.saved, routine ? 'Task updated.' : 'Task added.');
  const firstAvailable = ROUTINE_TRIGGERS.find((t) => !unavailable[t]) ?? 'activity_uploaded';
  const [trigger, setTrigger] = useState<RoutineTrigger>(routine?.trigger ?? firstAvailable);
  const triggers = useWaEvents<HTMLElement>({
    change: (event) => setTrigger((event.currentTarget as HTMLInputElement).value as RoutineTrigger),
  });
  const formId = useId();
  const sports = routine?.trigger === 'activity_uploaded' ? routine.sports : DEFAULT_ROUTINE_SPORTS;

  return (
    <>
      <form id={formId} action={action} className="space-y-6">
        {routine && <input type="hidden" name="routineId" value={routine.id} />}
        {state.error && <Notice tone="error">{state.error}</Notice>}

        <wa-input
          suppressHydrationWarning
          label="Name"
          hint="Just for you, so you can tell your tasks apart."
          name="name"
          required
          maxlength={60}
          autocomplete="off"
          value={routine?.name ?? ''}
          placeholder="Workout analysis"
        ></wa-input>

        <wa-radio-group suppressHydrationWarning ref={triggers} label="Runs when" name="trigger" value={trigger} required>
          {ROUTINE_TRIGGERS.map((t) => {
            const reason = t === routine?.trigger ? null : unavailable[t];
            return (
              <wa-radio suppressHydrationWarning key={t} value={t} disabled={Boolean(reason)} className="py-1">
                <span className="font-semibold">{TRIGGERS[t].label}</span>
                <span className="mt-0.5 block text-sm text-muted">{reason ?? TRIGGERS[t].hint}</span>
              </wa-radio>
            );
          })}
        </wa-radio-group>

        {trigger === 'activity_uploaded' && (
          <wa-checkbox-group suppressHydrationWarning label="Sports" orientation="horizontal">
            {ROUTINE_SPORTS.map((sport) => (
              <wa-checkbox suppressHydrationWarning key={sport} name="sports" value={sport} checked={sports.includes(sport)}>
                {SPORT_NAMES[sport]}
              </wa-checkbox>
            ))}
          </wa-checkbox-group>
        )}

        <wa-input
          suppressHydrationWarning
          label="Trigger URL"
          hint="From the task's API trigger in Claude Code. It ends in /fire."
          name="url"
          type="url"
          required
          autocomplete="off"
          spellcheck={false}
          value={routine?.url ?? ''}
          placeholder="https://api.anthropic.com/v1/claude_code/routines/…/fire"
        ></wa-input>
        <wa-input
          suppressHydrationWarning
          label="Token"
          hint={routine ? 'Saved. To replace it, clear the field and paste the new token.' : "The trigger's token. It's stored encrypted."}
          name="token"
          type="password"
          required={!routine}
          autocomplete="off"
          value={routine ? SAVED_TOKEN_MASK : ''}
        ></wa-input>
      </form>
      <FormButtons formId={formId} label={routine ? 'Save changes' : 'Add task'} pending={pending} />
    </>
  );
}

/** Start a task now, even if it already ran for that activity or day, to try out changes. */
export function RunRoutineForm({ routineId, trigger }: { routineId: string; trigger: RoutineTrigger }) {
  const [state, action, pending] = useActionState<RunRoutineFormState, FormData>(runRoutine, {
    error: null,
    needsPermission: false,
    started: null,
  });
  const started = state.started;
  useDone(state, started !== null, () =>
    started === null
      ? ''
      : 'activityId' in started
        ? `Task started for ${started.latest ? 'your latest activity, ' : 'activity '}${started.activityId}.`
        : `Task started for ${dayText(started.date)}.`,
  );
  const formId = useId();
  const intro =
    trigger === 'activity_uploaded'
      ? 'Run this task on any activity, even one it already ran for, to try out changes.'
      : `Run this task for ${trigger === 'whoop_recovery' ? 'your latest recovery' : 'your latest sleep'}, even if it already ran for it, to try out changes.`;

  return (
    <>
      <form id={formId} action={action} className="space-y-5">
        <input type="hidden" name="routineId" value={routineId} />
        <p className="text-muted">{intro}</p>
        {state.error && (
          <Notice tone="error">
            <span className="block">{state.error}</span>
            {state.needsPermission && (
              <span className="mt-3 block">
                <SignInButton label="Reconnect Intervals.icu" large={false} />
              </span>
            )}
          </Notice>
        )}
        {trigger === 'activity_uploaded' && (
          <wa-input
            suppressHydrationWarning
            label="Activity ID (optional)"
            hint="An ID like i12345678, or the activity's Intervals.icu link. Leave blank for your latest activity."
            name="activityId"
            autocomplete="off"
            spellcheck={false}
            placeholder="i12345678"
          ></wa-input>
        )}
      </form>
      <FormButtons formId={formId} label="Run task" icon="play" pending={pending} />
    </>
  );
}
