import type { ReactNode } from 'react';
import { SignOutButton } from './sign-out-button.js';

type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';

const BUTTON_BASE =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 py-2 text-[0.9375rem] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-10';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-ink text-white hover:bg-ink-soft',
  secondary: 'border border-ink/25 bg-surface text-ink hover:border-ink',
  quiet: 'px-2 text-muted underline decoration-ink/25 hover:text-ink hover:decoration-ink',
  danger: 'bg-stop text-white hover:bg-stop/90',
};

/** Classes for a button, or a link styled as one. */
export function buttonClass(variant: ButtonVariant = 'primary'): string {
  return `${BUTTON_BASE} ${BUTTON_VARIANTS[variant]}`;
}

/** Classes for a text input. */
export const INPUT_CLASS =
  'block w-full min-w-0 rounded-md border border-ink/25 bg-surface px-3 py-2 text-ink placeholder:text-muted/70 hover:border-ink/50 focus-visible:border-ink';

/** The site header: the wordmark, and for a signed-in athlete, their pages and sign-out. */
export function Nav({ current, signedIn, isOwner }: { current?: 'settings' | 'admin'; signedIn?: boolean; isOwner?: boolean }) {
  const link = (href: string, label: string, page: 'settings' | 'admin') => (
    <a
      href={href}
      aria-current={current === page ? 'page' : undefined}
      className="rounded-sm py-2 text-muted hover:text-ink aria-[current=page]:font-semibold aria-[current=page]:text-ink"
    >
      {label}
    </a>
  );
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-6">
      <a href="/" className="text-xl font-black tracking-tight font-stretch-expanded">
        Domestique
      </a>
      {signedIn && (
        <nav aria-label="Account" className="flex items-center gap-5 text-[0.9375rem]">
          {link('/settings', 'Settings', 'settings')}
          {isOwner && link('/admin', 'Athletes', 'admin')}
          <SignOutButton />
        </nav>
      )}
    </header>
  );
}

/** A page's title and an optional line about it. */
export function PageHeading({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mt-6 mb-10 sm:mt-10">
      <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-balance font-stretch-semi-expanded sm:text-4xl">
        {title}
      </h1>
      {children && <div className="mt-3 max-w-prose text-lg leading-relaxed text-muted">{children}</div>}
    </div>
  );
}

/** A titled part of a page. */
export function Section({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-12 first:mt-0">
      <h2 id={id} className="text-xl font-bold tracking-tight font-stretch-semi-expanded">
        {title}
      </h2>
      {description && <div className="mt-1 max-w-prose leading-relaxed text-muted">{description}</div>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export type Status = 'connected' | 'off' | 'attention' | 'unavailable' | 'checking';

const STATUS: Record<Status, { label: string; className: string }> = {
  connected: { label: 'Connected', className: 'text-go' },
  off: { label: 'Not connected', className: 'text-muted' },
  attention: { label: 'Needs attention', className: 'text-warn' },
  unavailable: { label: 'Not available', className: 'text-muted' },
  checking: { label: 'Checking…', className: 'text-muted' },
};

/** A service's status, as a dot and a word (never color alone). */
export function StatusBadge({ status }: { status: Status }) {
  const { label, className } = STATUS[status];
  return (
    <span className={`inline-flex items-center gap-2 text-sm font-semibold ${className}`}>
      <span
        aria-hidden
        className={`size-2.5 rounded-full ${status === 'off' || status === 'unavailable' || status === 'checking' ? 'border-2 border-current' : 'bg-current'}`}
      />
      {label}
    </span>
  );
}

/** The services on the settings page sit in one panel, a row each. */
export function ServiceList({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-line rounded-xl border border-line bg-surface">{children}</div>;
}

/** One service: its name and status, what's set up, and what can be done. */
export function ServiceRow({
  id,
  name,
  status,
  children,
}: {
  id: string;
  name: string;
  status: Status;
  children?: ReactNode;
}) {
  return (
    <div role="group" aria-labelledby={id} className="px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id={id} className="text-lg font-bold">
          {name}
        </h3>
        <StatusBadge status={status} />
      </div>
      {children && <div className="mt-2 space-y-3 leading-relaxed">{children}</div>}
    </div>
  );
}

/** A row of buttons. */
export function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 pt-1">{children}</div>;
}

type Tone = 'ok' | 'warn' | 'error';

const TONES: Record<Tone, string> = {
  ok: 'border-go/30 bg-go/5 text-go',
  warn: 'border-warn/30 bg-warn/5 text-warn',
  error: 'border-stop/30 bg-stop/5 text-stop',
};

/** A short message: confirmation, warning or error. Errors are announced at once. */
export function Notice({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-md border px-4 py-3 text-[0.9375rem] leading-relaxed ${TONES[tone]}`}>
      {children}
    </div>
  );
}

/** A labelled input with an optional hint. */
export function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: ReactNode; children: ReactNode }) {
  const hintId = hint ? `${htmlFor}-hint` : undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-[0.9375rem] font-semibold">
        {label}
      </label>
      {children}
      {hint && (
        <p id={hintId} className="text-sm text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

/** A disclosure styled as a secondary button, for forms that only some people need. */
export function Reveal({ label, open, children }: { label: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group open:basis-full">
      <summary className={`${buttonClass('secondary')} cursor-pointer list-none group-open:mb-4 [&::-webkit-details-marker]:hidden`}>
        {label}
      </summary>
      {children}
    </details>
  );
}
