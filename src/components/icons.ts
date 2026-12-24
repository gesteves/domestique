import {
  faBan,
  faCircleCheck,
  faCircleDashed,
  faCircleExclamation,
  faCircleInfo,
  faCirclePause,
  faCirclePlay,
  faCircleXmark,
  faKey,
  faLink,
  faPen,
  faPlay,
  faPlug,
  faPlugCircleXmark,
  faPlus,
  faRotate,
  faSparkles,
  faTrashCan,
  faTriangleExclamation,
  faUserMinus,
  faUserPlus,
  type IconDefinition,
} from '@fortawesome/pro-regular-svg-icons';

/**
 * The Font Awesome Pro icons the pages use, by the name `<wa-icon name>`
 * takes. Add an icon here to use it: named imports keep the bundle to these.
 */
export const ICONS = {
  ban: faBan,
  'circle-check': faCircleCheck,
  'circle-dashed': faCircleDashed,
  'circle-exclamation': faCircleExclamation,
  'circle-info': faCircleInfo,
  'circle-pause': faCirclePause,
  'circle-play': faCirclePlay,
  'circle-xmark': faCircleXmark,
  key: faKey,
  link: faLink,
  pen: faPen,
  play: faPlay,
  plug: faPlug,
  'plug-circle-xmark': faPlugCircleXmark,
  plus: faPlus,
  rotate: faRotate,
  sparkles: faSparkles,
  'trash-can': faTrashCan,
  'triangle-exclamation': faTriangleExclamation,
  'user-minus': faUserMinus,
  'user-plus': faUserPlus,
} satisfies Record<string, IconDefinition>;

export type IconName = keyof typeof ICONS;

/** An icon as a data URI, the way Web Awesome's own system icons are served. */
export function iconDataUri(name: string): string {
  const def = (ICONS as Record<string, IconDefinition>)[name];
  if (!def) return '';
  const [width, height, , , path] = def.icon;
  const d = Array.isArray(path) ? path.join(' ') : path;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><path fill="currentColor" d="${d}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
