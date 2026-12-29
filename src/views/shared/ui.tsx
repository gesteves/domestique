import { Fragment, type KeyboardEvent, type ReactNode } from 'react';
import type { McpUiDisplayMode } from '@modelcontextprotocol/ext-apps';
import { durationParts } from './format.js';
import type { ViewState } from './use-view.js';

/** The view's root: safe-area padding, and a container for container queries. */
export function ViewRoot({ mode, children, busy }: { mode: McpUiDisplayMode; children: ReactNode; busy?: boolean }) {
  return (
    <main className="view" data-mode={mode} aria-busy={busy || undefined}>
      {children}
    </main>
  );
}

/** The title, with when it is above it and what or where it is below. */
export function Header({ when, title, subtitle, aside }: { when?: ReactNode; title: ReactNode; subtitle?: ReactNode; aside?: ReactNode }) {
  return (
    <header className="header">
      <div>
        {when && <p className="dateline">{when}</p>}
        <h1 className="title">{title}</h1>
        {subtitle && <p className="subtitle">{subtitle}</p>}
      </div>
      {aside}
    </header>
  );
}

export interface ReadoutItem {
  label: ReactNode;
  value: ReactNode;
  unit?: string;
  note?: ReactNode;
}

/** A row of readouts: at most five inline, per Claude's guidelines. */
export function Readouts({ items }: { items: ReadoutItem[] }) {
  return (
    <dl className="readouts" data-few={items.length <= 3 || undefined}>
      {items.map((item, i) => (
        <div className="readout" key={i}>
          <dd>
            {item.value}
            {item.unit && <small>{item.unit}</small>}
          </dd>
          <dt>
            {item.label}
            {item.note && <span className="note">{item.note}</span>}
          </dt>
        </div>
      ))}
    </dl>
  );
}

/** A length of time as a readout's value, its units small like any other's. */
export function Span({ seconds }: { seconds: number }) {
  return durationParts(seconds).map(([n, unit], i) => (
    <Fragment key={unit}>
      {i > 0 && ' '}
      {n}
      <small>{unit}</small>
    </Fragment>
  ));
}

export interface LegendItem {
  label: string;
  /** The line's color. None for a comparison, which is always neutral and dashed. */
  color?: string;
  dashed?: boolean;
  /** The unit, or what the line is. */
  note?: ReactNode;
}

/** What a chart draws, above it: each line's swatch, name and unit. Every chart has one. */
export function Legend({ items, hidden }: { items: LegendItem[]; hidden?: boolean }) {
  return (
    <div className="legend" aria-hidden={hidden || undefined}>
      {items.map((item) => (
        <span key={item.label}>
          <i className={item.dashed ? 'swatch dashed' : 'swatch'} style={item.dashed ? undefined : { color: item.color }} aria-hidden="true" />
          <strong>{item.label}</strong>
          {item.note && <span>{item.note}</span>}
        </span>
      ))}
    </div>
  );
}

/** The heading of a list beside or below the charts, with how many there are or what they are. */
export function ListHeading({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <h2 className="list-heading">
      {children}
      {note != null && <span>{note}</span>}
    </h2>
  );
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  /** A shorter label for narrow views, e.g. "3 mo" for "3 months". */
  short?: string;
}

