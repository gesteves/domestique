'use client';

import { useActionState } from 'react';
import { inviteAthlete, type InviteFormState } from '../web/admin-actions.js';
import { Field, INPUT_CLASS, Notice, buttonClass } from './ui.js';

/** Form to invite an Intervals.icu athlete. */
export function InviteForm() {
  const [state, action, pending] = useActionState<InviteFormState, FormData>(inviteAthlete, { error: null, invited: null });
  return (
    <form action={action} className="space-y-4 rounded-xl border border-line bg-surface p-5 sm:p-6">
      {state.error && <Notice tone="error">{state.error}</Notice>}
      {state.invited && (
        <Notice tone="ok">
          Invited {state.invited.athleteId}. Send them{' '}
          <span className="font-semibold break-all select-all">{state.invited.signInUrl}</span> to sign in.
        </Notice>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Athlete ID" htmlFor="athleteId" hint="In their Intervals.icu settings. It starts with i.">
          <input
            id="athleteId"
            name="athleteId"
            required
            autoComplete="off"
            spellCheck={false}
            aria-describedby="athleteId-hint"
            placeholder="i12345"
            className={INPUT_CLASS}
          />
        </Field>
        <Field label="Note (optional)" htmlFor="note" hint="Only you see it.">
          <input id="note" name="note" autoComplete="off" aria-describedby="note-hint" className={INPUT_CLASS} />
        </Field>
      </div>
      <button type="submit" disabled={pending} className={buttonClass('primary')}>
        {pending ? 'Inviting…' : 'Invite'}
      </button>
    </form>
  );
}
