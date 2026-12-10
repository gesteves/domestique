'use client';

import { useActionState } from 'react';
import { saveAnalysisRoutine, saveTrainerRoadCalendar, type SettingsFormState } from '../web/settings-actions.js';

const INITIAL: SettingsFormState = { error: null, saved: false };
const INPUT = 'min-w-0 flex-1 rounded-md border border-gray-300 px-3 py-2';
const BUTTON = 'rounded-md bg-red-600 px-4 py-2 font-medium text-white shadow-sm hover:bg-red-700 disabled:opacity-60';

function Status({ state, savedText }: { state: SettingsFormState; savedText: string }) {
  if (state.error) return <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700">{state.error}</p>;
  if (state.saved) return <p className="mb-3 rounded-md bg-green-50 p-3 text-sm text-green-800">{savedText}</p>;
  return null;
}

/** Paste (or replace) the TrainerRoad private calendar feed URL. */
export function TrainerRoadForm({ configured }: { configured: boolean }) {
  const [state, action, pending] = useActionState(saveTrainerRoadCalendar, INITIAL);
  return (
    <form action={action} className="mb-3">
      <Status state={state} savedText="TrainerRoad calendar saved." />
      <div className="flex flex-wrap gap-2">
        <input
          name="calendarUrl"
          type="url"
          required
          autoComplete="off"
          placeholder={configured ? 'Paste a new feed URL to replace it' : 'https://www.trainerroad.com/…'}
          className={INPUT}
        />
        <button type="submit" disabled={pending} className={BUTTON}>
          {pending ? 'Checking…' : 'Save'}
        </button>
      </div>
    </form>
  );
}

/** The Claude Code routine's fire URL and token. */
export function AnalysisRoutineForm({ configured, url }: { configured: boolean; url: string | null }) {
  const [state, action, pending] = useActionState(saveAnalysisRoutine, INITIAL);
  return (
    <form action={action} className="mb-3 space-y-2">
      <Status state={state} savedText="Analysis routine saved." />
      <input
        name="routineUrl"
        type="url"
        required
        autoComplete="off"
        defaultValue={url ?? ''}
        placeholder="https://api.anthropic.com/v1/claude_code/routines/…/fire"
        className={`${INPUT} w-full`}
      />
      <div className="flex flex-wrap gap-2">
        <input
          name="routineToken"
          type="password"
          required={!configured}
          autoComplete="off"
          placeholder={configured ? 'Token saved; paste a new one to replace it' : 'Routine token'}
          className={INPUT}
        />
        <button type="submit" disabled={pending} className={BUTTON}>
          Save
        </button>
      </div>
    </form>
  );
}
