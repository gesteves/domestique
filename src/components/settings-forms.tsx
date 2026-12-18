'use client';

import { startTransition, useActionState, useId, type FormEvent } from 'react';
import {
  addWhoopFields,
  saveGarminApiKey,
  saveTrainerRoadCalendar,
  type GarminFormState,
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

/** Where athletes create a Garmin Connect personal API key. */
const GARMIN_KEY_PAGE = 'https://connect.garmin.com/app/settings/personalApiToken';

const GARMIN_INITIAL: GarminFormState = { error: null, saved: false, canSaveUnchecked: false, unchecked: false };

/**
 * Connect Garmin with a personal API key, or replace the saved one. Garmin
 * shows a key only once, so the form keeps it after an error (a form
 * `action` would reset the field), and when Garmin can't be reached to check
 * it, offers to save it without checking.
 */
export function GarminForm({ configured }: { configured: boolean }) {
  const [state, action, pending] = useActionState(saveGarminApiKey, GARMIN_INITIAL);
  useDone(state, state.saved, () => {
    if (state.unchecked) return 'Key saved. Domestique checks it when Garmin Connect is back.';
    return configured ? 'API key replaced.' : 'Garmin connected.';
  });
  const formId = useId();

  const send = (form: HTMLFormElement, unchecked: boolean) => {
    const data = new FormData(form);
    if (unchecked) data.set('unchecked', '1');
    startTransition(() => action(data));
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    send(event.currentTarget, false);
  };
  const saveUnchecked = () => {
    const form = document.getElementById(formId);
    if (form instanceof HTMLFormElement && form.reportValidity()) send(form, true);
  };

  return (
    <>
      <form id={formId} onSubmit={submit} className="space-y-4">
        {state.error &&
          (state.canSaveUnchecked ? (
            <Notice tone="warn">
              <div className="space-y-3">
                <p>{state.error}</p>
                <Button size="s" loading={pending} onClick={saveUnchecked}>
                  Save without checking
                </Button>
              </div>
            </Notice>
          ) : (
            <Notice tone="error">{state.error}</Notice>
          ))}
        <p className="text-muted">
          Create a key on the{' '}
          <a href={GARMIN_KEY_PAGE} target="_blank" rel="noreferrer" className="underline">
            Personal API page
          </a>{' '}
          in Garmin Connect. Keys last as long as you choose, and Garmin emails you a week before one expires.
        </p>
        <wa-input
          suppressHydrationWarning
          label={configured ? 'New API key' : 'API key'}
          hint="Garmin shows the key only once. It's stored encrypted."
          name="apiKey"
          type="password"
          required
          autocomplete="off"
          spellcheck={false}
        ></wa-input>
      </form>
      <FormButtons formId={formId} label={configured ? 'Replace key' : 'Connect Garmin'} icon={configured ? undefined : 'plug'} pending={pending} />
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
