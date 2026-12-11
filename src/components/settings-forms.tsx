'use client';

import { useActionState } from 'react';
import {
  addWhoopFields,
  runAnalysis,
  saveAnalysisRoutine,
  saveTrainerRoadCalendar,
  type RunAnalysisFormState,
  type SettingsFormState,
  type WhoopFieldsFormState,
} from '../web/settings-actions.js';
import { ActivityLink } from './activity-link.js';
import { SignInButton } from './sign-in-button.js';
import { Actions, Field, INPUT_CLASS, Notice, buttonClass } from './ui.js';

const INITIAL: SettingsFormState = { error: null, saved: false };

function Status({ state, savedText }: { state: SettingsFormState; savedText: string }) {
  if (state.error) return <Notice tone="error">{state.error}</Notice>;
  if (state.saved) return <Notice tone="ok">{savedText}</Notice>;
  return null;
}

/** Connect TrainerRoad with its private calendar link, or replace the saved one. */
export function TrainerRoadForm({ configured }: { configured: boolean }) {
  const [state, action, pending] = useActionState(saveTrainerRoadCalendar, INITIAL);
  return (
    <form action={action} className="space-y-4">
      <Status state={state} savedText={configured ? 'Calendar link updated.' : 'TrainerRoad connected.'} />
      <Field
        label={configured ? 'New calendar link' : 'Calendar link'}
        htmlFor="calendarUrl"
        hint="Your private calendar link, from the Connections page in TrainerRoad. It starts with https://www.trainerroad.com/."
      >
        <input
          id="calendarUrl"
          name="calendarUrl"
          type="url"
          required
          autoComplete="off"
          spellCheck={false}
          aria-describedby="calendarUrl-hint"
          placeholder="https://www.trainerroad.com/…"
          className={INPUT_CLASS}
        />
      </Field>
      <button type="submit" disabled={pending} className={buttonClass('primary')}>
        {pending ? 'Checking the link…' : configured ? 'Save link' : 'Connect TrainerRoad'}
      </button>
    </form>
  );
}

/** Set up the Claude Code routine's URL and token, or change them. */
export function AnalysisRoutineForm({ configured, url }: { configured: boolean; url: string | null }) {
  const [state, action, pending] = useActionState(saveAnalysisRoutine, INITIAL);
  return (
    <form action={action} className="space-y-4">
      <Status state={state} savedText={configured ? 'Routine updated.' : 'Routine connected.'} />
      <Field label="Routine URL" htmlFor="routineUrl" hint="From the routine's API trigger in Claude Code. It ends in /fire.">
        <input
          id="routineUrl"
          name="routineUrl"
          type="url"
          required
          autoComplete="off"
          spellCheck={false}
          aria-describedby="routineUrl-hint"
          defaultValue={url ?? ''}
          placeholder="https://api.anthropic.com/v1/claude_code/routines/…/fire"
          className={INPUT_CLASS}
        />
      </Field>
      <Field
        label="Token"
        htmlFor="routineToken"
        hint={configured ? 'Leave blank to keep the saved token.' : "The trigger's token. It's stored encrypted."}
      >
        <input
          id="routineToken"
          name="routineToken"
          type="password"
          required={!configured}
          autoComplete="off"
          aria-describedby="routineToken-hint"
          className={INPUT_CLASS}
        />
      </Field>
      <button type="submit" disabled={pending} className={buttonClass('primary')}>
        {pending ? 'Saving…' : configured ? 'Save changes' : 'Connect routine'}
      </button>
    </form>
  );
}

/** Start the routine now for one activity, or the latest, even if it was analyzed before. */
export function RunAnalysisForm() {
  const [state, action, pending] = useActionState<RunAnalysisFormState, FormData>(runAnalysis, {
    error: null,
    needsPermission: false,
    started: null,
  });
  return (
    <form action={action} className="space-y-4">
      <p className="text-muted">Run your routine on any activity, even one it already analyzed, to try out changes.</p>
      {state.error && <Notice tone="error">{state.error}</Notice>}
      {state.started && (
        <Notice tone="ok">
          Routine started for {state.started.latest ? 'your latest activity, ' : 'activity '}
          <ActivityLink id={state.started.activityId} />.
        </Notice>
      )}
      <Field
        label="Activity ID (optional)"
        htmlFor="activityId"
        hint="An ID like i12345678, or the activity's Intervals.icu link. Leave blank for your latest activity."
      >
        <input
          id="activityId"
          name="activityId"
          type="text"
          autoComplete="off"
          spellCheck={false}
          aria-describedby="activityId-hint"
          placeholder="i12345678"
          className={INPUT_CLASS}
        />
      </Field>
      <Actions>
        {state.needsPermission && <SignInButton label="Reconnect Intervals.icu" large={false} />}
        <button type="submit" disabled={pending} className={buttonClass(state.needsPermission ? 'secondary' : 'primary')}>
          {pending ? 'Starting…' : 'Run routine'}
        </button>
      </Actions>
    </form>
  );
}

/** Create the Whoop fields the athlete is missing in Intervals.icu. */
export function AddWhoopFieldsForm({ count }: { count: number }) {
  const [state, action, pending] = useActionState<WhoopFieldsFormState, FormData>(addWhoopFields, {
    error: null,
    needsPermission: false,
  });
  return (
    <form action={action} className="space-y-4">
      {state.error && <Notice tone="error">{state.error}</Notice>}
      <Actions>
        {state.needsPermission ? (
          <SignInButton label="Reconnect Intervals.icu" large={false} />
        ) : (
          <button type="submit" disabled={pending} className={buttonClass('primary')}>
            {pending ? 'Adding fields…' : count === 1 ? 'Add missing field' : 'Add missing fields'}
          </button>
        )}
      </Actions>
    </form>
  );
}
