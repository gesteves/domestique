'use client';

import { useActionState, useId, useState } from 'react';
import { inviteAthlete, type InviteFormState } from '../web/admin-actions.js';
import { FormButtons, keepInput } from './form-buttons.js';
import { FormError, useFieldErrors } from './form-errors.js';
import { Notice } from './ui.js';

/** Form to invite an Intervals.icu athlete. */
export function InviteForm() {
  // Counts the invites sent: each starts an empty form, and a failed one keeps what was typed.
  const [sent, setSent] = useState(0);
  const [state, action, pending] = useActionState<InviteFormState, FormData>(
    async (previous, form) => {
      const next = await inviteAthlete(previous, form);
      if (next.invited) setSent((n) => n + 1);
      return next;
    },
    { error: null, invited: null }
  );
  const formId = useId();
  const field = useFieldErrors(state, formId);
  return (
    <wa-card suppressHydrationWarning className="block">
      <div className="space-y-5">
        {state.invited && (
          // On the page, not in a toast: the link is to copy and send.
          <Notice tone="info">
            Invited {state.invited.athleteId}. Send them this link to sign in:{' '}
            <span className="font-semibold break-all select-all">{state.invited.signInUrl}</span>
          </Notice>
        )}
        <form key={sent} id={formId} action={action} onReset={keepInput} className="grid gap-4 sm:grid-cols-2">
          <wa-input
            suppressHydrationWarning
            label="Athlete ID"
            {...field('athleteId', 'In their Intervals.icu settings. It starts with i.')}
            name="athleteId"
            required
            autocomplete="off"
            spellcheck={false}
            placeholder="i12345"
          ></wa-input>
          <wa-input suppressHydrationWarning label="Note (optional)" hint="Only you see it." name="note" maxlength={200} autocomplete="off"></wa-input>
        </form>
        <FormButtons formId={formId} label="Invite athlete" icon="user-plus" pending={pending} />
      </div>
    </wa-card>
  );
}
