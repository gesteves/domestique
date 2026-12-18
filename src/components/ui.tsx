import type { ReactNode } from 'react';
import type { IconName } from './icons.js';
import { SignOutButton } from './sign-out-button.js';

/** A Font Awesome icon (components/icons.ts). Decorative unless it has a `label`. */
export function Icon({ name, label, slot, className }: { name: IconName; label?: string; slot?: string; className?: string }) {
  return <wa-icon suppressHydrationWarning name={name} label={label} slot={slot} className={className}></wa-icon>;
}

export type ButtonVariant = 'brand' | 'neutral' | 'danger';

export interface ButtonProps {
  children: ReactNode;
  /** brand: the main action of a form or row; neutral: the others; danger: deletes. */
  variant?: ButtonVariant;
  appearance?: 'accent' | 'filled' | 'outlined' | 'filled-outlined' | 'plain';
  size?: 's' | 'm' | 'l';
  icon?: IconName;
  /** A link styled as a button. */
  href?: string;
  /** Defaults to "button", as Web Awesome does; set "submit" for a form's button. */
  type?: 'button' | 'submit';
  /** The id of the form it submits, when it's outside of it (a dialog's footer). */
  form?: string;
  loading?: boolean;
  disabled?: boolean;
  slot?: string;
  onClick?: () => void;
  className?: string;
}

/** A Web Awesome button, with an optional Font Awesome icon before the label. */
export function Button({
  children,
  variant = 'neutral',
  appearance,
  size,
  icon,
  href,
  type = 'button',
  form,
  loading,
  disabled,
  slot,
  onClick,
  className,
}: ButtonProps) {
  return (
    <wa-button
      suppressHydrationWarning
      variant={variant}
      appearance={appearance ?? (variant === 'neutral' ? 'outlined' : 'accent')}
      size={size}
      href={href}
      type={href ? undefined : type}
      // The element's `form` setter takes a form's id; its type only has the getter's.
      form={form as unknown as HTMLFormElement | undefined}
      loading={loading}
      disabled={disabled}
      slot={slot}
      onClick={onClick}
      className={className}
    >
      {icon && <Icon name={icon} slot="start" />}
      {children}
    </wa-button>
  );
}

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

export type Status = 'connected' | 'active' | 'paused' | 'off' | 'attention' | 'unverified' | 'invalid' | 'unavailable' | 'checking';

const STATUS: Record<Status, { label: string; variant: 'success' | 'warning' | 'danger' | 'neutral'; icon?: IconName }> = {
  connected: { label: 'Connected', variant: 'success', icon: 'circle-check' },
  active: { label: 'Active', variant: 'success', icon: 'circle-check' },
  paused: { label: 'Paused', variant: 'neutral', icon: 'circle-pause' },
  off: { label: 'Not connected', variant: 'neutral', icon: 'circle-dashed' },
  attention: { label: 'Needs attention', variant: 'warning', icon: 'triangle-exclamation' },
  unverified: { label: 'Unverified', variant: 'warning', icon: 'triangle-exclamation' },
  invalid: { label: 'Invalid', variant: 'danger', icon: 'circle-xmark' },
  unavailable: { label: 'Not available', variant: 'neutral', icon: 'ban' },
  checking: { label: 'Checking…', variant: 'neutral' },
};

/** A service's or task's status, as an icon and a word (never color alone). */
export function StatusBadge({ status }: { status: Status }) {
  const { label, variant, icon } = STATUS[status];
  return (
    <wa-badge suppressHydrationWarning variant={variant} appearance="filled-outlined" pill className="text-sm">
      {icon ? <Icon name={icon} slot="start" /> : <wa-spinner suppressHydrationWarning slot="start"></wa-spinner>}
      {label}
    </wa-badge>
  );
}

/** Rows in one card, divided by rules: services, tasks, connected apps. */
export function ServiceList({ children }: { children: ReactNode }) {
  return (
    <wa-card suppressHydrationWarning className="block [--spacing:0]">
      <div className="divide-y divide-line">{children}</div>
    </wa-card>
  );
}

/**
 * One service or task: its name and status, what's set up, and what can be
 * done. With `href`, the name links to its own page.
 */
export function ServiceRow({
  id,
  name,
  status,
  href,
  children,
}: {
  id: string;
  name: string;
  status: Status;
  href?: string;
  children?: ReactNode;
}) {
  return (
    <div role="group" aria-labelledby={id} className="px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 id={id} className="text-lg font-bold">
          {href ? (
            <a href={href} className="hover:underline">
              {name}
            </a>
          ) : (
            name
          )}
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

type Tone = 'warn' | 'error' | 'info';

const TONES: Record<Tone, { variant: 'warning' | 'danger' | 'neutral'; icon: IconName }> = {
  warn: { variant: 'warning', icon: 'triangle-exclamation' },
  error: { variant: 'danger', icon: 'circle-exclamation' },
  info: { variant: 'neutral', icon: 'circle-info' },
};

/**
 * A message that stays until it's dealt with: an error (announced at once),
 * a warning, or a note. Say that something worked with a toast instead.
 */
export function Notice({ tone, children }: { tone: Tone; children: ReactNode }) {
  const { variant, icon } = TONES[tone];
  return (
    <wa-callout suppressHydrationWarning variant={variant} size="s" role={tone === 'error' ? 'alert' : 'status'}>
      <Icon name={icon} slot="icon" />
      {children}
    </wa-callout>
  );
}

/** What goes where a list would be when it's empty: what it is, and how to start. */
export function EmptyState({ icon, children, action }: { icon?: IconName; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-[var(--wa-panel-border-radius)] border border-dashed border-[var(--wa-color-neutral-border-normal)] px-5 py-4 leading-relaxed text-muted sm:flex-row sm:items-center sm:justify-between">
      <p className="flex gap-3">
        {icon && <Icon name={icon} className="mt-1 shrink-0 text-lg" />}
        <span>{children}</span>
      </p>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
