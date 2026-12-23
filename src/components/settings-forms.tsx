'use client';

import { useActionState, useId, useState } from 'react';
import {
  addWhoopFields,
  saveGarminApiKey,
  saveTrainerRoadCalendar,
  saveTrainerRoadSettings,
  type SettingsFormState,
  type WhoopFieldsFormState,
} from '../web/settings-actions.js';
import { TRAINERROAD_SPORTS, type TrainerRoadSport } from '../utils/trainerroad-sports.js';
import { FormButtons, useDone } from './form-buttons.js';
import { SignInButton } from './sign-in-button.js';
import { Button, Notice } from './ui.js';
import { useWaEvents } from './wa.js';

const INITIAL: SettingsFormState = { error: null, saved: false };

/** Connect TrainerRoad with its private calendar link. */
export function TrainerRoadForm() {
  const [state, action, pending] = useActionState(saveTrainerRoadCalendar, INITIAL);
  useDone(state, state.saved, 'TrainerRoad connected.');
  const formId = useId();
  return (
    <>
      <form id={formId} action={action} className="space-y-4">
        {state.error && <Notice tone="error">{state.error}</Notice>}
        <wa-input
          suppressHydrationWarning
          label="Calendar link"
          hint="Your private calendar link, from the Connections page in TrainerRoad. It starts with https://www.trainerroad.com/."
          name="calendarUrl"
          type="url"
          required
          autocomplete="off"
          spellcheck={false}
          placeholder="https://www.trainerroad.com/…"
        ></wa-input>
      </form>
      <FormButtons formId={formId} label="Connect TrainerRoad" icon="plug" pending={pending} />
    </>
  );
}

const SPORT_LABELS: Record<TrainerRoadSport, string> = { cycling: 'Rides', running: 'Runs', swimming: 'Swims' };

/**
 * Change the calendar link, and which sports to sync (null for all of them).
 * The saved link is private, so it's never sent to the page: a blank field keeps it.
 */
export function TrainerRoadSettingsForm({ sports }: { sports: TrainerRoadSport[] | null }) {
  const [state, action, pending] = useActionState(saveTrainerRoadSettings, INITIAL);
  useDone(state, state.saved, 'TrainerRoad settings saved.');
  const [picked, setPicked] = useState<readonly string[]>(sports ?? TRAINERROAD_SPORTS);
  // The boxes' change events bubble up to the fieldset.
  const boxes = useWaEvents<HTMLFieldSetElement>({
    change: (event) => {
      const { value, checked } = event.target as HTMLInputElement;
      setPicked((now) => (checked ? [...now, value] : now.filter((sport) => sport !== value)));
    },
  });
  const formId = useId();
  const hintId = useId();
  return (
    <>
      {/* React resets a form once its action is done, even one that failed: that would clear the boxes and the link to correct. */}
      <form id={formId} action={action} onReset={(event) => event.preventDefault()} className="space-y-6">
        {state.error && <Notice tone="error">{state.error}</Notice>}
        <wa-input
          suppressHydrationWarning
          label="Calendar link"
          hint="Your link is saved. To replace it, paste a new one from the Connections page in TrainerRoad."
          name="calendarUrl"
          type="url"
          autocomplete="off"
          spellcheck={false}
          placeholder="https://www.trainerroad.com/…"
        ></wa-input>
        <fieldset ref={boxes} aria-describedby={hintId} className="space-y-3">
          <legend className="[font-weight:var(--wa-form-control-label-font-weight)]">Workouts to sync</legend>
          {TRAINERROAD_SPORTS.map((sport) => (
            <wa-checkbox suppressHydrationWarning key={sport} name="sports" value={sport} checked={picked.includes(sport)} className="block">
              {SPORT_LABELS[sport]}
            </wa-checkbox>
          ))}
          <p id={hintId} className="text-sm text-muted">
            Pick at least one. Races always sync.
          </p>
        </fieldset>
      </form>
      <FormButtons formId={formId} label="Save" pending={pending} disabled={picked.length === 0} />
    </>
  );
}

/** Where athletes create a Garmin Connect personal API key. */
const GARMIN_KEY_PAGE = 'https://connect.garmin.com/app/settings/personalApiToken';

/** Save a Garmin personal API key, or replace the saved one. The row's status says whether Garmin accepts it. */
export function GarminForm({ configured }: { configured: boolean }) {
  const [state, action, pending] = useActionState(saveGarminApiKey, INITIAL);
  useDone(state, state.saved, 'API key saved.');
  const formId = useId();
  return (
    <>
      <form id={formId} action={action} className="space-y-4">
        {state.error && <Notice tone="error">{state.error}</Notice>}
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
      <FormButtons formId={formId} label="Save key" pending={pending} />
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