/** A row of choices already on screen: a radio group, never a menu. */
export function Segmented<T extends string>({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: Choice<T>[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  // Focus goes along with the choice, as in any radio group.
  const move = (event: KeyboardEvent<HTMLButtonElement>, from: number, delta: number) => {
    event.preventDefault();
    const next = (from + delta + choices.length) % choices.length;
    onChange(choices[next].value);
    (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {choices.map((choice, index) => {
        const checked = choice.value === value;
        return (
          <button
            key={choice.value}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={choice.short ? choice.label : undefined}
            tabIndex={checked || (value == null && choice === choices[0]) ? 0 : -1}
            onClick={() => onChange(choice.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') move(e, index, 1);
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') move(e, index, -1);
            }}
          >
            {choice.short ? (
              <>
                <span className="long">{choice.label}</span>
                <span className="short" aria-hidden="true">
                  {choice.short}
                </span>
              </>
            ) : (
              choice.label
            )}
          </button>
        );
      })}
    </div>
  );
}

export function Button({ children, onClick, icon, label }: { children: ReactNode; onClick: () => void; icon?: IconName; label?: string }) {
  return (
    <button type="button" className="button" onClick={onClick} aria-label={label}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

export function Skeleton({ height, width = '100%' }: { height: number; width?: number | string }) {
  return <div className="skeleton" style={{ height, width }} aria-hidden="true" />;
}

/** The shape every view takes while it loads: title, readouts, then its main part. */
export function Loading({ mode, height = 190 }: { mode: McpUiDisplayMode; height?: number }) {
  return (
    <ViewRoot mode={mode} busy>
      <Skeleton height={20} width={200} />
      <Skeleton height={44} />
      <Skeleton height={height} />
    </ViewRoot>
  );
}

/** Something to look out for: what it is, its details, and any longer text a tap away. */
export function Callout({ tone = 'caution', title, children, more }: { tone?: 'caution' | 'critical'; title: string; children?: ReactNode; more?: string }) {
  const heading = (
    <>
      <Status tone={tone}>{title}</Status>
      {children && <span className="callout-detail">{children}</span>}
    </>
  );
  if (!more) return <div className="callout">{heading}</div>;
  return (
    <details className="callout">
      <summary>{heading}</summary>
      <p>{more}</p>
    </details>
  );
}

/** A failure: what happened, and a way to try again. */
export function Notice({ children, onRetry, tone = 'info' }: { children: ReactNode; onRetry?: () => void; tone?: 'info' | 'error' }) {
  return (
    <div className="notice" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
      <span>{children}</span>
      {onRetry && (
        <Button onClick={onRetry} icon="retry">
          Try again
        </Button>
      )}
    </div>
  );
}

export type Tone = 'good' | 'caution' | 'critical' | 'neutral';

/** A status word: always an icon and a word, never color alone. */
export function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  const icon: Record<Tone, IconName> = { good: 'check', caution: 'alert', critical: 'alert', neutral: 'dot' };
  return (
    <span className="status" data-tone={tone}>
      <Icon name={icon[tone]} />
      {children}
    </span>
  );
}

export type IconName = 'expand' | 'collapse' | 'external' | 'retry' | 'check' | 'alert' | 'dot' | 'message' | 'table' | 'chart' | 'copy';

/** Outlined, single-color icons, drawn on a 16px grid. */
export function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, ReactNode> = {
    expand: <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />,
    collapse: <path d="M13.5 6.5h-4v-4M9.5 6.5l4.5-4.5M2.5 9.5h4v4M6.5 9.5 2 14" />,
    external: <path d="M12.5 9v3.5a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1H7M10 2.5h3.5V6M13.5 2.5 7.5 8.5" />,
    retry: <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" />,
    check: <path d="M3 8.5 6.5 12 13 4.5" />,
    alert: <path d="M8 2.5 14 13H2L8 2.5ZM8 6.5v3M8 11.25v.25" />,
    dot: <circle cx="8" cy="8" r="2.5" />,
    message: <path d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5V3.5Z" />,
    table: <path d="M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M6.5 3.5v9" />,
    copy: <path d="M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3" />,
    chart: <path d="M2.5 13.5h11M3.5 11l3-4 2.5 2.5 4-5.5" />,
  };
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

/**
 * A view's buttons, always in one row and one order: Expand, the view's own,
 * then the link out. Renders nothing when there are none.
 */
export function Actions({
  view,
  expand = true,
  link,
  children,
}: {
  view: Pick<ViewState<unknown, unknown>, 'app' | 'canFullscreen' | 'displayMode' | 'toggleFullscreen'>;
  /** False when fullscreen has nothing more to show. */
  expand?: boolean;
  link?: { site: string; url: string };
  children?: ReactNode;
}) {
  const toggle = view.canFullscreen && expand;
  if (!toggle && !link && !children) return null;
  const fullscreen = view.displayMode === 'fullscreen';
  return (
    <div className="actions">
      {toggle && (
        <Button onClick={view.toggleFullscreen} icon={fullscreen ? 'collapse' : 'expand'}>
          {fullscreen ? 'Collapse' : 'Expand'}
        </Button>
      )}
      {children}
      {link && (
        <Button icon="external" onClick={() => void view.app?.openLink({ url: link.url })}>
          Open in {link.site}
        </Button>
      )}
    </div>
  );
}
