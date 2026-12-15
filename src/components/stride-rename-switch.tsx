'use client';

import { unstable_rethrow } from 'next/navigation.js';
import { useState, useTransition } from 'react';
import { setStrideRenameSessions } from '../web/settings-actions.js';
import { toast, useWaEvents } from './wa.js';

/**
 * Turns renaming of planned Stride sessions on or off as soon as it's
 * flipped; a switch, since there's nothing to submit.
 */
export function StrideRenameSwitch({ on }: { on: boolean }) {
  const [checked, setChecked] = useState(on);
  const [pending, startTransition] = useTransition();
  const ref = useWaEvents<HTMLElement & { checked: boolean }>({
    change: (event) => {
      const next = (event.target as HTMLElement & { checked: boolean }).checked;
      setChecked(next);
      startTransition(async () => {
        try {
          await setStrideRenameSessions(next);
        } catch (error) {
          unstable_rethrow(error);
          setChecked(!next);
          toast("Couldn't change that. Try again, or reload the page.", 'danger');
          return;
        }
        toast(next ? 'Renaming your planned sessions.' : 'Stopped renaming planned sessions.');
      });
    },
  });
  return (
    <wa-switch
      suppressHydrationWarning
      ref={ref}
      checked={checked}
      disabled={pending}
      hint="Gives Stride's planned sessions short, consistent names, which your devices show too. A name you change yourself stays."
    >
      Rename planned sessions
    </wa-switch>
  );
}
