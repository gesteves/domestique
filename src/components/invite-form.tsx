'use client';

import { useActionState } from 'react';
import { inviteAthlete, type InviteFormState } from '../web/admin-actions.js';

/** Form to invite an Intervals.icu athlete. */
export function InviteForm() {
  const [state, action, pending] = useActionState<InviteFormState, FormData>(inviteAthlete, { error: null });
  return (
    <form action={action} className="mb-6">
      {state.error && <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700">{state.error}</p>}
      <div className="flex flex-wrap gap-2">
        <input
          name="athleteId"
          required
          placeholder="Athlete ID, e.g. i12345"
          className="min-w-0 flex-1 rounded-md border border-gray-300 px-3 py-2"
        />
        <input name="note" placeholder="Note (optional)" className="min-w-0 flex-1 rounded-md border border-gray-300 px-3 py-2" />
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-red-600 px-4 py-2 font-medium text-white shadow-sm hover:bg-red-700 disabled:opacity-60"
        >
          Invite
        </button>
      </div>
    </form>
  );
}
