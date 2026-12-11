// Web Awesome setup. It must run before the first component loads, so
// web-awesome.tsx imports it first.
import { registerIconLibrary, setDefaultIconFamily } from '@web.awesome.me/webawesome-pro/dist/components/icon/library.js';
import { iconDataUri } from './icons.js';

// One Font Awesome style everywhere, the components' own icons included.
setDefaultIconFamily('classic', 'regular');

// Icons come from the Font Awesome Pro package (icons.ts), bundled, not
// fetched from a kit or a CDN.
registerIconLibrary('default', { resolver: (name) => iconDataUri(name) });
