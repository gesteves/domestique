'use client';

import { Icon } from './ui.js';
import { toast, useWaEvents } from './wa.js';

/**
 * A read-only field with a copy button at its end. Where the clipboard isn't
 * available (an insecure origin), it selects the text instead, ready to copy
 * by hand.
 */
export function CopyField({ value, label, copyLabel = 'Copy' }: { value: string; label: string; copyLabel?: string }) {
  const ref = useWaEvents<HTMLElement>({
    'wa-copy': () => toast('Copied.'),
    'wa-error': (event) => {
      // The button's own icons send this event too, when they can't load.
      if (event.composedPath()[0] !== event.currentTarget) return;
      const input = (event.currentTarget as HTMLElement).closest('wa-input') as (HTMLElement & { select(): void }) | null;
      input?.select();
      toast('Selected. Press Command-C or Control-C to copy.', 'neutral');
    },
  });
  return (
    <wa-input suppressHydrationWarning label={label} value={value} readonly size="l" className="font-semibold">
      <Icon name="link" slot="start" />
      <wa-copy-button suppressHydrationWarning ref={ref} slot="end" value={value} copy-label={copyLabel} tooltip="none"></wa-copy-button>
    </wa-input>
  );
}
