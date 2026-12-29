import { z } from 'zod';
import type { McpServer, ToolAnnotations } from '@modelcontextprotocol/server';
import {
  IntervalsClient,
  WhoopClient,
  TrainerRoadClient,
  GarminClient,
  GoogleWeatherClient,
  GoogleAirQualityClient,
  GooglePollenClient,
  GoogleElevationClient,
  GoogleGeocodingClient,
  GoogleTimezoneClient,
} from '../clients/index.js';
import { CurrentTools } from './current.js';
import { COACH_NOTE_TYPES } from '../utils/coach-notes.js';
import { COACH_RATINGS, CoachTools, type CreateCoachNoteInput, type GetCoachNotesInput, type PostCoachCommentInput } from './coach.js';
import { SettingsTools, type CreateRoutineArgs, type SettingsToolsConfig, type UpdateRoutineArgs } from './settings.js';
import { ROUTINE_TRIGGERS, type RoutineTrigger } from '../users/routine-fields.js';
import { INTERVALS_SPORTS } from '../users/activity-types.js';

// Common annotation presets for tool categories. All four hints are set
// explicitly on every preset so MCP clients (e.g. MCP Inspector) don't fall
// back to spec defaults — the spec defaults destructiveHint=true and
// openWorldHint=true, which would mislabel read-only tools.
const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
const DESTRUCTIVE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};
const CREATES_EXTERNAL: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
// Any tool that overwrites what's there (an update, a replace) is
// destructive; one that only adds is not.
const MODIFIES_EXTERNAL: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

// The same, for Domestique's own data (routines, settings, Zwift routes): no outside
// service is involved, so the world is closed.
const LOCAL_READ_ONLY: ToolAnnotations = { ...READ_ONLY, openWorldHint: false };
const LOCAL_CREATES: ToolAnnotations = { ...CREATES_EXTERNAL, openWorldHint: false };
// Pausing and resuming change nothing the athlete wrote.
const LOCAL_TOGGLES: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const LOCAL_UPDATES: ToolAnnotations = { ...LOCAL_TOGGLES, destructiveHint: true };
const LOCAL_DESTRUCTIVE: ToolAnnotations = { ...DESTRUCTIVE, openWorldHint: false };
// Starting a routine starts a Claude Code session, every time.
const STARTS_ROUTINE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

// IDs from the model are interpolated into Intervals.icu URL paths. Restrict
// them to plain identifier characters so a crafted value (e.g.
// "../athlete/i123") can't redirect a write to a different endpoint.
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
// Upper bounds on tool inputs. The MCP body is capped too (see
// createMcpHandler), but a field's own limit keeps one oversized value, such
// as a workout structure sent on to Claude on the server's key, out of the
// tool and gives the model an error it can act on.
const MAX_NAME = 200;
// A coach note's title has to fit a narrow calendar cell.
const MAX_COACH_NOTE_TITLE = 50;
const MAX_TEXT = 10_000;
const MAX_STRUCTURE = 4_000;
const MAX_URL = 2_000;
const MAX_SHORT = 500;
const MAX_LIST = 50;

const ACTIVITY_ID = z.string().regex(ID_PATTERN, 'Activity ID must contain only letters, digits, "-" or "_"');
const EVENT_ID = z.string().regex(ID_PATTERN, 'Event ID must contain only letters, digits, "-" or "_"');
const ROUTINE_ID = z.string().regex(/^[0-9a-f-]{32,36}$/i, 'Routine ID must be an ID from list_routines').describe('Routine ID, from list_routines');
const ROUTINE_TRIGGER = z.enum(ROUTINE_TRIGGERS as [RoutineTrigger, ...RoutineTrigger[]]);
const QUIET_HOURS = z
  .object({
    start: z.string().max(MAX_SHORT).describe('When quiet hours start, as 24-hour HH:mm (e.g. "22:00")'),
    end: z.string().max(MAX_SHORT).describe('When they end, as 24-hour HH:mm (e.g. "07:00"); before start means overnight'),
  })
  .describe(
    "Times, in the athlete's Intervals.icu timezone, when the trigger doesn't start the routine. A trigger then skips that run, and the same trigger after quiet hours still starts it (Whoop scoring the recovery again, say). Run now ignores them"
  );
const INTERVALS_SPORT = z.enum(INTERVALS_SPORTS.map((s) => s.type) as [string, ...string[]]);
const ROUTINE_SPORTS = z
  .array(INTERVALS_SPORT)
  .min(1)
  .describe(
    'For activity_uploaded: the Intervals.icu activity types it runs for. Each kind is separate (Ride, VirtualRide, GravelRide, MountainBikeRide, Run, VirtualRun, TrailRun, Swim, OpenWaterSwim, …). Defaults to every kind of ride, run and swim'
  );

// Boilerplate inlined into tool descriptions. Centralized so wording stays
// consistent across the four tools that surface this caveat.
const STRAVA_LIMITATION_NOTE =
  'Workouts imported from Strava have no per-workout detail (intervals, notes, weather, etc.), due to Strava API Agreement restrictions.';
const NOTE_AUTHOR_NOTE =
  "Notes and comments say who wrote them in `written_by`: a `coach` one holds the AI coach's own conclusions, not the athlete's words.";
const SCHEDULED_ORDERING_NOTE =
  'Workouts scheduled for the same day are not necessarily in the order the athlete will do them.';
import { HistoricalTools } from './historical.js';
import { runCancellable } from '../utils/cancellation.js';
import { buildInstructions } from './instructions.js';
import { DEFAULT_SEARCH_RESULTS, type GetActivityStreamsInput, type GetWorkoutDetailsInput, type SearchActivitiesInput, type UpdateSportsSettingsInput } from './types.js';
import { STREAM_CHANNELS, DEFAULT_STREAM_POINTS, MAX_STREAM_POINTS } from '../utils/streams.js';
import {
  PlanningTools,
  WELLNESS_SCALES,
  type CreateCalendarEventInput,
  type LogWellnessInput,
  type UpdateCalendarEventInput,
} from './planning.js';
import { CALENDAR_COLORS, CALENDAR_COLOR_PATTERN, CALENDAR_EVENT_KINDS, CALENDAR_EVENT_SPORT_TYPES } from '../utils/calendar-events.js';

const CALENDAR_SPORTS = Object.keys(CALENDAR_EVENT_SPORT_TYPES) as [keyof typeof CALENDAR_EVENT_SPORT_TYPES, ...Array<keyof typeof CALENDAR_EVENT_SPORT_TYPES>];
import * as schemas from '../schemas/index.js';
import { DEFAULT_ZWIFT_ROUTES, searchZwiftRoutes, ZWIFT_ROUTE_SORTS, ZWIFT_WORLDS, type SearchZwiftRoutesInput } from '../utils/zwift-routes.js';
import { buildToolResponse, getViewData, MAX_RESULT_CHARACTERS, type ToolResponse } from '../utils/response-builder.js';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import { viewUri, type ViewName } from './views.js';
import { formatResponseDates } from '../utils/date-formatting.js';
import { type HintGenerator, generateHints } from '../utils/hints.js';
import { RANGE_LIMITS } from '../utils/tz.js';
import { trainerRoadPlans, type TrainerRoadSport } from '../utils/trainerroad-sports.js';
import { runWithUnitPreferences, METRIC_DEFAULTS } from '../utils/unit-context.js';
import type { CreateWorkoutInput, GarminConfig, IntervalsConfig, TrainerRoadConfig, UnitPreferences, UpdateActivityInput, UpdateWorkoutInput, WhoopConfig } from '../types/index.js';
import {
  trainerroadSyncHint,
  dailySummaryHints,
  todaysActivitiesHints,
  powerCurveProgressHint,
  paceCurveProgressHint,
} from '../utils/hints/index.js';
import { ApiError, DateParseError, OutputMismatchError, RequestCancelledError, ResultTooLargeError, UnknownOutcomeError } from '../errors/index.js';
import { logDebug, logError, logUnexpectedError, logToolCall, logWarn } from '../utils/logger.js';

interface ResponseOptions<TResult = unknown> {
  /** Optional hint generators to provide actionable next steps. */
  hints?: HintGenerator<TResult>[];
  /** The tool's output schema, checked before the SDK does, so a mismatch is reported. */
  outputSchema?: z.ZodType;
  /** The tool's annotations: what a mismatch or an unanswered write means depends on them. */
  annotations?: ToolAnnotations;
  /** How to ask for less, for a tool whose result can outgrow MAX_RESULT_CHARACTERS. */
  narrowWith?: string;
  /** Where to look when it's unknown if a change was saved, for a tool that isn't idempotent. */
  checkWith?: string;
}

/** The part of the SDK's per-call context the wrapper uses. */
interface ToolCallContext {
  mcpReq?: { signal?: AbortSignal };
}

/**
 * Self-contained definition of an MCP tool: metadata, schemas, handler, and
 * response shaping options. The handler must return an object that conforms to
 * outputSchema — that object becomes structuredContent in the tool response per
 * the 2026-07-28 MCP spec.
 */
interface ToolDef<TArgs, TResult> extends Pick<ResponseOptions<TResult>, 'hints' | 'narrowWith' | 'checkWith'> {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodRawShape;
  outputSchema: z.ZodRawShape;
  annotations: ToolAnnotations;
  /**
   * The MCP Apps view hosts render for this tool's results (src/tools/views.ts).
   * Any data the view needs beyond structuredContent, the handler attaches
   * with `withViewData`.
   */
  view?: ViewName;
  handler: (args: TArgs) => Promise<TResult>;
}

interface ErrorDetails {
  error: true;
  message: string;
  what_happened: string;
  how_to_fix: string;
  can_retry: boolean;
  category: string;
  [key: string]: unknown;
}

interface StructuredErrorContent {
  error: ErrorDetails;
  [key: string]: unknown;
}

interface ErrorResponse {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: StructuredErrorContent;
  isError: true;
  [key: string]: unknown;
}

/**
 * Build a structured error response for LLM consumption.
 * All errors are caught and formatted consistently.
 */
function buildErrorResponse(
  error: unknown,
  toolName: string,
  args?: unknown,
  { annotations, checkWith }: Pick<ResponseOptions, 'annotations' | 'checkWith'> = {}
): ErrorResponse {
  let errorDetails: ErrorDetails;

  if (!(error instanceof ApiError)) logUnexpectedError(error, toolName, args);
  // A tool that adds something each time must not be told to try again when
  // the first call may have worked. Repeating the others is harmless.
  const repeatable = !annotations || annotations.readOnlyHint === true || annotations.idempotentHint === true;
  if (!repeatable && (!(error instanceof ApiError) || error.outcomeUnknown)) {
    error = new UnknownOutcomeError(toolName, checkWith, error);
  }

  // Handle DateParseError specifically for better date guidance
  if (error instanceof DateParseError) {
    errorDetails = {
      error: true,
      message: error.message,
      what_happened: error.getWhatHappened(),
      how_to_fix: error.getHowToFix(),
      can_retry: false,
      category: 'date_parse',
      parameter: error.parameterName,
      input_received: error.input,
    };
  } else if (error instanceof ApiError) {
    // Handle our unified ApiError and its subclasses
    // Note: API errors are already logged at the client level with full context
    // (response body, URL, status code). Here we just build the response.
    errorDetails = {
      error: true,
      message: error.message,
      what_happened: error.getWhatHappened(),
      how_to_fix: error.getHowToFix(),
      can_retry: error.isRetryable,
      category: error.category,
      source: error.source,
    };
  } else {
    // Its own message is about the code, not the request, so it's only logged.
    errorDetails = {
      error: true,
      message: `${toolName} failed unexpectedly.`,
      what_happened: 'An unexpected error occurred while processing the request.',
      how_to_fix: 'Please try again. If the issue persists, there may be a problem with the service.',
      can_retry: true,
      category: 'internal',
    };
  }

  const structuredContent = { error: errorDetails };

  return {
    content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }],
    structuredContent,
    isError: true,
  };
}

/**
 * Wraps a tool handler with response building and comprehensive error handling.
 * Catches all errors and formats them consistently for LLM consumption.
 * Formats all date fields in the response to human-readable strings.
 *
 * Also fetches the athlete's unit preferences from Intervals.icu (cached) and
 * runs the handler within an AsyncLocalStorage context so unit-aware formatters
 * emit values in the user's chosen units. A failure to fetch preferences falls
 * back to metric defaults — a one-time profile-read hiccup shouldn't fail tools.
 */
