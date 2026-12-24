'use client';

import { Fragment, useEffect, useId, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation.js';
import { runRoutine, saveRoutine, type RunRoutineFormState, type SettingsFormState } from '../web/settings-actions.js';
import { DEFAULT_ROUTINE_SPORTS, ROUTINE_TRIGGERS, type RoutineTrigger } from '../users/routine-fields.js';
import type { QuietHours } from '../users/quiet-hours.js';
import { SPORT_GROUPS } from '../users/activity-types.js';
import { MAX_NAME_LENGTH, SAVED_TOKEN_MASK } from '../web/routine-form.js';
import { FormError, useFieldErrors } from './form-errors.js';
import { FormButtons, keepInput, useFormAction } from './form-buttons.js';
import { SignInButton } from './sign-in-button.js';
import { Notice } from './ui.js';
import { useWaEvents } from './wa.js';

/** Each trigger, as the athlete reads it, with how often it runs. */
const TRIGGERS: Record<RoutineTrigger, { label: string; hint: string }> = {
  activity_uploaded: {
    label: 'You upload an activity to Intervals.icu',
    hint: 'Once per activity from the last 2 days.',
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

/** What a new task's quiet hours start at: overnight. */
const DEFAULT_QUIET_HOURS: QuietHours = { start: '22:00', end: '07:00' };

/** Where athletes find their tasks, and each one's API trigger, in Claude Code. */
const CLAUDE_CODE_TASKS = 'https://claude.ai/code/routines';

/** A titled part of the task form. */
function FormPart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-5 border-t border-line pt-5">
      <legend className="float-left w-full text-lg font-bold">{title}</legend>
      <div className="clear-both space-y-5">{children}</div>
    </fieldset>
  );
}

/** A task as the edit form shows it: everything but the token. */
export interface RoutineFormValues {
  id: string;
  name: string;
  trigger: RoutineTrigger;
  /** Intervals.icu activity types. */
  sports: string[];
  waitForWhoop: boolean;
  quietHours: QuietHours | null;
  /** Empty on a task Claude added, until the athlete pastes it. */
  url: string;
  /** Whether a usable token is saved: if not, the field starts empty and must be filled. */
  hasToken: boolean;
}

const INITIAL: SettingsFormState = { error: null, saved: false };

/** "Dec 11", for a calendar day. */
function dayText(date: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(date));
}

/**
 * Add a task, or edit one. `unavailable` gives, per trigger, why it can't be
 * picked here (no webhook secret, no Whoop); a task keeps the trigger it has.
 * Waiting for Whoop Strain needs Whoop: without it, the box can't be changed
 * and a task keeps what it has.
 */
