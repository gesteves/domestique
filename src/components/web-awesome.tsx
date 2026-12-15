'use client';

// Registers the Web Awesome components the pages use. The layout renders
// <WebAwesome /> first in <body>; the imports are static, so tags that stream
// in later (Suspense) upgrade too. Add a component here when a page starts
// using its tag, and to src/types/web-awesome.d.ts.
import './web-awesome-setup.js';
import '@web.awesome.me/webawesome-pro/dist/components/badge/badge.js';
import '@web.awesome.me/webawesome-pro/dist/components/button/button.js';
import '@web.awesome.me/webawesome-pro/dist/components/callout/callout.js';
import '@web.awesome.me/webawesome-pro/dist/components/card/card.js';
import '@web.awesome.me/webawesome-pro/dist/components/checkbox/checkbox.js';
import '@web.awesome.me/webawesome-pro/dist/components/combobox/combobox.js';
import '@web.awesome.me/webawesome-pro/dist/components/copy-button/copy-button.js';
import '@web.awesome.me/webawesome-pro/dist/components/details/details.js';
import '@web.awesome.me/webawesome-pro/dist/components/dialog/dialog.js';
import '@web.awesome.me/webawesome-pro/dist/components/divider/divider.js';
import '@web.awesome.me/webawesome-pro/dist/components/icon/icon.js';
import '@web.awesome.me/webawesome-pro/dist/components/input/input.js';
import '@web.awesome.me/webawesome-pro/dist/components/option/option.js';
import '@web.awesome.me/webawesome-pro/dist/components/radio/radio.js';
import '@web.awesome.me/webawesome-pro/dist/components/radio-group/radio-group.js';
import '@web.awesome.me/webawesome-pro/dist/components/spinner/spinner.js';
import '@web.awesome.me/webawesome-pro/dist/components/switch/switch.js';
import '@web.awesome.me/webawesome-pro/dist/components/time-input/time-input.js';
import '@web.awesome.me/webawesome-pro/dist/components/toast/toast.js';

export function WebAwesome() {
  return null;
}
