// JSX types for the <wa-*> tags. Event props have their exact names (e.g.
// "onwa-hide"), but attach wa-* listeners with useWaEvents (components/wa.tsx):
// React hydration doesn't attach them on server-rendered tags.
import type { CustomElements } from '@web.awesome.me/webawesome-pro/dist/custom-elements-jsx.d.ts';

// Each <wa-*> tag carries suppressHydrationWarning (tests/web/wa-tags.test.ts):
// the element sets its own attributes when it upgrades, before React
// hydrates it. Web Awesome's types don't have the prop, so each tag used is
// listed here. Add a new tag here too.
type Hydrated<K extends keyof CustomElements> = CustomElements[K] & {
  suppressHydrationWarning?: boolean;
};

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'wa-badge': Hydrated<'wa-badge'>;
      'wa-button': Hydrated<'wa-button'>;
      'wa-callout': Hydrated<'wa-callout'>;
      'wa-card': Hydrated<'wa-card'>;
      'wa-checkbox': Hydrated<'wa-checkbox'>;
      'wa-combobox': Hydrated<'wa-combobox'>;
      'wa-copy-button': Hydrated<'wa-copy-button'>;
      'wa-details': Hydrated<'wa-details'>;
      'wa-dialog': Hydrated<'wa-dialog'>;
      'wa-divider': Hydrated<'wa-divider'>;
      'wa-icon': Hydrated<'wa-icon'>;
      'wa-input': Hydrated<'wa-input'>;
      'wa-option': Hydrated<'wa-option'>;
      'wa-radio': Hydrated<'wa-radio'>;
      'wa-radio-group': Hydrated<'wa-radio-group'>;
      'wa-spinner': Hydrated<'wa-spinner'>;
      'wa-switch': Hydrated<'wa-switch'>;
      'wa-time-input': Hydrated<'wa-time-input'>;
      'wa-toast': Hydrated<'wa-toast'>;
    }
  }
}
