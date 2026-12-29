import { z } from 'zod';

// Schema for date parameter that accepts both ISO dates and natural language
export const DateParamSchema = z.string().describe(
  'Date in ISO format (YYYY-MM-DD) or natural language (e.g., "today", "yesterday", "3 days ago")'
);

// Schema for sport filter
export const SportFilterSchema = z
  .enum(['cycling', 'running', 'swimming', 'skiing', 'hiking', 'rowing', 'strength'])
  .optional()
  .describe('Filter by sport type');

// Tool parameter schemas
export const GetStrainHistoryParams = z.object({
  oldest: DateParamSchema.describe('Start date for the query'),
  newest: DateParamSchema.optional().describe('End date (defaults to today)'),
});

// Filter for activity event types. Single value; omit to return all event types.
export const ActivityTypeFilterSchema = z
  .enum(['workouts', 'races'])
  .optional()
  .describe('Filter to a single event type. Omit to return all event types.');

export const GetActivityHistoryParams = z.object({
  oldest: DateParamSchema.describe('Start date for the query'),
  newest: DateParamSchema.optional().describe('End date (defaults to yesterday). Cannot be today.'),
  sport: SportFilterSchema,
  include_comments: z.boolean().optional().describe("Also return each activity's comments"),
  include_details: z.boolean().optional().describe('Also return zone times, links and the less common metrics'),
});

export const GetRecoveryTrendsParams = z.object({
  oldest: DateParamSchema.describe('Start date for the query'),
  newest: DateParamSchema.optional().describe('End date (defaults to today)'),
  granularity: z.enum(['day', 'week']).optional().describe('Daily rows (default) or weekly averages'),
});

export const GetUpcomingActivitiesParams = z.object({
  oldest: DateParamSchema.optional().describe('Start date - defaults to today. ISO format (YYYY-MM-DD) or natural language (e.g., "today", "tomorrow")'),
  newest: DateParamSchema.optional().describe('End date - defaults to 7 days from oldest'),
  sport: SportFilterSchema,
  type: ActivityTypeFilterSchema,
});

export const GetTodaysActivitiesParams = z.object({
  type: ActivityTypeFilterSchema,
});

export const GetActivityTotalsParams = z.object({
  oldest: DateParamSchema.describe('Start date for the query (e.g., "365 days ago", "2024-01-01")'),
  newest: DateParamSchema.optional().describe('End date (defaults to today)'),
  sports: z
    .array(z.enum(['cycling', 'running', 'swimming', 'skiing', 'hiking', 'rowing', 'strength']))
    .optional()
    .describe('Filter to specific sports. If blank, returns all sports.'),
  group_by: z
    .enum(['week', 'month', 'year'])
    .optional()
    .describe('Also return one row per week (starting Monday), month or year'),
});

// Type exports
export type GetStrainHistoryInput = z.infer<typeof GetStrainHistoryParams>;
export type GetActivityHistoryInput = z.infer<typeof GetActivityHistoryParams>;
export type GetRecoveryTrendsInput = z.infer<typeof GetRecoveryTrendsParams>;
export type GetUpcomingActivitiesInput = z.infer<typeof GetUpcomingActivitiesParams>;
export type GetTodaysActivitiesInput = z.infer<typeof GetTodaysActivitiesParams>;
export type GetActivityTotalsInput = z.infer<typeof GetActivityTotalsParams>;
export type ActivityTypeFilter = 'workouts' | 'races';

export interface UpdateSportsSettingsInput {
  sport: 'cycling' | 'running' | 'swimming';
  ftp?: number;
  indoor_ftp?: number;
  lthr?: number;
  max_hr?: number;
  threshold_pace?: string;
}

/** Results search_activities returns when the call doesn't say. */
export const DEFAULT_SEARCH_RESULTS = 10;

/** Exactly one of `query` and `intervals`. */
export interface SearchActivitiesInput {
  query?: string;
  intervals?: {
    min_seconds: number;
    max_seconds: number;
    min_intensity: number;
    max_intensity: number;
    min_reps?: number;
    max_reps?: number;
  };
  sport?: 'cycling' | 'running' | 'swimming' | 'skiing' | 'hiking' | 'rowing' | 'strength';
  oldest?: string;
  newest?: string;
  races_only?: boolean;
  limit?: number;
  include_details?: boolean;
}

/** A window of a recorded activity, in minutes from its start. */
export interface ActivityWindowInput {
  from_minute?: number;
  to_minute?: number;
  last_minutes?: number;
}

export interface GetWorkoutDetailsInput extends ActivityWindowInput {
  activity_id: string;
  include_power_hr?: boolean;
}

export interface GetActivityStreamsInput extends ActivityWindowInput {
  activity_id: string;
  channels?: Array<import('../utils/streams.js').StreamChannel>;
  points?: number;
  every_second?: boolean;
}
