'use client';

import { useActionState, type SyntheticEvent } from 'react';
import type { IconName } from './icons.js';
import { Button } from './ui.js';
import { toast, useCloseDialog } from './wa.js';

/**
 * A form's submit button, outside the `<form>` and tied to it by `formId`:
 * in a dialog (FormDialog), it goes in the footer with Cancel; anywhere else,
 * it sits under the form.
 */
export function FormButtons({
  formId,
  label,
  icon,
  pending,
  disabled,
  variant = 'brand',
}: {
  formId: string;
  label: string;
  icon?: IconName;
  pending: boolean;
  /** While the form can't be saved as it is. */
  disabled?: boolean;
  variant?: 'brand' | 'neutral';
}) {
  const close = useCloseDialog();
  const submit = (
    <Button slot={close ? 'footer' : undefined} variant={variant} type="submit" form={formId} icon={icon} loading={pending} disabled={disabled}>
      {label}
    </Button>
  );
  if (!close) return <div className="pt-1">{submit}</div>;
  return (
    <>
      <Button slot="footer" appearance="plain" onClick={close}>
        Cancel
      </Button>
      {submit}
    </>
  );
}

/**
 * A form's `onReset`: keeps what's in it. React resets a form once its action
 * is done, even one that failed, which would clear the fields to correct.
 */
export function keepInput(event: SyntheticEvent): void {
  event.preventDefault();
}

/**
 * `useActionState` for a form that says it worked in a toast and closes the
 * dialog it's in. `done` gives the message for a state that worked, or null.
 * It runs as soon as the action answers, not in an effect: the refreshed page
 * can replace the form (Connect becomes a connected row) before one would run.
 */
export function useFormAction<State>(action: (state: Awaited<State>, form: FormData) => Promise<State>, initial: Awaited<State>, done: (state: State) => string | null) {
  const close = useCloseDialog();
  return useActionState<State, FormData>(async (previous, form) => {
    const next = await action(previous, form);
    const message = done(next);
    if (message !== null) {
      toast(message);
      close?.();
    }
    return next;
  }, initial);
}
