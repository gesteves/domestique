'use client';

import { useState, type ReactNode } from 'react';
import { Actions, buttonClass } from './ui.js';

/** A button that opens a panel under a row of actions. */
export interface ActionPanel {
  /** Unique on the page; names the panel for `aria-controls`. */
  id: string;
  label: string;
  content: ReactNode;
}

/**
 * A row of buttons that each open a panel (a form) below the row, one at a
 * time, so the buttons stay together whichever is open. `children` follow
 * the buttons in the row, e.g. a Delete. Closed panels stay mounted, so a
 * half-filled form keeps what was typed.
 */
export function ActionPanels({
  panels,
  defaultOpen = null,
  children,
}: {
  panels: ActionPanel[];
  /** The panel open at first, if any. */
  defaultOpen?: string | null;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState<string | null>(defaultOpen);
  return (
    <div>
      <Actions>
        {panels.map((panel) => (
          <button
            key={panel.id}
            type="button"
            aria-expanded={open === panel.id}
            aria-controls={`${panel.id}-panel`}
            onClick={() => setOpen(open === panel.id ? null : panel.id)}
            className={`${buttonClass('secondary')} aria-expanded:border-ink aria-expanded:bg-ink/5`}
          >
            {panel.label}
          </button>
        ))}
        {children}
      </Actions>
      {panels.map((panel) => (
        <div key={panel.id} id={`${panel.id}-panel`} hidden={open !== panel.id} className="mt-4">
          {panel.content}
        </div>
      ))}
    </div>
  );
}
