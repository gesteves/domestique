'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { buttonClass } from './ui.js';

function ConfirmSubmit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={buttonClass('danger')}>
      {pending ? `${label}…` : label}
    </button>
  );
}

/**
 * A destructive action in two steps: the button opens a short question with
 * the consequence, and only its confirm button submits `action`.
 */
export function ConfirmButton({
  action,
  label,
  question,
  detail,
  fields = {},
  variant = 'secondary',
}: {
  action: (form: FormData) => void | Promise<void>;
  /** The action, on both buttons, e.g. "Disconnect". */
  label: string;
  /** e.g. "Disconnect Whoop?" */
  question: string;
  /** What happens, in a sentence. */
  detail?: ReactNode;
  /** Hidden form fields. */
  fields?: Record<string, string>;
  variant?: 'secondary' | 'quiet';
}) {
  const [asking, setAsking] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);

  useEffect(() => {
    if (asking) cancelRef.current?.focus();
    else if (opened.current) openRef.current?.focus();
  }, [asking]);

  if (!asking) {
    return (
      <button
        ref={openRef}
        type="button"
        onClick={() => {
          opened.current = true;
          setAsking(true);
        }}
        className={buttonClass(variant)}
      >
        {label}
      </button>
    );
  }

  return (
    <form
      action={action}
      role="group"
      aria-label={question}
      onKeyDown={(event) => event.key === 'Escape' && setAsking(false)}
      className="basis-full rounded-md border border-stop/30 bg-stop/5 p-4"
    >
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <p className="font-semibold">{question}</p>
      {detail && <p className="mt-1 text-[0.9375rem] leading-relaxed text-muted">{detail}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <ConfirmSubmit label={label} />
        <button ref={cancelRef} type="button" onClick={() => setAsking(false)} className={buttonClass('secondary')}>
          Cancel
        </button>
      </div>
    </form>
  );
}