function withToolResponse<TArgs, TResult>(
  toolName: string,
  handler: (args: TArgs) => Promise<TResult>,
  options: ResponseOptions<TResult>,
  getTimezone?: () => Promise<string>,
  getUnitPreferences?: () => Promise<UnitPreferences>
): (args: TArgs, ctx?: ToolCallContext) => Promise<ToolResponse | ErrorResponse> {
  return (args, ctx) => runCancellable(ctx?.mcpReq?.signal, options.annotations?.readOnlyHint === true, async () => {
    logToolCall(toolName);
    let prefs: UnitPreferences = METRIC_DEFAULTS;
    if (getUnitPreferences) {
      try {
        prefs = await getUnitPreferences();
      } catch (error) {
        logWarn('Tool', `Failed to fetch unit preferences for ${toolName}, defaulting to metric`, error);
      }
    }
    return runWithUnitPreferences(prefs, async () => {
      try {
        const data = await handler(args);
        const viewData = getViewData(data);

        // Format all date fields to human-readable strings
        const timezone = getTimezone ? await getTimezone() : null;
        const formattedData = timezone ? formatResponseDates(data, timezone) : data;

        // Generate hints from the response data if hint generators are provided
        const hints = options.hints ? generateHints(formattedData as TResult, options.hints) : undefined;

        const response = await buildToolResponse({
          data: formattedData as Record<string, unknown>,
          viewData,
          hints,
        });
        const checked = options.outputSchema?.safeParse(response.structuredContent);
        if (checked && !checked.success) {
          logError('Tool', `${toolName} returned data that doesn't match its output schema`, checked.error);
          return buildErrorResponse(new OutputMismatchError(toolName, options.annotations?.readOnlyHint ?? false), toolName);
        }
        const characters = response.content[0].text.length;
        if (options.narrowWith && characters > MAX_RESULT_CHARACTERS) {
          throw new ResultTooLargeError(toolName, characters, MAX_RESULT_CHARACTERS, options.narrowWith);
        }
        return response;
      } catch (error) {
        if (error instanceof RequestCancelledError) logDebug('Tool', `${toolName} stopped: the client is gone`);
        return buildErrorResponse(error, toolName, args, options);
      }
    });
  });
}

export interface ToolsConfig {
  intervals: IntervalsConfig;
  whoop?: WhoopConfig | null;
  trainerroad?: TrainerRoadConfig | null;
  garmin?: GarminConfig | null;
  googleWeather?: { apiKey: string } | null;
  googleAirQuality?: { apiKey: string } | null;
  googlePollen?: { apiKey: string } | null;
  googleElevation?: { apiKey: string } | null;
  googleGeocoding?: { apiKey: string } | null;
  googleTimezone?: { apiKey: string } | null;
  /** The coach's own Intervals.icu account, whose key tells its notes from the athlete's. */
  coach?: { apiKey: string } | null;
  /** The athlete's routines and settings, in sign-in mode; their tools are left out without it. */
  settings?: SettingsToolsConfig | null;
}

export class ToolRegistry {
  private currentTools: CurrentTools;
  private historicalTools: HistoricalTools;
  private planningTools: PlanningTools;
  private settingsTools: SettingsTools | null;
  private coachTools: CoachTools | null = null;
  private intervalsClient: IntervalsClient;
  private whoopClient: WhoopClient | null;
  private trainerroadClient: TrainerRoadClient | null;
  // Track optional client presence so registerTools can skip tools whose data
  // source isn't connected — better to hide a tool than register one that
  // returns empty results without explanation.
  private readonly hasWhoop: boolean;
  /** Whether TrainerRoad plans the athlete's runs, so there are runs to sync. */
  private readonly syncsTrainerRoadRuns: boolean;
  /** The only sports TrainerRoad plans, or null for all of them (or no TrainerRoad). */
  private readonly trainerRoadSports: TrainerRoadSport[] | null;
  private readonly hasGoogleWeather: boolean;

  constructor(config: ToolsConfig) {
    const intervalsClient = new IntervalsClient(config.intervals);
    this.intervalsClient = intervalsClient;
    if (config.coach) {
      const coachClient = new IntervalsClient({ athleteId: config.intervals.athleteId, apiKey: config.coach.apiKey });
      intervalsClient.setCoachIdGetter(() => coachClient.getKeyOwnerId());
      this.coachTools = new CoachTools(intervalsClient, coachClient, config.intervals.athleteId);
    }
    const whoopClient = config.whoop ? new WhoopClient(config.whoop) : null;
    this.whoopClient = whoopClient;
    const trainerroadClient = config.trainerroad
      ? new TrainerRoadClient(config.trainerroad)
      : null;
    const garminClient = config.garmin ? new GarminClient(config.garmin) : null;
    const googleWeatherClient = config.googleWeather
      ? new GoogleWeatherClient(config.googleWeather)
      : null;
    const googleAirQualityClient = config.googleAirQuality
      ? new GoogleAirQualityClient(config.googleAirQuality)
      : null;
    const googlePollenClient = config.googlePollen
      ? new GooglePollenClient(config.googlePollen)
      : null;
    const googleElevationClient = config.googleElevation
      ? new GoogleElevationClient(config.googleElevation)
      : null;
    const googleGeocodingClient = config.googleGeocoding
      ? new GoogleGeocodingClient(config.googleGeocoding)
      : null;
    const googleTimezoneClient = config.googleTimezone
      ? new GoogleTimezoneClient(config.googleTimezone)
      : null;
    this.hasWhoop = whoopClient !== null;
    this.trainerroadClient = trainerroadClient;
    this.trainerRoadSports = config.trainerroad?.sports ?? null;
    this.syncsTrainerRoadRuns = trainerroadClient !== null && trainerRoadPlans(this.trainerRoadSports, 'Running');
    this.hasGoogleWeather = googleWeatherClient !== null;

    // Connect Whoop client to Intervals.icu timezone for proper date filtering
    if (whoopClient) {
      whoopClient.setTimezoneGetter(() => intervalsClient.getAthleteTimezone());
    }

    this.currentTools = new CurrentTools(
      intervalsClient,
      whoopClient,
      trainerroadClient,
      googleWeatherClient,
      googleAirQualityClient,
      googlePollenClient,
      googleElevationClient,
      googleGeocodingClient,
      googleTimezoneClient,
      garminClient
    );
    this.historicalTools = new HistoricalTools(intervalsClient, whoopClient, trainerroadClient, garminClient);
    this.planningTools = new PlanningTools(intervalsClient, trainerroadClient);
    this.settingsTools = config.settings ? new SettingsTools(config.settings, whoopClient) : null;
  }

  /**
   * Register a single tool, applying shared response/error scaffolding.
   * Centralizes wiring of: tool name (used twice), input/output schema, response
   * wrapper (date formatting, hints, error handling).
   */
  private registerTool<TArgs, TResult>(
    server: McpServer,
    getTimezone: () => Promise<string>,
    getUnitPreferences: () => Promise<UnitPreferences>,
    def: ToolDef<TArgs, TResult>
  ): void {
    // Loose, so the schema doesn't rule out other fields. Clients check results
    // against the copy they fetched when they connected, and would reject
    // every result with a field added since.
    const outputSchema = z.looseObject(def.outputSchema);
    const wrapped = withToolResponse(
      def.name,
      def.handler,
      { hints: def.hints, outputSchema, annotations: def.annotations, narrowWith: def.narrowWith, checkWith: def.checkWith },
      getTimezone,
      getUnitPreferences
    );
    const config = {
      title: def.title,
      description: def.description,
      // SDK v2 only accepts raw Zod shapes through deprecated overloads;
      // wrap them here so every ToolDef can keep declaring plain shapes.
      // Strict, so a misnamed argument (`sports` for `sport`) is an error
      // the model can fix, not silently ignored; the schema also says so
      // (`additionalProperties: false`).
      inputSchema: z.strictObject(def.inputSchema),
      outputSchema,
      annotations: def.annotations,
    };
    // The SDK expects args typed as the Zod shape's inferred output, but our
    // generic TArgs comes from the handler's explicit annotation. The runtime
    // shapes match by construction; TS can't prove it at this boundary.
    const callback = wrapped as Parameters<typeof server.registerTool>[2];
    if (def.view) {
      // registerAppTool also sets the legacy `ui/resourceUri` key older hosts read.
      registerAppTool(server, def.name, { ...config, _meta: { ui: { resourceUri: viewUri(def.view) } } }, callback as never);
    } else {
      server.registerTool(def.name, config, callback);
    }
  }

  /** The shared Intervals.icu client, for code outside the tools (the webhook). */
  getIntervalsClient(): IntervalsClient {
    return this.intervalsClient;
  }


  /** The athlete's TrainerRoad client; null without a calendar feed. */
  getTrainerRoadClient(): TrainerRoadClient | null {
    return this.trainerroadClient;
  }

  /** The server's instructions, naming only what this athlete has. */
  getInstructions(): string {
    return buildInstructions({
      hasWhoop: this.hasWhoop,
      hasTrainerRoad: this.trainerroadClient !== null,
      hasCoach: this.coachTools !== null,
    });
  }

  /** The shared Whoop client, or null when Whoop isn't configured. */
  getWhoopClient(): WhoopClient | null {
    return this.whoopClient;
  }

  /**
   * Register all tools with the MCP server. The MCP Apps views some of them
   * name are registered separately, with registerViewResources (views.ts).
   */
  registerTools(server: McpServer): void {
    // Only name the coach tools where they're registered.
    const noteAuthorNote = this.coachTools
      ? `${NOTE_AUTHOR_NOTE} Coach notes on the calendar show only their title here; get_coach_notes has their text.`
      : NOTE_AUTHOR_NOTE;
    const notForCoach = this.coachTools
      ? " Entries appear as the athlete's own; create_coach_note writes as the coach."
      : '';

    const getTimezone = () => this.intervalsClient.getAthleteTimezone();
    const getUnitPreferences = () => this.intervalsClient.getUnitPreferences();
    const register = <TArgs, TResult>(def: ToolDef<TArgs, TResult>): void =>
      this.registerTool(server, getTimezone, getUnitPreferences, def);
    // Today's Summary (most likely to be called first)
    register({
      name: 'get_todays_summary',
      title: "Today's Summary",
      description: `One-shot snapshot of the user's status today, grouped by question: \`overview\` (training phase, races, calendar annotations, planned vs. completed workout counts and TSS), \`readiness\` (Whoop recovery and sleep alongside Intervals.icu wellness, with a 42-day \`baseline\` of HRV, resting HR and sleep to judge today against), \`load\` (CTL/ATL/TSB and Whoop day strain), \`workouts\` (planned and completed, with matched Whoop strain and Garmin Training Effect), and a compact \`weather\` forecast for the user's configured locations. \`data_status\` explains any missing section (not configured, fetch failed, or no data yet). Answers most questions about today (recovery, sleep, strain, workouts, readiness) in one call. Completed workouts come in the list shape; \`get_workout_details\` and \`get_todays_activities\` have their intervals, notes, and weather. The data changes throughout the day, so an earlier response may be out of date. ${SCHEDULED_ORDERING_NOTE} ${STRAVA_LIMITATION_NOTE} ${noteAuthorNote}`,
      inputSchema: {},
      outputSchema: schemas.todaysSummaryOutputSchema,
      annotations: READ_ONLY,
      view: 'today',
      handler: async () => this.currentTools.getTodaysSummary(),
      hints: dailySummaryHints,
    });

    if (this.hasGoogleWeather) {
      register({
        name: 'get_weather_forecast',
        title: 'Weather Forecast',
        description: `Weather forecast for a single date (today through 9 days out) at one or more locations. Returns a daily summary, hourly forecast, sun/moon events, and (where available) pollen and air quality; when the date is today, also includes current conditions and active alerts. Pass no arguments for today at the user's configured weather locations; pass \`date\` and/or \`location\` for race-week or destination planning. \`get_todays_summary\` has a compact version of today's forecast for the configured locations; this one adds the fields it omits (dew point, wet bulb, pressure, visibility), future dates and custom locations.`,
        inputSchema: schemas.forecastInputSchema,
        outputSchema: schemas.forecastOutputSchema,
        annotations: READ_ONLY,
        view: 'weather',
        handler: async (args: { date?: string; location?: string }) => this.currentTools.getWeatherForecast(args),
      });
    }

    register({
      name: 'get_todays_activities',
      title: "Today's Activities",
      description: `Today's activity-and-event data only: the same \`overview\` and \`workouts\` blocks as \`get_todays_summary\`, but with full per-activity detail on completed workouts (intervals, notes, weather, zones, heat zones), matched Whoop strain, and Garmin's Training Effect, stamina, step speed loss, and impact load when Garmin is connected. Races are single-discipline races from Intervals.icu and triathlons from the TrainerRoad calendar; annotations are sickness, injury, holiday, and freeform notes from Intervals.icu and TrainerRoad overlapping today. Use this for depth on today's training; it leaves out recovery, sleep, wellness, fitness, and the forecast, which \`get_todays_summary\` has. Pass \`type\` to narrow to a single event category ('workouts' or 'races'). The data changes throughout the day, so an earlier response may be out of date. ${SCHEDULED_ORDERING_NOTE} ${STRAVA_LIMITATION_NOTE} ${noteAuthorNote}`,
      inputSchema: {
        type: z.enum(['workouts', 'races']).optional().describe("Filter to a single event type. Omit to return all event types."),
      },
      outputSchema: schemas.todaysActivitiesOutputSchema,
      annotations: READ_ONLY,
      handler: async (args: { type?: 'workouts' | 'races' }) => this.currentTools.getTodaysActivities(args),
      hints: todaysActivitiesHints,
    });

    // Profile and Settings (needed early for context)
    register({
      name: 'get_athlete_profile',
      title: 'Athlete Profile',
      description: `Returns the athlete's static profile from Intervals.icu — name, location, timezone, gender, date of birth, age, unit preferences, season start dates, gear with lifetime totals, and custom wellness fields — plus Whoop's height, weight, and max HR when Whoop is connected, and Garmin's latest running and cycling VO2max estimates when Garmin is connected. Useful for age-relative fitness or HR zones, finding gear and custom field names, and confirming the unit system in use. Every tool already returns values in the athlete's preferred units.`,
      inputSchema: {},
      outputSchema: schemas.athleteProfileOutputSchema,
      annotations: READ_ONLY,
      handler: async () => this.currentTools.getAthleteProfile(),
    });

    register({
      name: 'get_sports_settings',
      title: 'Sport Settings',
      description: `Sport-specific configuration from Intervals.icu — FTP, threshold pace (CSS for swimming), max/threshold HR, and the corresponding HR/power/pace zones — for cycling, running, and/or swimming. Use this to interpret workout intensity, compare effort to current capability, or recommend zone-based targets. Pass a \`sports\` array to fetch a subset; omit it to fetch all three in one call. These are the athlete's **current** zones; workouts from the past may have used different zones, which appear inline on those workouts.`,
      inputSchema: {
        sports: z
          .array(z.enum(['cycling', 'running', 'swimming']))
          .optional()
          .describe('Sports to fetch settings for. Omit to fetch all three.'),
      },
      outputSchema: schemas.sportSettingsOutputSchema,
      annotations: READ_ONLY,
      handler: async (args: { sports?: ('cycling' | 'running' | 'swimming')[] }) =>
        this.currentTools.getSportSettings(args.sports),
    });

    // Historical/Trends Tools
    if (this.hasWhoop) {
      register({
        name: 'get_strain_history',
        title: 'Strain History',
        description: `Daily Whoop strain (0-21, logarithmic) and step count over a date range, plus the per-day list of activities the user logged in the Whoop app. Use this to spot strain trends, correlate strain against recovery trends, or identify high- or low-load periods. Date parameters accept ISO YYYY-MM-DD or natural language ("yesterday", "7 days ago", "last week").`,
        inputSchema: {
          oldest: z.string().max(MAX_SHORT).describe('Start date (e.g., "2024-01-01", "30 days ago")'),
          newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to today)'),
        },
        outputSchema: schemas.strainHistoryOutputSchema,
        annotations: READ_ONLY,
        narrowWith: 'Pass a shorter date range.',
        handler: async (args: { oldest: string; newest?: string }) =>
          this.currentTools.getStrainHistory(args),
      });
    }