export function RoutineForm({
  routine,
  unavailable,
  whoopLinked,
  timezoneNote,
  returnTo,
}: {
  routine?: RoutineFormValues;
  unavailable: Record<RoutineTrigger, string | null>;
  whoopLinked: boolean;
  /** Which timezone quiet hours are in (TimezoneNote). */
  timezoneNote: ReactNode;
  /** Where to go once it's saved, when the form isn't in a dialog. */
  returnTo?: string;
}) {
  const [state, action, pending] = useFormAction(saveRoutine, INITIAL, (s) => (s.saved ? (routine ? 'Task updated.' : 'Task added.') : null));
  const router = useRouter();
  useEffect(() => {
    if (state.saved && returnTo) router.push(returnTo);
  }, [state, returnTo, router]);
  const tokenSaved = routine?.hasToken ?? false;
  const firstAvailable = ROUTINE_TRIGGERS.find((t) => !unavailable[t]) ?? 'activity_uploaded';
  const [trigger, setTrigger] = useState<RoutineTrigger>(routine?.trigger ?? firstAvailable);
  const triggers = useWaEvents<HTMLElement>({
    change: (event) => setTrigger((event.currentTarget as HTMLInputElement).value as RoutineTrigger),
  });
  const [quiet, setQuiet] = useState(Boolean(routine?.quietHours));
  const quietBox = useWaEvents<HTMLElement>({
    change: (event) => setQuiet((event.currentTarget as HTMLInputElement).checked),
  });
  const quietHours = routine?.quietHours ?? DEFAULT_QUIET_HOURS;
  const formId = useId();
  const field = useFieldErrors(state, formId);
  const sports = routine?.trigger === 'activity_uploaded' ? routine.sports : DEFAULT_ROUTINE_SPORTS;
  // New upload tasks wait, as they always did, for athletes with Whoop.
  const waitForWhoop = routine?.trigger === 'activity_uploaded' ? routine.waitForWhoop : whoopLinked;

  return (
    <>
      <form id={formId} action={action} onReset={keepInput} className="space-y-6">
        {routine && <input type="hidden" name="routineId" value={routine.id} />}
        <FormError state={state} />

        <wa-input
          suppressHydrationWarning
          label="Name"
          {...field('name', 'Only you see it.')}
          name="name"
          required
          maxlength={MAX_NAME_LENGTH}
          autocomplete="off"
          value={routine?.name ?? ''}
          placeholder="Workout analysis"
        ></wa-input>

        <FormPart title="When it runs">
          <wa-radio-group suppressHydrationWarning ref={triggers} label="Run when" {...field('trigger')} name="trigger" value={trigger} required>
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
            <>
              <wa-combobox
                suppressHydrationWarning
                label="Sports"
                {...field('sports', 'Virtual rides, trail runs and the like are separate sports.')}
                name="sports"
                multiple
                with-clear
                max-options-visible={4}
                placeholder="Pick one or more"
                className="[--tag-max-size:20ch]"
                required
              >
                {SPORT_GROUPS.map((group, i) => (
                  <Fragment key={group.name}>
                    {i > 0 && <wa-divider suppressHydrationWarning></wa-divider>}
                    <small className="block px-3 pt-1 pb-0.5 text-xs font-semibold text-muted">{group.name}</small>
                    {group.sports.map((s) => (
                      <wa-option suppressHydrationWarning key={s.type} value={s.type} selected={sports.includes(s.type)}>
                        {s.label}
                      </wa-option>
                    ))}
                  </Fragment>
                ))}
              </wa-combobox>
              <wa-checkbox
                suppressHydrationWarning
                name="waitForWhoop"
                checked={waitForWhoop}
                disabled={!whoopLinked}
                // The hint lines up with the label, as the radios' hints do: past the
                // box (1.25em) and its gap (0.5em), in the control's 1rem.
                className="[&::part(hint)]:ps-[1.75rem]"
                hint={whoopLinked ? "Runs once Whoop scores the workout, or after an hour if it doesn't." : 'Connect Whoop first.'}
              >
                Wait for Whoop Strain
              </wa-checkbox>
              {/* A disabled box sends nothing, so keep the saved choice for when Whoop is back. */}
              {!whoopLinked && waitForWhoop && <input type="hidden" name="waitForWhoop" value="on" />}
            </>
          )}

          <div className="space-y-4">
            <wa-checkbox
              suppressHydrationWarning
              ref={quietBox}
              name="quietHours"
              checked={quiet}
              className="[&::part(hint)]:ps-[1.75rem]"
              hint="Hours when the task won't run."
            >
              Set quiet hours
            </wa-checkbox>
            {quiet && (
              // Indented under the box, like its hint.
              <div className="space-y-2 ps-[1.75rem]">
                <div className="grid grid-cols-2 gap-4">
                  <wa-time-input suppressHydrationWarning label="From" {...field('quietStart')} name="quietStart" required value={quietHours.start}></wa-time-input>
                  <wa-time-input suppressHydrationWarning label="Until" {...field('quietEnd')} name="quietEnd" required value={quietHours.end}></wa-time-input>
                </div>
                <p className="text-sm text-muted">{timezoneNote}</p>
              </div>
            )}
          </div>
        </FormPart>

        <FormPart title="Claude Code connection">
          <div className="text-[0.9375rem] leading-relaxed text-muted">
            <p>To get the URL and token:</p>
            <ol className="mt-1 list-decimal space-y-1 pl-5">
              <li>
                Edit the task in{' '}
                <a href={CLAUDE_CODE_TASKS} target="_blank" rel="noreferrer" className="underline">
                  Claude Code
                </a>
                , and add an API trigger to it.
              </li>
              <li>Copy the fire URL.</li>
              <li>Generate a token and copy it. Claude Code shows it only once.</li>
            </ol>
          </div>
          <wa-input
            suppressHydrationWarning
            label="Trigger URL"
            {...field('url', 'It ends in /fire.')}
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
            {...field('token', tokenSaved ? 'Saved. To replace it, clear the field and paste the new one.' : "It's stored encrypted.")}
            name="token"
            type="password"
            required={!tokenSaved}
            autocomplete="off"
            value={tokenSaved ? SAVED_TOKEN_MASK : ''}
          ></wa-input>
        </FormPart>
      </form>
      <FormButtons formId={formId} label={routine ? 'Save changes' : 'Add task'} pending={pending} />
    </>
  );
}

/** Start a task now, even if it already ran for that activity or day, to try out changes. */
export function RunRoutineForm({ routineId, trigger }: { routineId: string; trigger: RoutineTrigger }) {
  const [state, action, pending] = useFormAction<RunRoutineFormState>(
    runRoutine,
    { error: null, needsPermission: false, started: null },
    ({ started }) => {
      if (started === null) return null;
      return 'activityId' in started
        ? `Task started for ${started.latest ? 'your latest activity, ' : 'activity '}${started.activityId}.`
        : `Task started for ${dayText(started.date)}.`;
    }
  );
  const formId = useId();
  const field = useFieldErrors(state, formId);
  const intro =
    trigger === 'activity_uploaded'
      ? 'Try the task on any activity, even one it already ran for.'
      : `Try the task on your latest ${trigger === 'whoop_recovery' ? 'recovery' : 'sleep'}, even if it already ran for it.`;

  return (
    <>
      <form id={formId} action={action} onReset={keepInput} className="space-y-5">
        <input type="hidden" name="routineId" value={routineId} />
        <p className="text-muted">{intro}</p>
        {state.error && !state.field && (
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
            {...field('activityId', 'An ID or an Intervals.icu link. Leave blank for your latest activity.')}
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
