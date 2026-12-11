'use client';

import { useEffect, useState } from 'react';
import { buttonClass } from './ui.js';

/**
 * Copies `value` to the clipboard and says so for two seconds. Where the
 * clipboard isn't available (an insecure origin), it selects the text in
 * `selectId` instead, ready to copy by hand.
 */
export function CopyButton({ value, selectId, label = 'Copy' }: { value: string; selectId?: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'selected'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      const element = selectId ? document.getElementById(selectId) : null;
      if (!element) return;
      window.getSelection()?.selectAllChildren(element);
      setState('selected');
    }
  };

  return (
    <>
      <button type="button" onClick={copy} className={buttonClass('primary')}>
        {state === 'copied' ? 'Copied' : label}
      </button>
      <span aria-live="polite" className="sr-only">
        {state === 'copied' ? 'Copied to the clipboard' : state === 'selected' ? 'Selected. Press Command-C or Control-C to copy.' : ''}
      </span>
    </>
  );
}