    register({
      name: 'get_activity_history',
      title: 'Activity History',
      description: `Completed workouts and fitness activities in a past date range, with their key metrics, matched Whoop strain, and Garmin's Training Effect when Garmin is connected. \`include_details\` adds zone times, links and less common metrics (such as W', rolling FTP and Z2 efficiency) to each. Also returns calendar annotations from Intervals.icu and TrainerRoad (sickness, injury, holiday, freeform note) overlapping the range so volume changes can be interpreted. History is workouts-only — past races are not surfaced. Use for training-pattern analysis, volume/intensity review, or to find activity IDs to drive deeper per-workout inspection (intervals, notes, weather are fetched separately). To read what was said about many workouts at once, set \`include_comments\`: each workout then carries its comments in \`notes\`, for ranges of up to ${RANGE_LIMITS.activityComments.maxDays} days. Date parameters accept ISO YYYY-MM-DD or natural language ("30 days ago", "last Monday", "December 1"); optional \`sport\` filters by discipline. Covers past dates only, not today (\`get_todays_activities\` has today), and at most ${RANGE_LIMITS.activityHistory.maxDays} days per call; for longer ranges, use \`get_activity_totals\`. ${STRAVA_LIMITATION_NOTE} ${noteAuthorNote}`,
      inputSchema: {
        oldest: z.string().max(MAX_SHORT).describe('Start date (e.g., "2024-01-01", "30 days ago"). Cannot be today.'),
        newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to yesterday). Cannot be today.'),
        sport: z.enum(['cycling', 'running', 'swimming', 'skiing', 'hiking', 'rowing', 'strength']).optional().describe('Filter by sport type'),
        include_comments: z.boolean().optional().describe(`Also return each activity's comments, with who wrote them. Off by default, since it takes a request per activity; limits the range to ${RANGE_LIMITS.activityComments.maxDays} days`),
        include_details: z.boolean().optional().describe('Also return zone times, links and less common metrics for each workout. Off by default, since it more than doubles the length of the result'),
      },
      outputSchema: schemas.activityHistoryOutputSchema,
      annotations: READ_ONLY,
      handler: async (args: { oldest: string; newest?: string; sport?: 'cycling' | 'running' | 'swimming' | 'skiing' | 'hiking' | 'rowing' | 'strength'; include_comments?: boolean; include_details?: boolean }) =>
        this.historicalTools.getActivityHistory(args),
      narrowWith: 'Pass a shorter date range or a sport, or leave out include_details and include_comments. get_activity_totals has long-range volume.',
    });

    register({
      name: 'search_activities',
      title: 'Search Activities',
      description: `Finds completed activities across the athlete's whole history, today included, by text or by interval structure, newest first. Pass exactly one of \`query\` (words in the name or description, or an exact \`#tag\`) or \`intervals\` (how long, how hard and how many, e.g. 4 or more of 8-12 minutes at 90-105%). Suits questions about similar or repeated workouts: earlier times a workout was done, past sessions with the same intervals, or past editions of a race. Optional \`sport\`, \`oldest\`, \`newest\` and \`races_only\` narrow the results. Interval search doesn't cover swims, or activities with no intervals in Intervals.icu. Returns the same workout shape as \`get_activity_history\`, without matched Whoop or Garmin data, which \`get_workout_details\` has along with each workout's intervals and notes. For everything in a date range, use \`get_activity_history\`. ${STRAVA_LIMITATION_NOTE}`,
      inputSchema: {
        query: z.string().trim().min(1).max(MAX_NAME).optional().describe('Text to find in activity names and descriptions, as one exact phrase, ignoring case (e.g. "Hannan", "70.3"). Start with # for an exact tag (e.g. "#domestique")'),
        intervals: z
          .strictObject({
            min_seconds: z.number().int().min(1).describe('Shortest interval, in seconds. Recorded intervals can be a few seconds shorter than planned (2:56 for a 3-minute one)'),
            max_seconds: z.number().int().min(1).describe('Longest interval, in seconds'),
            min_intensity: z.number().int().min(0).describe("Lowest average intensity, as a percentage of the activity's threshold: FTP for rides and running threshold power for runs with power; threshold heart rate for activities without power, such as Zwift runs"),
            max_intensity: z.number().int().min(0).describe('Highest average intensity, on the same scale'),
            min_reps: z.number().int().min(1).optional().describe('Fewest matching intervals in the activity (default 1)'),
            max_reps: z.number().int().min(1).optional().describe('Most matching intervals in the activity (default: no maximum)'),
          })
          .optional()
          .describe('Intervals the activity must contain'),
        sport: z.enum(['cycling', 'running', 'swimming', 'skiing', 'hiking', 'rowing', 'strength']).optional().describe('Filter by sport type. Interval intensity is measured differently by sport, so without it an interval search can mix unlike sessions'),
        oldest: z.string().max(MAX_SHORT).optional().describe('Only activities on or after this date (e.g., "2024-01-01", "6 months ago")'),
        newest: z.string().max(MAX_SHORT).optional().describe('Only activities on or before this date'),
        races_only: z.boolean().optional().describe('Only activities marked as a race in Intervals.icu. Some legs of a multisport race may not be marked'),
        limit: z.number().int().min(1).max(50).optional().describe(`Most activities to return (default ${DEFAULT_SEARCH_RESULTS})`),
        include_details: z.boolean().optional().describe('Also return zone times, links and less common metrics for each activity'),
      },
      outputSchema: schemas.searchActivitiesOutputSchema,
      annotations: READ_ONLY,
      narrowWith: 'Pass a lower limit or a shorter date range, or leave out include_details.',
      handler: async (args: SearchActivitiesInput) => this.historicalTools.searchActivities(args),
    });

    register({
      name: 'get_workout_details',
      title: 'Workout Details',
      description: `Full per-workout drill-down for a single activity by ID — interval-by-interval power/pace/HR/cadence, each with its averages by thirds (to see a fade or a cadence drop inside a rep), interval groups, timed climbs and sprints on Zwift, athlete and coach notes, weather, power/pace/HR/heat zones, CORE core and skin temperature, respiration rate, running dynamics and pedaling averages when the sensors recorded them, matched Whoop strain, and Garmin's Training Effect, stamina, step speed loss, and impact load when Garmin is connected — all in one call. Activity IDs are listed wherever completed workouts are (\`get_activity_history\`, \`get_todays_summary\`, etc.). Returns substantially more data than a history list entry, so it suits questions about a specific workout. For a stretch that isn't an interval (a climb, the last 20 minutes), pass \`from_minute\`/\`to_minute\` or \`last_minutes\` to get \`segment\` stats for it; set \`include_power_hr\` for the power-to-HR ratio per half and decoupling. For second-by-second data, use \`get_activity_streams\`. ${STRAVA_LIMITATION_NOTE} ${noteAuthorNote}`,
      inputSchema: {
        activity_id: ACTIVITY_ID.describe('Intervals.icu activity ID (e.g., "i111325719")'),
        from_minute: z.number().min(0).optional().describe('Also return stats for a section of the workout starting at this minute'),
        to_minute: z.number().min(0).optional().describe('End of the section, in minutes from the start (default: the end of the workout)'),
        last_minutes: z.number().positive().optional().describe('Also return stats for the final N minutes of the workout'),
        include_power_hr: z.boolean().optional().describe("Also return Intervals.icu's power vs. heart rate analysis (ratio per half, decoupling, Z2 ratio)"),
      },
      outputSchema: schemas.workoutDetailsOutputSchema,
      annotations: READ_ONLY,
      view: 'workout',
      handler: async (args: GetWorkoutDetailsInput) => this.historicalTools.getWorkoutDetailsResponse(args),
    });

    register({
      name: 'get_activity_streams',
      title: 'Activity Streams',
      description: `Second-by-second recorded data for one completed activity — power, heart rate, cadence, speed, pace, altitude, grade, distance, temperature, heat strain index, core and skin temperature, respiration rate, running dynamics (ground contact time and balance, vertical oscillation and ratio, step length), pedaling (left/right balance, torque effectiveness, pedal smoothness), GPS position — for questions the summaries and intervals can't answer: how HR drifted through a climb, where power faded in the last 20 minutes, cadence on a specific section, whether running form broke down late in a run. \`available_channels\` lists what the activity recorded; most activities have only some of these. Pick a window with \`from_minute\`/\`to_minute\` or \`last_minutes\` (default: the whole activity). Values are averaged into at most \`points\` points (default ${DEFAULT_STREAM_POINTS}, max ${MAX_STREAM_POINTS}); \`every_second: true\` returns every recorded sample for windows of 10 minutes or less. Channels default to power, heart rate, cadence, speed and altitude; \`position\` (GPS) is returned only when asked for. Unlike other tools, values are bare numbers with each channel's unit stated once. \`get_workout_details\` has summaries and intervals. ${STRAVA_LIMITATION_NOTE}`,
      inputSchema: {
        activity_id: ACTIVITY_ID.describe('Intervals.icu activity ID (e.g., "i111325719")'),
        channels: z.array(z.enum(STREAM_CHANNELS)).optional().describe('Channels to return (default: power, heart_rate, cadence, speed, altitude)'),
        from_minute: z.number().min(0).optional().describe('Start of the window, in minutes from the start of the activity'),
        to_minute: z.number().min(0).optional().describe('End of the window, in minutes from the start of the activity'),
        last_minutes: z.number().positive().optional().describe('Return the final N minutes of the activity instead of from_minute/to_minute'),
        points: z.number().int().min(10).max(MAX_STREAM_POINTS).optional().describe(`Maximum number of points per channel (default ${DEFAULT_STREAM_POINTS})`),
        every_second: z.boolean().optional().describe('Return every recorded sample instead of averaging; only for windows of 10 minutes or less'),
      },
      outputSchema: schemas.activityStreamsOutputSchema,
      annotations: READ_ONLY,
      narrowWith: 'Pass fewer channels, fewer points or a shorter window.',
      handler: async (args: GetActivityStreamsInput) => this.historicalTools.getActivityStreams(args),
    });

    if (this.hasWhoop) {
      register({
        name: 'get_recovery_trends',
        title: 'Recovery Trends',
        description: `Daily Whoop recovery, sleep, and HRV over a date range, plus per-period summary statistics. Pass \`granularity: 'week'\` for weekly averages instead of daily rows, which suits ranges of more than a couple of months. Use to spot recovery trends, correlate recovery against training load or completed workouts, or flag periods of poor recovery that suggest overtraining. Date parameters accept ISO YYYY-MM-DD or natural language ("yesterday", "7 days ago", "last week").`,
        inputSchema: {
          oldest: z.string().max(MAX_SHORT).describe('Start date (e.g., "2024-01-01", "30 days ago")'),
          newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to today)'),
          granularity: z.enum(['day', 'week']).optional().describe('Daily rows (default) or weekly averages'),
        },
        outputSchema: schemas.recoveryTrendsOutputSchema,
        annotations: READ_ONLY,
        narrowWith: "Pass granularity: 'week' or a shorter date range.",
        handler: async (args: { oldest: string; newest?: string; granularity?: 'day' | 'week' }) =>
          this.historicalTools.getRecoveryTrends(args),
      });
    }

    register({
      name: 'get_wellness_trends',
      title: 'Wellness Trends',
      description: `Daily Intervals.icu wellness over a date range: HRV, resting HR, sleep (duration / score / quality), SpO2, blood pressure, body composition, subjective scores (mood, fatigue, soreness, stress), nutrition, steps, custom wellness fields (by name, in \`custom_fields\`), the day's comments, and any other metric the athlete has recorded. \`summary\` gives the average and standard deviation of HRV, resting HR and sleep over the range, from Intervals.icu. Each day carries a \`sources\` map naming the provider feeding each present field (typically garmin / oura / whoop), so when Whoop is also connected you can reconcile the same metric across platforms against the parallel \`whoop.*\` data exposed by Whoop-backed tools. Date parameters accept ISO YYYY-MM-DD or natural language; only days with recorded data are returned.`,
      inputSchema: {
        oldest: z.string().max(MAX_SHORT).describe('Start date (e.g., "2024-01-01", "30 days ago")'),
        newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to today)'),
      },
      outputSchema: schemas.wellnessTrendsOutputSchema,
      annotations: READ_ONLY,
      narrowWith: 'Pass a shorter date range. get_activity_totals with group_by has weekly and monthly wellness averages.',
      handler: async (args: { oldest: string; newest?: string }) =>
        this.historicalTools.getWellnessTrends(args),
    });

    register({
      name: 'get_activity_totals',
      title: 'Activity Totals',
      description: `Aggregate training totals over a date range — duration, distance, climbing, training load, calories — broken down per sport, with HR/power/pace zone distributions for each. Use for volume summaries (last 90 days, last year), polarized-vs-threshold balance checks, or cross-sport comparisons. Optional \`sports\` array filters which disciplines are included. Zone names reflect the athlete's current sport settings (e.g., "Endurance", "Sweet Spot"); date parameters accept ISO YYYY-MM-DD or natural language. Totals include activities imported from Strava, but their zones can't be read: \`activities_without_zones\` says how many are left out of the zone distributions. \`wellness\` gives average sleep, HRV, resting HR and weight over the range; pass \`group_by\` (week, month, year) for a row per period.`,
      inputSchema: {
        oldest: z.string().max(MAX_SHORT).describe('Start date (e.g., "2024-01-01", "30 days ago")'),
        newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to today)'),
        sports: z.array(z.enum(['cycling', 'running', 'swimming', 'skiing', 'hiking', 'rowing', 'strength'])).optional().describe('Filter to specific sports. If blank, returns all sports.'),
        group_by: z.enum(['week', 'month', 'year']).optional().describe('Also return one row per week (starting Monday), month or year, with wellness averages for each'),
      },
      outputSchema: schemas.activityTotalsOutputSchema,
      annotations: READ_ONLY,
      handler: async (args: { oldest: string; newest?: string; sports?: ('cycling' | 'running' | 'swimming' | 'skiing' | 'hiking' | 'rowing' | 'strength')[]; group_by?: 'week' | 'month' | 'year' }) =>
        this.historicalTools.getActivityTotals(args),
    });

    // Planning Tools
    register({
      name: 'get_upcoming_activities',
      title: 'Upcoming Activities',
      description: `Planned workouts and races in a future date range. Workouts are merged from TrainerRoad and Intervals.icu (a workout in both is listed once, from TrainerRoad, because it carries more detail, with its Intervals.icu copy in \`also_planned_in\`).${this.trainerRoadSports ? ` The athlete follows only TrainerRoad's ${this.trainerRoadSports.join(' and ')} workouts, so its others are left out on purpose.` : ''} Races come from Intervals.icu (single-discipline races) and the TrainerRoad calendar (triathlons: an all-day event paired with workout legs of the same name) — \`priority\` gives a race's A/B/C priority when it's known, and \`description\` often carries course notes. Also returns calendar annotations from Intervals.icu and TrainerRoad (sickness, injury, holiday, freeform note) overlapping the range so the schedule can be interpreted in light of upcoming vacations or ongoing injuries, plus any weekly targets (load, time, distance) set in Intervals.icu. When weather is configured, \`weather\` gives the daytime forecast at the athlete's weather locations for each day in the next 9 with a planned workout or race. Use for weekly/monthly schedule views, expected-load summaries, race-schedule context, or periodization and taper questions. Defaults to today through 7 days out; \`oldest\` and \`newest\` accept ISO YYYY-MM-DD or natural language; optional \`sport\` filter narrows workouts by discipline; optional \`type\` filter narrows to a single event category ('workouts' or 'races'). ${SCHEDULED_ORDERING_NOTE} ${noteAuthorNote}`,
      inputSchema: {
        oldest: z.string().max(MAX_SHORT).optional().describe('Start date (defaults to today; e.g., "2024-01-01", "tomorrow")'),
        newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to 7 days from start)'),
        sport: z.enum(['cycling', 'running', 'swimming', 'skiing', 'hiking', 'rowing', 'strength']).optional().describe('Filter workouts by sport type'),
        type: z.enum(['workouts', 'races']).optional().describe("Filter to a single event type. Omit to return all event types."),
      },
      outputSchema: schemas.upcomingActivitiesOutputSchema,
      annotations: READ_ONLY,
      handler: async (args: { oldest?: string; newest?: string; sport?: 'cycling' | 'running' | 'swimming' | 'skiing' | 'hiking' | 'rowing' | 'strength'; type?: 'workouts' | 'races' }) => {
        const upcoming = await this.planningTools.getUpcomingActivities(args);
        // Forecasts for days with something planned, within the forecast window.
        const dates = [...upcoming.workouts, ...upcoming.races].map((e) => e.scheduled_for.slice(0, 10));
        const weather = await Promise.resolve()
          .then(() => this.currentTools.getPlanWeather(dates))
          .catch((e) => {
            logWarn('ToolRegistry', 'Error fetching weather for upcoming activities', e);
            return null;
          });
        if (weather === null) return { ...upcoming, weather_unavailable: true };
        return weather?.length ? { ...upcoming, weather } : upcoming;
      },
      hints: [trainerroadSyncHint],
      narrowWith: 'Pass a shorter date range or a sport.',
    });

    register({
      name: 'search_zwift_routes',
      view: 'zwift-routes',
      title: 'Search Zwift Routes',
      description: `Finds Zwift routes for a ride or run by world, name, distance, climbing, hilliness or the segments on them, sorted by any of those measures. Returns each route's distance and climbing for one pass, its lead-in, whether it's a loop, its segments, XP and a Zwift Insider link. Suits choosing a course for a planned workout or a goal, such as the flattest route that covers a distance in few laps. \`planned_distance\` shows how much of a route the workout covers in the interactive view, with its laps, map and elevation profile; it doesn't filter. \`intervals\` and \`expected_speed\` also place the workout's intervals on the routes, as an estimate, and are only for intervals whose timing is known (TrainerRoad's calendar descriptions often leave it out). The JSON result has no lap counts or time estimates. Doesn't know which guest worlds are open on a given day, or which routes the athlete has ridden. Routes that can only be ridden in events are left out unless \`include_event_only\` is set. The list comes with Domestique, so Zwift's newest routes may be missing.`,
      inputSchema: {
        sport: z.enum(['cycling', 'running']).describe('Sport the route has to allow. Some routes are for running only'),
        query: z.string().trim().min(1).max(MAX_NAME).optional().describe('Text to find in the route name, ignoring case and accents (e.g. "tempus fugit")'),
        world: z.enum(ZWIFT_WORLDS).optional().describe('Only routes in this world'),
        segment: z.string().trim().min(1).max(MAX_NAME).optional().describe('Only routes with a segment whose name contains this text (e.g. "Alpe du Zwift")'),
        min_distance: z.string().max(MAX_SHORT).optional().describe('Shortest route, for one pass, with its unit (e.g. "30 km", "20 mi")'),
        max_distance: z.string().max(MAX_SHORT).optional().describe('Longest route, for one pass, with its unit'),
        min_elevation_gain: z.string().max(MAX_SHORT).optional().describe('Least climbing, for one pass, with its unit (e.g. "500 m", "1500 ft")'),
        max_elevation_gain: z.string().max(MAX_SHORT).optional().describe('Most climbing, for one pass, with its unit'),
        min_climbing_ratio: z.string().max(MAX_SHORT).optional().describe('Least climbing per distance, for hilly routes, with its unit (e.g. "15 m/km", "80 ft/mi")'),
        max_climbing_ratio: z.string().max(MAX_SHORT).optional().describe('Most climbing per distance, for flat routes, with its unit (e.g. "6 m/km", "30 ft/mi")'),
        loops_only: z.boolean().optional().describe('Only routes that end where they start'),
        include_event_only: z.boolean().optional().describe('Also return routes that can only be ridden in events'),
        sort_by: z.enum(ZWIFT_ROUTE_SORTS).optional().describe('What to sort by (default distance). Ties go to the longer route'),
        order: z.enum(['asc', 'desc']).optional().describe('Sort direction (default asc: shortest, flattest or least first)'),
        limit: z.number().int().min(1).max(50).optional().describe(`Most routes to return (default ${DEFAULT_ZWIFT_ROUTES})`),
        planned_distance: z.string().max(MAX_SHORT).optional().describe('Distance the workout should cover, with its unit (e.g. "68 km"). Defaults to the end of the last of the `intervals`'),
        expected_speed: z.string().max(MAX_SHORT).optional().describe('Average speed or pace expected for the workout, with its unit (e.g. "34 km/h", "21 mph", "5:45/km"). Required with `intervals`'),
        intervals: z.array(z.object({
          label: z.string().trim().min(1).max(MAX_SHORT).describe('What the interval is (e.g. "3 min at 108% FTP")'),
          from_minute: z.number().min(0).max(1440).describe('Minutes from the start of the workout to the start of the interval'),
          to_minute: z.number().min(0).max(1440).describe('Minutes from the start of the workout to the end of the interval'),
        })).max(MAX_LIST).optional().describe('The work intervals of the workout, without warmup, recoveries or cooldown. Only ones with known timing'),
      },
      outputSchema: schemas.zwiftRoutesOutputSchema,
      annotations: LOCAL_READ_ONLY,
      handler: async (args: SearchZwiftRoutesInput) => searchZwiftRoutes(args),
    });

    // ============================================
    // Workout Sync Tools
    // ============================================

    register({
      name: 'create_workout',
      title: 'Create Workout',
      description: `Creates a structured workout on the user's Intervals.icu calendar; cycling and running workouts then sync to Zwift and Garmin. \`structure\` is the step-by-step prescription in plain language (warmup, intervals, recoveries, cooldown), which Domestique converts into Intervals.icu workout-doc syntax, or for swims into text for FORM goggles, returned as \`workout_doc\`. \`description\` is separate, athlete-facing prose (goals, focus, rationale). Planned swims don't sync to FORM: the athlete pastes \`workout_doc\` into "Create from text" in the FORM app, and it has to be unchanged. Swims take no \`description\`, so that the event holds only that text. Domestique never guesses a target: \`structure\` needs absolute paces for runs, watts or %FTP for rides, and for swims a distance for every step, plus stroke, effort, rest and equipment. Steps without a target are written with only their RPE or cue, and listed in \`planned.steps_without_target\`. Rides and runs can have messages at set times within a step ("halfway through each interval, say…"): Zwift shows them on time, Garmin all together. Any that were misread are in \`planned.misread_messages\`. \`planned\` also gives the duration, distance and load Intervals.icu read from the saved workout (for swims, only the total distance). If it reads no steps at all, the workout is removed and the call fails with the converted text; a swim that FORM couldn't import fails before it is saved. Without a \`name\`, Domestique writes one from the kind of session (endurance, long, tempo, threshold, technique, brick…) and, for race-pace runs, the race distance, when \`structure\` or \`description\` says them. To mirror a TrainerRoad run, pass its workout UID as \`trainerroad_uid\`, so later changes to it can be detected (ignored for other sports), and its TrainerRoad name **verbatim** as \`name\` (case-sensitive, no decoration), since the completed activity is matched to it by that name. Created workouts are tagged \`domestique\`.`,
      inputSchema: {
        sport: z.enum(['cycling', 'running', 'swimming']).describe('Sport for the workout'),
        scheduled_for: z.string().max(MAX_SHORT).describe("Date (YYYY-MM-DD) or datetime for the workout, in the athlete's local time unless it carries a timezone"),
        name: z.string().max(MAX_NAME).optional().describe('Workout name. If omitted, Domestique writes one. Required for a run mirrored from TrainerRoad: its TrainerRoad name verbatim'),
        description: z.string().max(MAX_TEXT).optional().describe('Optional athlete-facing prose: goals, focus, rationale. NOT the structure — that goes in `structure`. Not for swims. Example: "Recovery spin before tomorrow\'s threshold session."'),
        structure: z.string().max(MAX_STRUCTURE).describe('Plain-language description of the workout steps — warmup, intervals, recoveries, cooldown. NOT goals or rationale (those go in `description`). Converted server-side via Claude. Example: "10 min warmup ramping 50→65% FTP, then 4×8 min at 95% FTP with 4 min recoveries at 55% FTP, then 10 min cooldown." Swim example: "200 easy choice warm-up, then 8×100 freestyle strong with 15 s rest, then 4×50 kick easy with fins and 10 s rest, then 100 easy warm-down."'),
        trainerroad_uid: z.string().max(MAX_SHORT).optional().describe('TrainerRoad workout UID for orphan tracking. Only meaningful when sport is "running"'),
        start_time: z.string().max(MAX_SHORT).optional().describe('Start time, 24-hour HH:MM (e.g., "06:30"). Defaults to midnight unless scheduled_for is a datetime'),
        indoor: z.boolean().optional().describe('Whether the workout is done indoors (trainer or treadmill)'),
        carbs_per_hour: z.number().min(0).optional().describe('Planned carbohydrate intake in grams per hour'),
        tags: z.array(z.string().max(MAX_SHORT)).max(MAX_LIST).optional().describe('Extra tags for the workout'),
      },
      outputSchema: schemas.createWorkoutOutputSchema,
      annotations: CREATES_EXTERNAL,
      view: 'planned-workout',
      checkWith: 'get_upcoming_activities lists the workouts on the calendar.',
      handler: async (args: CreateWorkoutInput) =>
        this.planningTools.createWorkout(args),
    });

    register({
      name: 'delete_workout',
      title: 'Delete Workout',
      description: `Permanently removes a planned workout from the user's Intervals.icu calendar, whoever created it. This can't be undone. Only works on planned workouts; calendar entries such as notes, sick days and races are refused (\`delete_calendar_event\` removes those). Event IDs are listed wherever planned workouts are (\`get_todays_summary\`, \`get_upcoming_activities\`): use the \`id\` of a workout whose \`source\` is intervals.icu; for one listed from TrainerRoad, use the \`id\` of its intervals.icu copy in \`also_planned_in\`. Use to fix incorrect workouts (delete then recreate) or to clear orphans when a TrainerRoad plan changes.`,
      inputSchema: {
        event_id: EVENT_ID.describe('Intervals.icu event ID to delete'),
      },
      outputSchema: schemas.deleteWorkoutOutputSchema,
      annotations: DESTRUCTIVE,
      handler: async (args: { event_id: string }) =>
        this.planningTools.deleteWorkout(args.event_id),
    });

    register({
      name: 'update_workout',
      title: 'Update Workout',
      description: `Updates a planned workout on the user's Intervals.icu calendar, whoever created it (name, description, scheduled date or start time, sport \`type\`, \`structure\`, indoor flag, carbs per hour, or tags). Only works on planned workouts, not on other calendar entries. Existing tags are kept unless removed, and the \`domestique\` tag is never removed. Pass only the fields you want to change — omitted fields are left intact. The name isn't rewritten when \`structure\` changes: if it no longer fits the workout, pass a new \`name\`. A workout with a \`trainerroad_uid\` mirrors a TrainerRoad run, and renaming it breaks matching with completed activities: while the run is on the TrainerRoad calendar, only its current TrainerRoad name is accepted. Same two text fields as \`create_workout\`: \`description\` is athlete-facing prose (goals / focus / rationale), \`structure\` is the step-by-step prescription. When \`structure\` is provided, Domestique converts it server-side via Claude, as \`create_workout\` does. For swims, \`structure\` replaces all of the event's text with text to paste into FORM, and \`description\` is refused; FORM needs the new text exactly as it is in \`workout_doc\`. The stored syntax is returned as \`workout_doc\`. As with \`create_workout\`, targets are never guessed, \`structure\` can have timed messages, and \`planned\` reports what Intervals.icu read; if it reads no steps after a \`structure\` change, the update is rolled back and the call fails. Changing \`type\` (e.g., Run to Ride) without also updating \`structure\` can leave the doc in a syntax invalid for the new sport. Event IDs are listed wherever planned workouts are (\`get_todays_summary\`, \`get_upcoming_activities\`): use the \`id\` of a workout whose \`source\` is intervals.icu; for one listed from TrainerRoad, use the \`id\` of its intervals.icu copy in \`also_planned_in\`.`,
      inputSchema: {
        event_id: EVENT_ID.describe('Intervals.icu event ID to update'),
        name: z.string().max(MAX_NAME).optional().describe('New workout name. For a run mirrored from TrainerRoad, only its TrainerRoad name verbatim'),
        description: z.string().max(MAX_TEXT).optional().describe('New athlete-facing prose: goals, focus, rationale. NOT the structure — that goes in `structure`. Not for swims.'),
        structure: z.string().max(MAX_STRUCTURE).optional().describe('New plain-language description of the workout steps. NOT goals or rationale (those go in `description`). Converted server-side via Claude.'),
        scheduled_for: z.string().max(MAX_SHORT).optional().describe('New date (YYYY-MM-DD) or datetime. A date alone keeps the start time'),
        type: INTERVALS_SPORT.optional().describe('New Intervals.icu activity type (e.g., "Run", "Ride", "VirtualRide")'),
        start_time: z.string().max(MAX_SHORT).optional().describe('New start time, 24-hour HH:MM; keeps the date unless scheduled_for is also given'),
        indoor: z.boolean().optional().describe('Whether the workout is done indoors (trainer or treadmill)'),
        carbs_per_hour: z.number().min(0).optional().describe('Planned carbohydrate intake in grams per hour'),
        add_tags: z.array(z.string().max(MAX_SHORT)).max(MAX_LIST).optional().describe('Tags to add. "domestique" is reserved for workouts Domestique created and is ignored'),
        remove_tags: z.array(z.string().max(MAX_SHORT)).max(MAX_LIST).optional().describe('Tags to remove (the domestique tag always stays)'),
      },
      outputSchema: schemas.updateWorkoutOutputSchema,
      annotations: MODIFIES_EXTERNAL,
      view: 'planned-workout',
      handler: async (args: UpdateWorkoutInput) =>
        this.planningTools.updateWorkout(args),
    });

    register({
      name: 'create_calendar_event',
      title: 'Create Calendar Event',
      description: `Adds a non-workout entry to the user's Intervals.icu calendar. \`category\` is one of:
- \`sick\` / \`injured\`: training-affecting illness or injury, usually with an \`end_date\`. Set \`availability\` (normal, limited, unavailable) and, when limited, \`max_training_minutes\`.
- \`holiday\`: vacation or travel days, with the same availability options.
- \`note\`: a freeform note; \`for_week\` shows it for the whole week, and \`color\` sets its color.
- \`season_start\`: anchors a new training season.
- \`weekly_target\`: a load, time and/or distance target for the week containing \`start_date\` (moved to its Monday), optionally for one \`sport\`.
- \`race\`: a single-day race with \`priority\` (A, B, C) and \`sport\`, plus optional \`distance\`, \`duration_minutes\`, \`load\` and \`carbs_per_hour\`.
Options for other categories are refused. Planned workouts are made with create_workout instead.${notForCoach}`,
      inputSchema: {
        category: z.enum(CALENDAR_EVENT_KINDS).describe('Kind of calendar entry'),
        start_date: z.string().max(MAX_SHORT).describe('Start date (YYYY-MM-DD or relative like "today", "next Saturday")'),
        end_date: z.string().max(MAX_SHORT).optional().describe('Last day, inclusive (YYYY-MM-DD or relative), for multi-day sick, injured, holiday or note entries'),
        name: z.string().max(MAX_NAME).optional().describe('Title; defaults to a generic label for the category'),
        description: z.string().max(MAX_TEXT).optional().describe('Details or notes'),
        availability: z.enum(['normal', 'limited', 'unavailable']).optional().describe('Training availability (sick, injured, holiday)'),
        max_training_minutes: z.number().min(0).optional().describe('Most training time available per day, in minutes, when availability is limited (sick, injured, holiday)'),
        for_week: z.boolean().optional().describe('Show the note for the whole week (note)'),
        color: z.string().regex(CALENDAR_COLOR_PATTERN).optional().describe(`Color of the note on the calendar: ${CALENDAR_COLORS.join(', ')}, or a hex color such as "#2196f3" (note)`),
        sport: z.enum(CALENDAR_SPORTS).optional().describe('Sport (race: required; weekly_target: optional)'),
        load_target: z.number().min(0).optional().describe('Target training load for the week (weekly_target)'),
        time_target_minutes: z.number().min(0).optional().describe('Target training time for the week, in minutes (weekly_target)'),
        distance_target: z.string().max(MAX_SHORT).optional().describe('Target distance for the week with its unit, e.g. "250 km" (weekly_target)'),
        priority: z.enum(['A', 'B', 'C']).optional().describe('Race priority (race: required)'),
        distance: z.string().max(MAX_SHORT).optional().describe('Race distance with its unit, e.g. "42.2 km" or "70.3 mi" (race)'),
        duration_minutes: z.number().min(0).optional().describe('Expected race duration in minutes (race)'),
        load: z.number().min(0).optional().describe('Expected race load (race)'),
        carbs_per_hour: z.number().min(0).optional().describe('Planned carbohydrate intake in grams per hour (race)'),
      },
      outputSchema: schemas.createCalendarEventOutputSchema,
      annotations: CREATES_EXTERNAL,
      checkWith: 'get_upcoming_activities, or get_activity_history for past dates, lists the calendar entries.',
      handler: async (args: CreateCalendarEventInput) => this.planningTools.createCalendarEvent(args),
    });

    register({
      name: 'update_calendar_event',
      title: 'Update Calendar Event',
      description: `Updates a calendar entry (sick, injured, holiday, note, season start, weekly target or race) on the user's Intervals.icu calendar, whoever created it. Never works on planned workouts. Pass only the fields to change; omitted fields are left intact. The category-specific options are the same as create_calendar_event's and must fit the entry's category (or the new \`category\`, if you change it). To clear an \`end_date\`, pass an empty string. Event IDs are listed wherever calendar annotations and races appear (\`get_todays_summary\`, \`get_upcoming_activities\`, \`get_activity_history\`).${notForCoach}`,
      inputSchema: {
        event_id: EVENT_ID.describe('Intervals.icu event ID to update'),
        category: z.enum(CALENDAR_EVENT_KINDS).optional().describe('New category'),
        start_date: z.string().max(MAX_SHORT).optional().describe('New start date (YYYY-MM-DD or relative)'),
        end_date: z.string().max(MAX_SHORT).optional().describe('New last day, inclusive (YYYY-MM-DD or relative). Pass an empty string to make it a single day'),
        name: z.string().max(MAX_NAME).optional().describe('New title'),
        description: z.string().max(MAX_TEXT).optional().describe('New details or notes'),
        availability: z.enum(['normal', 'limited', 'unavailable']).optional().describe('Training availability (sick, injured, holiday)'),
        max_training_minutes: z.number().min(0).optional().describe('Most training time available per day, in minutes, when availability is limited (sick, injured, holiday)'),
        for_week: z.boolean().optional().describe('Show the note for the whole week (note)'),
        color: z.string().regex(CALENDAR_COLOR_PATTERN).optional().describe(`Color of the note on the calendar: ${CALENDAR_COLORS.join(', ')}, or a hex color such as "#2196f3" (note)`),
        sport: z.enum(CALENDAR_SPORTS).optional().describe('Sport (race: required; weekly_target: optional)'),
        load_target: z.number().min(0).optional().describe('Target training load for the week (weekly_target)'),
        time_target_minutes: z.number().min(0).optional().describe('Target training time for the week, in minutes (weekly_target)'),
        distance_target: z.string().max(MAX_SHORT).optional().describe('Target distance for the week with its unit, e.g. "250 km" (weekly_target)'),
        priority: z.enum(['A', 'B', 'C']).optional().describe('Race priority (race: required)'),
        distance: z.string().max(MAX_SHORT).optional().describe('Race distance with its unit, e.g. "42.2 km" or "70.3 mi" (race)'),
        duration_minutes: z.number().min(0).optional().describe('Expected race duration in minutes (race)'),
        load: z.number().min(0).optional().describe('Expected race load (race)'),
        carbs_per_hour: z.number().min(0).optional().describe('Planned carbohydrate intake in grams per hour (race)'),
      },
      outputSchema: schemas.updateCalendarEventOutputSchema,
      annotations: MODIFIES_EXTERNAL,
      handler: async (args: UpdateCalendarEventInput) => this.planningTools.updateCalendarEvent(args),
    });

    register({
      name: 'delete_calendar_event',
      title: 'Delete Calendar Event',
      description: `Permanently removes a calendar entry (sick, injured, holiday, note, season start, weekly target or race) from the user's Intervals.icu calendar, whoever created it. This can't be undone. Planned workouts are refused (\`delete_workout\` removes those). Event IDs are listed wherever calendar annotations and races appear (\`get_todays_summary\`, \`get_upcoming_activities\`, \`get_activity_history\`).`,
      inputSchema: {
        event_id: EVENT_ID.describe('Intervals.icu event ID to delete'),
      },
      outputSchema: schemas.deleteCalendarEventOutputSchema,
      annotations: DESTRUCTIVE,
      handler: async (args: { event_id: string }) => this.planningTools.deleteCalendarEvent(args.event_id),
    });

    if (this.syncsTrainerRoadRuns) {
      register({
        name: 'compare_trainerroad_runs',
        title: 'Compare TrainerRoad Runs',
        description: `Compares TrainerRoad's running workouts with their copies on the Intervals.icu calendar over a date range (defaults today through 30 days out), and changes nothing. Runs only — TrainerRoad cycling and swimming aren't copied. The response splits into \`runs_to_sync\` (TR runs not yet on Intervals.icu), \`runs_to_update\` (copied runs whose name or date changed in TR), and \`runs_to_delete\` (copies dated today or later whose TR run was removed). To add a run to sync, call \`create_workout\` with \`tr_uid\` as \`trainerroad_uid\` (without it the copy isn't linked, and the next comparison reports the run as new again) and \`tr_name\` verbatim as \`name\` (case-sensitive, no decoration), so the completed activity can later be substring-matched to it. To update a run, call \`update_workout\` with \`icu_event_id\` as \`event_id\`, passing \`tr_name\` as \`name\` or the new date as \`scheduled_for\`, as \`changes\` says. To delete a leftover copy, call \`delete_workout\` with its \`icu_event_id\` as \`event_id\`.`,
        inputSchema: {
          oldest: z.string().max(MAX_SHORT).optional().describe('Start date (defaults to today)'),
          newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to 30 days from start)'),
        },
        outputSchema: schemas.compareTrainerRoadRunsOutputSchema,
        annotations: READ_ONLY,
        handler: async (args: { oldest?: string; newest?: string }) =>
          this.planningTools.compareTrainerRoadRuns(args),
      });
    }

    register({
      name: 'set_workout_intervals',
      title: 'Set Workout Intervals',
      description: `Stamps interval boundaries onto a completed activity so Intervals.icu can recompute per-interval power, HR, cadence, TSS, etc. Each interval needs \`start_time\` and \`end_time\` as elapsed seconds from activity start, the same clock as the \`start_offset\` on intervals in the workout details (convert H:MM:SS first — e.g., "0:05:00" → 300), and a \`type\` of WORK or RECOVERY. Times are mapped onto the recording's samples server-side, so auto-pauses and non-1 Hz recording are handled. WORK marks an effort, and RECOVERY the easy part between efforts. The workout's own \`power_zones\`, in \`get_workout_details\`, are the zones at the time; the current sport settings may differ. \`replace_existing_intervals\` defaults to true (wipe and replace); pass false to merge with existing intervals.`,
      inputSchema: {
        activity_id: ACTIVITY_ID.describe('Intervals.icu activity ID'),
        intervals: z
          .array(
            z.object({
              start_time: z.number().describe('Start time in seconds from activity start'),
              end_time: z.number().describe('End time in seconds from activity start'),
              type: z.enum(['WORK', 'RECOVERY']).describe('WORK for an effort, RECOVERY for the easy part between efforts'),
              label: z.string().max(MAX_SHORT).optional().describe('Optional interval label (e.g., "Warmup", "Interval 1")'),
            })
          )
          .max(500)
          .describe('Array of intervals to set on the activity'),
        replace_existing_intervals: z
          .boolean()
          .optional()
          .describe('Whether to replace all existing intervals (true, default) or merge with existing (false)'),
      },
      outputSchema: schemas.setWorkoutIntervalsOutputSchema,
      // Merging (replace_existing_intervals: false) could add the intervals again.
      annotations: { ...MODIFIES_EXTERNAL, idempotentHint: false },
      checkWith: "get_workout_details has the activity's intervals.",
      handler: async (args: {
        activity_id: string;
        intervals: Array<{
          start_time: number;
          end_time: number;
          type: 'WORK' | 'RECOVERY';
          label?: string;
        }>;
        replace_existing_intervals?: boolean;
      }) => this.planningTools.setWorkoutIntervals(args),
    });

    register({
      name: 'update_sports_settings',
      title: 'Update Sport Settings',
      description: `Changes the athlete's thresholds for one sport in Intervals.icu: FTP, indoor FTP, LTHR, max HR, or threshold pace (CSS for swimming), such as after a test or a new FTP detection. Replaces the current values, which \`get_sports_settings\` has; omitted ones are left intact, except that an indoor FTP equal to FTP moves with it. Power and pace zones are percentages, so they follow the new threshold. A new LTHR or max HR makes Intervals.icu recalculate the heart rate zones, which replaces any set by hand. The settings apply to every activity type in \`types\`, and to new activities: past ones keep the thresholds, zones and load they were analyzed with. Returns each change, before and after, and the sport's settings as read back from Intervals.icu.`,
      inputSchema: {
        sport: z.enum(['cycling', 'running', 'swimming']).describe('Sport whose settings to change'),
        ftp: z.number().int().min(50).max(600).optional().describe('New FTP in watts (cycling, or running with power)'),
        indoor_ftp: z.number().int().min(50).max(600).optional().describe('New indoor FTP in watts, for athletes who keep a separate one'),
        lthr: z.number().int().min(80).max(220).optional().describe('New lactate threshold heart rate in bpm'),
        max_hr: z.number().int().min(100).max(240).optional().describe('New maximum heart rate in bpm'),
        threshold_pace: z.string().max(MAX_SHORT).optional().describe('New threshold pace with its unit: per km or mi for running ("4:15/km", "6:50/mi"), per 100m or 100yd for swimming ("1:35/100m", "1:27/100yd")'),
      },
      outputSchema: schemas.updateSportsSettingsOutputSchema,
      annotations: MODIFIES_EXTERNAL,
      handler: async (args: UpdateSportsSettingsInput) => this.planningTools.updateSportsSettings(args),
    });

    register({
      name: 'update_activity',
      title: 'Update Activity',
      description: `Updates a completed activity in Intervals.icu — fix auto-generated names, capture post-workout notes, record RPE, feel and carbs eaten, add or remove tags, flag it as a commute, race or indoor session, set the gear used, set custom fields by name, or write FORM Goggles efficiency scores back to swim activities (e.g. transcribed from a screenshot of the FORM app). RPE and feel are the athlete's own ratings of the session. At least one field must be provided; omitted fields are left intact. Affects completed/recorded activities only — \`update_workout\` edits planned ones. Activity IDs are listed wherever completed workouts are. The FORM scores are unitless 0-100 values (higher is better); they're stored as custom fields on Intervals.icu and surface back through \`get_workout_details\` for swims.`,
      inputSchema: {
        activity_id: ACTIVITY_ID.describe('Intervals.icu activity ID'),
        name: z.string().max(MAX_NAME).optional().describe('New name for the activity'),
        description: z.string().max(MAX_TEXT).optional().describe('New description/notes for the activity'),
        form_score: z.number().int().min(0).max(100).optional().describe('FORM Goggles overall efficiency score (0-100, higher is better)'),
        form_head_pitch: z.number().int().min(0).max(100).optional().describe('FORM Goggles head pitch score (0-100, higher is better)'),
        form_peak_head_roll: z.number().int().min(0).max(100).optional().describe('FORM Goggles peak head roll score (0-100, higher is better)'),
        form_time_to_neutral: z.number().int().min(0).max(100).optional().describe('FORM Goggles time-to-neutral score (0-100, higher is better)'),
        form_set_pacing: z.number().int().min(0).max(100).optional().describe('FORM Goggles set pacing score (0-100, higher is better)'),
        form_interval_pacing: z.number().int().min(0).max(100).optional().describe('FORM Goggles interval pacing score (0-100, higher is better)'),
        rpe: z.number().int().min(1).max(10).optional().describe("The athlete's rating of perceived exertion (1-10)"),
        feel: z.enum(['strong', 'good', 'normal', 'poor', 'weak']).optional().describe("The athlete's rating of how they felt during the activity"),
        carbs_ingested: z.number().int().min(0).optional().describe('Grams of carbohydrate eaten during the activity'),
        add_tags: z.array(z.string().max(MAX_SHORT)).max(MAX_LIST).optional().describe('Tags to add; existing tags are kept'),
        remove_tags: z.array(z.string().max(MAX_SHORT)).max(MAX_LIST).optional().describe('Tags to remove'),
        commute: z.boolean().optional().describe('Mark or unmark the activity as a commute'),
        race: z.boolean().optional().describe('Mark or unmark the activity as a race'),
        trainer: z.boolean().optional().describe('Mark or unmark the activity as done indoors on a trainer or treadmill'),
        gear: z.string().max(MAX_SHORT).optional().describe('Name of the gear used, as listed in get_athlete_profile'),
        custom_fields: z.record(z.string().max(MAX_SHORT), z.union([z.string().max(MAX_SHORT), z.number(), z.boolean()])).optional().describe("Values for the athlete's custom activity fields, keyed by the field's display name"),
      },
      outputSchema: schemas.updateActivityOutputSchema,
      annotations: MODIFIES_EXTERNAL,
      handler: async (args: UpdateActivityInput) => this.planningTools.updateActivity(args),
    });

    register({
      name: 'add_activity_comment',
      title: 'Add Activity Comment',
      description: `Adds a comment to a completed activity's chat in Intervals.icu, where the athlete and any coach can see it. It appears under the athlete's name, as their own words. Useful for keeping a remark the athlete made about the session (how it went, a niggle, fuelling notes) with the activity. To change the activity's description instead, use update_activity.`,
      inputSchema: {
        activity_id: ACTIVITY_ID.describe('Intervals.icu activity ID'),
        comment: z.string().max(MAX_TEXT).min(1).describe('Comment text'),
      },
      outputSchema: schemas.addActivityCommentOutputSchema,
      annotations: CREATES_EXTERNAL,
      checkWith: "get_workout_details has the activity's comments, in `notes`.",
      handler: async (args: { activity_id: string; comment: string }) => this.planningTools.addActivityComment(args),
    });

    const coachTools = this.coachTools;
    if (coachTools) {
      register({
        name: 'post_coach_comment',
        title: 'Post Coach Comment',
        description: `Posts coaching feedback on a completed activity as a comment from the coach's own Intervals.icu account, under the coach's name; add_activity_comment posts under the athlete's. If the coach has already commented on the activity, that comment comes back with status already_existed and nothing is posted, unless \`post_another\` is set. \`rating\` also rates the activity, and shows as the coach's tick on the athlete's calendar; it's set even when the comment already existed. An activity that already has a rating keeps it, unless \`replace_rating\` is set.`,
        inputSchema: {
          activity_id: ACTIVITY_ID.describe('Intervals.icu activity ID'),
          comment: z.string().max(MAX_TEXT).min(1).describe('Comment text, written to the athlete'),
          post_another: z.boolean().optional().describe('Post even though the coach has already commented on this activity'),
          rating: z.enum(COACH_RATINGS).optional().describe("The coach's rating of the activity, from best to worst: amazing (Amazing), good (Good), seen (Seen), poor (Poor), wtf (WTF?)"),
          replace_rating: z.boolean().optional().describe('Overwrite the rating the activity already has'),
        },
        outputSchema: schemas.postCoachCommentOutputSchema,
        // replace_rating overwrites; post_another adds a comment each time.
        annotations: { ...MODIFIES_EXTERNAL, idempotentHint: false },
        checkWith: "get_workout_details has the activity's comments, in `notes`.",
        handler: async (args: PostCoachCommentInput) => coachTools.postCoachComment(args),
      });

      register({
        name: 'create_coach_note',
        title: 'Create Coach Note',
        description: `Writes a note on the Intervals.icu calendar from the coach's own account. The notes last between sessions: get_coach_notes reads them back, and the athlete can read, edit and move them. \`type\` is one of:
- \`season\`: the season's goal and how the races lead to it.
- \`week\`: the purpose of a training week, shown for the whole week containing \`date\`.
- \`block\`: the purpose of a training block, on its first day.
- \`plan_change\`: what changed in the plan and why, on the day affected. Needs a \`key\`, since a day can have several.
- \`review\`: conclusions from a finished block or a race.
Writing a note doesn't change any workout. There is one note per type and date (per \`key\` for plan_change). If it exists already, it comes back unchanged with status already_existed, unless \`replace\` is true. \`replace\` overwrites the whole title and text, including any edits the athlete made, so anything to keep has to be in the new text. To replace a note from an earlier session, pass its \`type\`, its \`key\` if it has one, and its \`original_date\` (or \`date\`, when there is no \`original_date\`), as get_coach_notes returns them; a different key or date makes a second note. A note that was moved stays where it is.`,
        inputSchema: {
          type: z.enum(COACH_NOTE_TYPES).describe('Kind of note'),
          date: z.string().max(MAX_SHORT).describe('Day the note belongs to (YYYY-MM-DD or relative like "today"); any day of the week for a week note. To replace a note that was moved, its original_date'),
          title: z.string().max(MAX_COACH_NOTE_TITLE).min(1).describe('Title. About 30 characters fit in the calendar cell, and other tools show only the title'),
          body: z.string().max(MAX_TEXT).min(1).describe('Full text of the note'),
          key: z.string().max(50).regex(/^[a-z0-9-]+$/, 'Use lowercase letters, digits and "-"').optional().describe('Short name for a plan change, such as "swap-tuesday-ride". A new key makes a new note; to replace a note, pass the key get_coach_notes returned for it (plan_change only, required)'),
          replace: z.boolean().optional().describe('Overwrite the title and text of the note that already exists'),
        },
        outputSchema: schemas.createCoachNoteOutputSchema,
        annotations: MODIFIES_EXTERNAL,
        handler: async (args: CreateCoachNoteInput) => coachTools.createCoachNote(args),
      });

      register({
        name: 'get_coach_notes',
        title: 'Get Coach Notes',
        description: `The full text of the notes the coach left on the calendar with create_coach_note, in this session or earlier ones: the season's goal, week and block purposes, plan changes and their reasons, and reviews of blocks and races. They hold the coach's conclusions, not the athlete's words, though the athlete may have edited them, and any numbers in them date from when they were written. Newest first, so \`type: 'review', limit: 1\` gets the latest review, and \`type: 'season', limit: 1\` the latest season goal. \`date\` is the day a note is about; \`last_updated\` is when it was last changed. Covers the past year through the next 14 days by default. Comments on activities aren't included; get_workout_details has those, and get_activity_history with \`include_comments\` has them for a date range.`,
        inputSchema: {
          type: z.enum(COACH_NOTE_TYPES).optional().describe('Only this kind of note'),
          oldest: z.string().max(MAX_SHORT).optional().describe('Earliest date (YYYY-MM-DD or relative, e.g. "3 months ago"). Defaults to a year back'),
          newest: z.string().max(MAX_SHORT).optional().describe('Latest date (YYYY-MM-DD or relative). Defaults to 14 days ahead'),
          query: z.string().max(MAX_SHORT).optional().describe('Only notes with this text in the title or body, ignoring case'),
          limit: z.number().int().min(1).max(MAX_LIST).optional().describe('Most notes to return (default 20)'),
        },
        outputSchema: schemas.getCoachNotesOutputSchema,
        annotations: READ_ONLY,
        narrowWith: 'Pass a lower limit, a type or a shorter date range.',
        handler: async (args: GetCoachNotesInput) => coachTools.getCoachNotes(args),
      });
    }

    register({
      name: 'log_activity',
      title: 'Log Activity',
      description: `Logs a manual activity in Intervals.icu for something done without a recording (a gym session, a run without a watch, yoga). Only for activities that already happened, today or earlier; create_workout plans future ones. Takes the duration and, optionally, the distance (with its unit), load, and the athlete's own RPE and feel. Intervals.icu computes load from RPE and duration when no load is given. The activity is tagged as Domestique-created. \`date\` accepts ISO YYYY-MM-DD or natural language ("yesterday") and defaults to today; \`start_time\` defaults to 12:00.`,
      inputSchema: {
        sport: z.enum(['cycling', 'running', 'swimming', 'walking', 'hiking', 'rowing', 'strength', 'yoga', 'other']).describe('Sport'),
        name: z.string().max(MAX_NAME).min(1).describe('Activity name'),
        duration_minutes: z.number().positive().describe('Duration in minutes'),
        date: z.string().max(MAX_SHORT).optional().describe('Date of the activity (defaults to today; e.g. "2024-12-14", "yesterday")'),
        start_time: z.string().max(MAX_SHORT).optional().describe('Start time, 24-hour HH:MM (defaults to 12:00)'),
        distance: z.string().max(MAX_SHORT).optional().describe('Distance with its unit, e.g. "10 km", "6.2 mi", "1500 m", "1650 yd"'),
        rpe: z.number().int().min(1).max(10).optional().describe("The athlete's rating of perceived exertion (1-10)"),
        feel: z.enum(['strong', 'good', 'normal', 'poor', 'weak']).optional().describe("The athlete's rating of how they felt"),
        load: z.number().min(0).optional().describe('Training load. If omitted, Intervals.icu computes it from RPE and duration'),
        description: z.string().max(MAX_TEXT).optional().describe('Notes for the activity'),
      },
      outputSchema: schemas.logActivityOutputSchema,
      annotations: CREATES_EXTERNAL,
      checkWith: 'search_activities finds the activity by name if it was saved.',
      handler: async (args: Parameters<PlanningTools['logActivity']>[0]) => this.planningTools.logActivity(args),
    });

    register({
      name: 'log_wellness',
      title: 'Log Wellness',
      description: `Logs how the athlete feels, and other wellness values, on the Intervals.icu wellness record for today or up to 7 days back. Subjective 1-4 scales (soreness, fatigue, stress, mood, motivation, injury, hydration, sleep quality), the CORE heat adaptation score and custom wellness fields (by display name, as listed in get_athlete_profile) are set as given. \`comments\` replaces the day's whole comments text, including anything the athlete wrote in Intervals.icu; an empty string clears it. Adding to or editing existing comments takes the full new text: \`get_wellness_trends\` has each day's current comments, and the replaced text is returned in \`previous_comments\`. Sleep, weight, nutrition and blood pressure are only written when the day has no value yet, since a device may have recorded them; skipped values are listed in \`skipped_fields\`. Fields not given are left intact. The subjective scales are the athlete's own ratings. Illness, injury and holidays that affect training go on the calendar, with create_calendar_event. \`date\` accepts ISO YYYY-MM-DD or natural language ("yesterday") and defaults to today.`,
      inputSchema: {
        date: z.string().max(MAX_SHORT).optional().describe('Date to log (defaults to today; at most 7 days back)'),
        soreness: z.enum(WELLNESS_SCALES.soreness.values).optional().describe('Muscle soreness'),
        fatigue: z.enum(WELLNESS_SCALES.fatigue.values).optional().describe('Fatigue'),
        stress: z.enum(WELLNESS_SCALES.stress.values).optional().describe('Stress'),
        mood: z.enum(WELLNESS_SCALES.mood.values).optional().describe('Mood'),
        motivation: z.enum(WELLNESS_SCALES.motivation.values).optional().describe('Motivation'),
        injury: z.enum(WELLNESS_SCALES.injury.values).optional().describe('Injury status'),
        hydration: z.enum(WELLNESS_SCALES.hydration.values).optional().describe('Hydration'),
        sleep_quality: z.enum(WELLNESS_SCALES.sleep_quality.values).optional().describe('Sleep quality'),
        comments: z.string().max(MAX_TEXT).optional().describe("The day's full comments text, replacing any existing comments. Pass an empty string to clear them"),
        sleep_minutes: z.number().min(0).max(1440).optional().describe('Sleep duration in minutes (only if none is recorded)'),
        weight: z.string().max(MAX_SHORT).optional().describe('Body weight with its unit, e.g. "75.5 kg" or "166 lb" (only if none is recorded)'),
        calories_consumed: z.number().min(0).optional().describe('Calories eaten (only if none are recorded)'),
        carbs: z.number().min(0).optional().describe('Grams of carbohydrate eaten (only if none are recorded)'),
        protein: z.number().min(0).optional().describe('Grams of protein eaten (only if none are recorded)'),
        fat: z.number().min(0).optional().describe('Grams of fat eaten (only if none are recorded)'),
        blood_pressure: z.string().max(MAX_SHORT).optional().describe('Blood pressure as systolic/diastolic, e.g. "120/80" (only if none is recorded)'),
        heat_adaptation_score: z.number().min(0).max(100).optional().describe('CORE heat adaptation score (0-100)'),
        custom_fields: z.record(z.string().max(MAX_SHORT), z.union([z.string().max(MAX_SHORT), z.number(), z.boolean()])).optional().describe("Values for the athlete's custom wellness fields, keyed by display name"),
      },
      outputSchema: schemas.logWellnessOutputSchema,
      annotations: MODIFIES_EXTERNAL,
      handler: async (args: LogWellnessInput) => this.planningTools.logWellness(args),
    });

    // ============================================
    // Analysis Tools
    // ============================================

    register({
      name: 'get_period_review',
      title: 'Period Review',
      description: `Review of a calendar week (Monday to Sunday), month or year in one call: totals by sport (time, distance, load, zones), wellness averages, CTL/ATL/TSB change, races, TrainerRoad training phase and calendar annotations, and headline totals compared with the previous period and the same period a year earlier. Months and years add weekly rows. A week adds each day's planned workouts (TrainerRoad and Intervals.icu) paired with the completed ones, by name and then by sport and duration, with planned and actual duration and load, and marked completed, partial (cut short), missed, today, upcoming, or unknown when the completed workouts couldn't be read. \`date\` is any day in the period (defaults to today, so \`period: 'week'\` reviews this week so far); use "last week", "last month" and the like for the previous one. A period in progress is compared with the same number of days of the others. ${noteAuthorNote}`,
      inputSchema: {
        period: z.enum(['week', 'month', 'year']).describe('Kind of period to review'),
        date: z.string().max(MAX_SHORT).optional().describe('Any date in the period (e.g., "2024-11-15", "last week", "last month"). Defaults to today'),
      },
      outputSchema: schemas.periodReviewOutputSchema,
      annotations: READ_ONLY,
      handler: async (args: { period: 'week' | 'month' | 'year'; date?: string }) =>
        this.historicalTools.getPeriodReview(args),
    });

    register({
      name: 'get_training_load_trends',
      title: 'Training Load Trends',
      description: `Daily CTL (fitness), ATL (fatigue), and TSB (form) over a date range, plus ramp rate, ACWR (acute:chronic workload ratio) for injury-risk assessment, and Intervals.icu's estimated FTP per sport. Use this to spot fitness/form/fatigue trends, gate training progression on safe ramp rates, or correlate load against recovery or completed work. Pass \`granularity: 'week'\` for weekly rows (end-of-week values and CTL change) instead of daily ones. Daily rows give estimated FTP on the first day and each day it changes; a day without it has the last value given. When \`newest\` is in the future, days after today are projected from the planned TrainerRoad and Intervals.icu workouts and flagged \`projected\`, and \`projection\` gives the end-of-range CTL/ATL/TSB and, in \`planned_load_ends\`, where each sport's plan runs out. Projections are Domestique's estimate, assuming every planned workout is done as planned. Date parameters accept ISO YYYY-MM-DD or natural language ("42 days ago", "last quarter"); newest defaults to today.`,
      inputSchema: {
        oldest: z.string().max(MAX_SHORT).describe('Start date (e.g., "2024-01-01", "42 days ago")'),
        newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to today). A future date adds projected days'),
        granularity: z.enum(['day', 'week']).optional().describe('Daily rows (default) or weekly rows'),
      },
      outputSchema: schemas.trainingLoadTrendsOutputSchema,
      annotations: READ_ONLY,
      view: 'training-load',
      narrowWith: "Pass granularity: 'week' or a shorter date range.",
      handler: async (args: { oldest: string; newest?: string; granularity?: 'day' | 'week' }) =>
        this.historicalTools.getTrainingLoadTrends(args),
    });

    // ============================================
    // Performance Curves
    // ============================================

    register({
      name: 'get_power_curve',
      title: 'Power Curve',
      description: `Cycling power curve over a date range — best sustained power for each canonical duration (5s, 30s, 1min, 5min, 20min, 60min, 2hr; pass \`durations\` in seconds to add more, returned in \`bests\`). Each best includes the source activity ID and date, plus W/kg and an estimated FTP from best 20-minute power; \`models\` gives the critical power, W', Pmax and FTP Intervals.icu fits to the curve. Pass \`season: 'current'\` or \`'previous'\` instead of dates to cover a season as defined in Intervals.icu. Pass \`compare_to_oldest\` and \`compare_to_newest\` to also fit a comparison curve and surface deltas for the standard durations; the \`comparison\` field is omitted when no comparison range was supplied. All date parameters accept ISO YYYY-MM-DD or natural language.`,
      inputSchema: {
        oldest: z.string().max(MAX_SHORT).optional().describe('Start date (e.g., "2024-01-01", "30 days ago"). Required unless season is set'),
        newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to today)'),
        season: z.enum(['current', 'previous']).optional().describe("Use the athlete's current or previous season, as defined in Intervals.icu, instead of oldest/newest"),
        durations: z.array(z.number().positive()).max(MAX_LIST).optional().describe('More durations, in seconds (e.g., [180, 480]). Each one\'s best comes back in `bests`, in this order; the summary still covers the standard durations'),
        compare_to_oldest: z.string().max(MAX_SHORT).optional().describe('Comparison period start date (e.g., "2024-01-01", "90 days ago")'),
        compare_to_newest: z.string().max(MAX_SHORT).optional().describe('Comparison period end date. Give both compare_to_ dates or neither'),
      },
      outputSchema: schemas.powerCurveOutputSchema,
      annotations: READ_ONLY,
      view: 'curve',
      handler: async (args: { oldest?: string; newest?: string; season?: 'current' | 'previous'; durations?: number[]; compare_to_oldest?: string; compare_to_newest?: string }) =>
        this.historicalTools.getPowerCurve(args),
      hints: [powerCurveProgressHint],
    });

    register({
      name: 'get_pace_curve',
      title: 'Pace Curve',
      description: `Pace curve for running or swimming over a date range — best time achieved at each canonical race distance, with the source activity ID and date. The standard distances span 400 m through marathon for running and 100 m through Ironman swim for swimming; pass \`distances\` in meters to add more, returned in \`bests\`. Set \`gap: true\` for running to use gradient-adjusted pace (normalizes for hills); irrelevant for swimming. \`models\` gives the critical speed (as a pace) and D' Intervals.icu fits to the curve. Pass \`season: 'current'\` or \`'previous'\` instead of dates to cover a season as defined in Intervals.icu. Pass \`compare_to_oldest\` and \`compare_to_newest\` to also fit a comparison curve and surface deltas for the standard distances; \`comparison\` is omitted when no comparison range was supplied.`,
      inputSchema: {
        oldest: z.string().max(MAX_SHORT).optional().describe('Start date (e.g., "2024-01-01", "30 days ago"). Required unless season is set'),
        newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to today)'),
        season: z.enum(['current', 'previous']).optional().describe("Use the athlete's current or previous season, as defined in Intervals.icu, instead of oldest/newest"),
        sport: z.enum(['running', 'swimming']).describe('Sport to analyze'),
        distances: z.array(z.number().positive()).max(MAX_LIST).optional().describe('More distances, in meters (e.g., [3000, 15000]). Each one\'s best comes back in `bests`, in this order; the summary still covers the standard distances'),
        gap: z.boolean().optional().describe('Use gradient-adjusted pace for running (normalizes for hills)'),
        compare_to_oldest: z.string().max(MAX_SHORT).optional().describe('Comparison period start date (e.g., "2024-01-01", "90 days ago")'),
        compare_to_newest: z.string().max(MAX_SHORT).optional().describe('Comparison period end date. Give both compare_to_ dates or neither'),
      },
      outputSchema: schemas.paceCurveOutputSchema,
      annotations: READ_ONLY,
      view: 'curve',
      handler: async (args: { oldest?: string; newest?: string; season?: 'current' | 'previous'; sport: 'running' | 'swimming'; distances?: number[]; gap?: boolean; compare_to_oldest?: string; compare_to_newest?: string }) =>
        this.historicalTools.getPaceCurve(args),
      hints: [paceCurveProgressHint],
    });

    register({
      name: 'get_hr_curve',
      title: 'Heart Rate Curve',
      description: `Heart rate curve over a date range — maximum sustained HR for each canonical duration (5s, 30s, 1min, 5min, 20min, 60min, 2hr; pass \`durations\` in seconds to add more, returned in \`bests\`), with the source activity ID and date. Optional \`sport\` narrows to a single discipline so HR responses can be compared against sport-specific demands. Pass \`season: 'current'\` or \`'previous'\` instead of dates to cover a season as defined in Intervals.icu. Pass \`compare_to_oldest\` and \`compare_to_newest\` to also fit a comparison curve and surface deltas for the standard durations; \`comparison\` is omitted when no comparison range was supplied.`,
      inputSchema: {
        oldest: z.string().max(MAX_SHORT).optional().describe('Start date (e.g., "2024-01-01", "30 days ago"). Required unless season is set'),
        newest: z.string().max(MAX_SHORT).optional().describe('End date (defaults to today)'),
        season: z.enum(['current', 'previous']).optional().describe("Use the athlete's current or previous season, as defined in Intervals.icu, instead of oldest/newest"),
        sport: z.enum(['cycling', 'running', 'swimming']).optional().describe('Filter by sport (omit for all sports)'),
        durations: z.array(z.number().positive()).max(MAX_LIST).optional().describe('More durations, in seconds (e.g., [180, 480]). Each one\'s maximum comes back in `bests`, in this order; the summary still covers the standard durations'),
        compare_to_oldest: z.string().max(MAX_SHORT).optional().describe('Comparison period start date (e.g., "2024-01-01", "90 days ago")'),
        compare_to_newest: z.string().max(MAX_SHORT).optional().describe('Comparison period end date. Give both compare_to_ dates or neither'),
      },
      outputSchema: schemas.hrCurveOutputSchema,
      annotations: READ_ONLY,
      view: 'curve',
      handler: async (args: { oldest?: string; newest?: string; season?: 'current' | 'previous'; sport?: 'cycling' | 'running' | 'swimming'; durations?: number[]; compare_to_oldest?: string; compare_to_newest?: string }) =>
        this.historicalTools.getHRCurve(args),
    });

    if (this.settingsTools) this.registerSettingsTools(register, this.settingsTools);
  }

  /**
   * The athlete's Claude Code routines and TrainerRoad feed, in sign-in mode.
   * No tool takes or returns a routine's trigger URL or token.
   */
  private registerSettingsTools(register: <TArgs, TResult>(def: ToolDef<TArgs, TResult>) => void, tools: SettingsTools): void {
    const ABOUT_ROUTINES =
      'Routines are Claude Code routines (shown as "tasks" on the Domestique settings page) that Domestique starts when something happens: activity_uploaded (an activity is uploaded to Intervals.icu; once per activity, for the sports picked), whoop_recovery (Whoop scores the morning recovery; once a day) or whoop_sleep (Whoop scores the main sleep; once a day).';

    register({
      name: 'list_routines',
      title: 'List Routines',
      description: `${ABOUT_ROUTINES} Lists the athlete's routines with their trigger, sports, status and latest run, plus each one's settings page.`,
      inputSchema: {},
      outputSchema: schemas.listRoutinesOutputSchema,
      annotations: LOCAL_READ_ONLY,
      handler: async () => tools.listRoutines(),
    });

    register({
      name: 'create_routine',
      title: 'Create Routine',
      description: `${ABOUT_ROUTINES} Adds a routine. The routine itself must already exist in Claude Code with an API trigger. This tool never takes its trigger URL or token: the new routine doesn't run until the athlete pastes them on the page at \`setup_url\`, and only the athlete can do that.`,
      inputSchema: {
        name: z.string().max(MAX_NAME).describe('Name for the routine, so the athlete can tell it apart (up to 60 characters)'),
        trigger: ROUTINE_TRIGGER.describe('What starts it'),
        sports: ROUTINE_SPORTS.optional(),
        wait_for_whoop: z.boolean().optional().describe('For activity_uploaded: wait for Whoop to score the workout (up to an hour) so the routine sees its strain. Defaults to true'),
        quiet_hours: QUIET_HOURS.optional(),
      },
      outputSchema: schemas.createRoutineOutputSchema,
      annotations: LOCAL_CREATES,
      checkWith: 'list_routines has the saved routines.',
      handler: async (args: CreateRoutineArgs) => tools.createRoutine(args),
    });

    register({
      name: 'update_routine',
      title: 'Update Routine',
      description: `${ABOUT_ROUTINES} Changes a routine's name, trigger, sports, waiting for Whoop or quiet hours; anything left out stays as it is. Its trigger URL and token can only be changed on its settings page.`,
      inputSchema: {
        id: ROUTINE_ID,
        name: z.string().max(MAX_NAME).optional().describe('New name (up to 60 characters)'),
        trigger: ROUTINE_TRIGGER.optional().describe('New trigger'),
        sports: ROUTINE_SPORTS.optional(),
        wait_for_whoop: z.boolean().optional().describe('For activity_uploaded: wait for Whoop to score the workout (up to an hour) before running'),
        quiet_hours: QUIET_HOURS.nullable().optional().describe(`${QUIET_HOURS.description}. Null removes them`),
      },
      outputSchema: schemas.routineOutputSchema,
      annotations: LOCAL_UPDATES,
      handler: async (args: UpdateRoutineArgs) => tools.updateRoutine(args),
    });

    register({
      name: 'pause_routine',
      title: 'Pause Routine',
      description: "Pauses one of the athlete's routines: nothing starts it until it's resumed. Everything else about it stays.",
      inputSchema: { id: ROUTINE_ID },
      outputSchema: schemas.routineOutputSchema,
      annotations: LOCAL_TOGGLES,
      handler: async (args: { id: string }) => tools.setRoutinePaused(args.id, true),
    });

    register({
      name: 'resume_routine',
      title: 'Resume Routine',
      description: "Resumes one of the athlete's paused routines, so its trigger starts it again.",
      inputSchema: { id: ROUTINE_ID },
      outputSchema: schemas.routineOutputSchema,
      annotations: LOCAL_TOGGLES,
      handler: async (args: { id: string }) => tools.setRoutinePaused(args.id, false),
    });

    register({
      name: 'delete_routine',
      title: 'Delete Routine',
      description: "Deletes one of the athlete's routines from Domestique, so nothing starts it anymore. The routine itself stays in Claude Code.",
      inputSchema: { id: ROUTINE_ID },
      outputSchema: schemas.deleteRoutineOutputSchema,
      annotations: LOCAL_DESTRUCTIVE,
      handler: async (args: { id: string }) => tools.deleteRoutine(args.id),
    });

    register({
      name: 'run_routine',
      title: 'Run Routine Now',
      description:
        "Starts one of the athlete's routines now, even if it already ran for that activity or day, to try out changes. An activity_uploaded routine runs for `activity_id`, or the latest activity when it's left out; a Whoop routine runs for the latest scored sleep (or its recovery). Each call starts a new Claude Code session.",
      inputSchema: {
        id: ROUTINE_ID,
        activity_id: z.string().max(MAX_SHORT).optional().describe('For activity_uploaded: the Intervals.icu activity ID (e.g. "i12345678") or its intervals.icu link. Defaults to the latest activity'),
      },
      outputSchema: schemas.runRoutineOutputSchema,
      annotations: STARTS_ROUTINE,
      checkWith: 'A run that started shows up as a session in Claude Code.',
      handler: async (args: { id: string; activity_id?: string }) => tools.runRoutine(args),
    });

    register({
      name: 'set_trainerroad_calendar',
      title: 'Set TrainerRoad Calendar',
      description:
        "Saves the athlete's private TrainerRoad calendar feed URL (from the Connections page in TrainerRoad, starting with https://www.trainerroad.com/), so Domestique reads their planned TrainerRoad workouts. Replaces any saved one. The feed is checked first.",
      inputSchema: {
        url: z.string().max(MAX_URL).describe("The TrainerRoad calendar feed URL"),
      },
      outputSchema: schemas.setTrainerRoadCalendarOutputSchema,
      annotations: MODIFIES_EXTERNAL,
      handler: async (args: { url: string }) => tools.setTrainerRoadCalendar(args.url),
    });

    register({
      name: 'remove_trainerroad_calendar',
      title: 'Remove TrainerRoad Calendar',
      description: "Removes the athlete's TrainerRoad calendar feed, so Domestique stops reading their TrainerRoad workouts.",
      inputSchema: {},
      outputSchema: schemas.removeTrainerRoadCalendarOutputSchema,
      annotations: LOCAL_DESTRUCTIVE,
      handler: async () => tools.removeTrainerRoadCalendar(),
    });
  }
}
