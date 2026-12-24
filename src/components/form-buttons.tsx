'use client';

import { useEffect, useRef, type SyntheticEvent } from 'react';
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
 * Once a form's action has worked (`done` turns true for a new state), says
 * so in a toast and closes the dialog it's in.
 */
export function useDone(state: object, done: boolean, message: string | (() => string)) {
  const close = useCloseDialog();
  const seen = useRef(state);
  useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (!done) return;
    toast(typeof message === 'function' ? message() : message);
    close?.();
  }, [state, done, message, close]);
}
