import type { CustomField } from './whoop-fields.js';

/** Code of the Intervals.icu activity field that names where an activity took place. */
export const LOCATION_FIELD_CODE = 'Location';

/**
 * The field Domestique saves an activity's place in (`activity-location.ts`),
 * so it's looked up once. `/settings` creates it for athletes without one.
 */
export const LOCATION_FIELDS: readonly CustomField[] = [
  {
    kind: 'activity',
    code: LOCATION_FIELD_CODE,
    holds: 'Where the activity started',
    name: 'Location',
    description: 'Where the activity took place. Filled in by Domestique for new activities with GPS.',
    content: {
      code: LOCATION_FIELD_CODE,
      name: 'Location',
      type: 'text',
      example: 'Boise, Idaho',
      inline: true,
      text_align: 'center',
      text_wrap: 'no',
      color: '#333333',
    },
  },
];
