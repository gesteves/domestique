import type { ReactNode } from 'react';
import type { IconName } from './icons.js';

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

export type Status =
  | 'connected'
  | 'off'
  | 'broken'
  | 'attention'
  | 'unchecked'
  | 'unavailable'
  | 'stranded'
  | 'checking'
  | 'active'
  | 'retrying'
  | 'paused'
  | 'owner'
  | 'joined'
  | 'invited'
  | 'no_access';

/**
 * danger: it stopped working until the athlete fixes it; warning: it won't
 * run, or might not be working; success: it works; neutral: nothing to do.
 */
const STATUS: Record<Status, { label: string; variant: 'success' | 'warning' | 'danger' | 'neutral'; icon?: IconName }> = {
  connected: { label: 'Connected', variant: 'success', icon: 'circle-check' },
  off: { label: 'Not connected', variant: 'neutral', icon: 'circle-dashed' },
  // It was set up, and its access, link, key or token doesn't work anymore.
  broken: { label: 'Not working', variant: 'danger', icon: 'circle-exclamation' },
  attention: { label: 'Needs attention', variant: 'warning', icon: 'triangle-exclamation' },
  // Set up, but the service didn't answer, so it might not be working.
  unchecked: { label: "Couldn't check", variant: 'warning', icon: 'circle-info' },
  unavailable: { label: 'Not available', variant: 'neutral', icon: 'ban' },
  // A task that was set up, but whose trigger this server no longer has.
  stranded: { label: 'Not available', variant: 'warning', icon: 'ban' },
  checking: { label: 'Checking…', variant: 'neutral' },
  active: { label: 'Active', variant: 'success', icon: 'circle-check' },
  // Its last run failed, and Domestique is still trying: nothing to fix yet.
  retrying: { label: 'Retrying', variant: 'neutral', icon: 'rotate' },
  paused: { label: 'Paused', variant: 'warning', icon: 'circle-pause' },
  owner: { label: 'Owner', variant: 'neutral', icon: 'key' },
  joined: { label: 'Joined', variant: 'success', icon: 'circle-check' },
  invited: { label: 'Invited', variant: 'neutral', icon: 'circle-dashed' },
  no_access: { label: 'No access', variant: 'neutral', icon: 'ban' },
};

/**
 * A row's status, as an icon and a word (never color alone). Problems are
 * solid and the rest are pale: the pale fills are too alike to tell apart.
 */
export function StatusBadge({ status }: { status: Status }) {
  const { label, variant, icon } = STATUS[status];
  const appearance = variant === 'danger' || variant === 'warning' ? 'accent' : 'filled-outlined';
  return (
    <wa-badge suppressHydrationWarning variant={variant} appearance={appearance} pill className="text-sm">
      {icon ? <Icon name={icon} slot="start" /> : <wa-spinner suppressHydrationWarning slot="start"></wa-spinner>}
      {label}
    </wa-badge>
  );
}

/** Rows in one card, divided by rules: apps, services, tasks, athletes. */
export function RowList({ children }: { children: ReactNode }) {
  return (
    <wa-card suppressHydrationWarning className="block [--spacing:0]">
      <div className="divide-y divide-line">{children}</div>
    </wa-card>
  );
}

/** One app, service, task or athlete: its name and status, what's set up, and what can be done. */
export function Row({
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
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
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
