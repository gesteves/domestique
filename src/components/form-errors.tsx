'use client';

import { useEffect } from 'react';
import { Notice } from './ui.js';

/** What a form's action answers when something has to be fixed. */
export interface FormProblem {
  error: string | null;
  /** The `name` of the field the error is about; left out when it's about the whole form. */
  field?: string;
}

/**
 * Puts a failed save's error where it's fixed. Spread the returned function's
 * result on a field: its hint, or the error in its place, which screen readers
 * read along with the field. The field gets focus; an error about the whole
 * form ({@link FormError}) is scrolled into view, since a long dialog can hide it.
 */
export function useFieldErrors(state: FormProblem, formId: string) {
  useEffect(() => {
    if (!state.error) return;
    const form = document.getElementById(formId);
    const field = state.field ? form?.querySelector<HTMLElement>(`[name="${state.field}"]`) : null;
    if (field) field.focus();
    else form?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' });
  }, [state, formId]);
  return (name: string, hint?: string) =>
    state.error && state.field === name ? { hint: state.error, 'data-invalid': '' } : { hint };
}

/** An error about the whole form, at its top. One about a field shows at the field. */
export function FormError({ state }: { state: FormProblem }) {
  return state.error && !state.field ? <Notice tone="error">{state.error}</Notice> : null;
}
