'use client';

import { useActionState, useId } from 'react';
import {
  addWhoopFields,
  saveTrainerRoadCalendar,
  type SettingsFormState,
  type WhoopFieldsFormState,
} from '../web/settings-actions.js';
import { FormButtons, useDone } from './form-buttons.js';
import { SignInButton } from './sign-in-button.js';
import { Button, Notice } from './ui.js';

const INITIAL: SettingsFormState = { error: null, saved: false };

/** Connect TrainerRoad with its private calendar link, or replace the saved one. */
export function TrainerRoadForm({ configured }: { configured: boolean }) {
  const [state, action, pending] = useActionState(saveTrainerRoadCalendar, INITIAL);
  useDone(state, state.saved, configured ? 'Calendar link replaced.' : 'TrainerRoad connected.');
  const formId = useId();
  return (
    <>
      <form id={formId} action={action} className="space-y-4">
        {state.error && <Notice tone="error">{state.error}</Notice>}
        <wa-input
          suppressHydrationWarning
          label={configured ? 'New calendar link' : 'Calendar link'}
          hint="Your private calendar link, from the Connections page in TrainerRoad. It starts with https://www.trainerroad.com/."
          name="calendarUrl"
          type="url"
          required
          autocomplete="off"
          spellcheck={false}
          placeholder="https://www.trainerroad.com/…"
        ></wa-input>
      </form>
      <FormButtons formId={formId} label={configured ? 'Replace link' : 'Connect TrainerRoad'} icon={configured ? undefined : 'plug'} pending={pending} />
    </>
  );
}

/** Create the Whoop fields the athlete is missing in Intervals.icu. */
export function AddWhoopFieldsForm({ count }: { count: number }) {
  // On success the action redirects to ?whoop=fields_added, which says so in a toast.
  const [state, action, pending] = useActionState<WhoopFieldsFormState, FormData>(addWhoopFields, {
    error: null,
    needsPermission: false,
  });
  return (
    <form action={action} className="space-y-4">
      {state.error && <Notice tone="error">{state.error}</Notice>}
      {state.needsPermission ? (
        <SignInButton label="Reconnect Intervals.icu" large={false} />
      ) : (
        <Button type="submit" variant="brand" icon="plus" loading={pending}>
          {count === 1 ? 'Add missing field' : 'Add missing fields'}
        </Button>
      )}
    </form>
  );
}
