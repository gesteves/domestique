'use client';

import { useActionState } from 'react';
import {
  addWhoopFields,
  saveTrainerRoadCalendar,
  type SettingsFormState,
  type WhoopFieldsFormState,
} from '../web/settings-actions.js';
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
