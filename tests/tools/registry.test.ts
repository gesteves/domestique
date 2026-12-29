import { z } from 'zod';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ToolRegistry } from '../../src/tools/index.js';
import { IntervalsClient } from '../../src/clients/intervals.js';
import { COACH_NOTE_TYPES } from '../../src/utils/coach-notes.js';

// Mock all clients
vi.mock('../../src/clients/intervals.js', () => ({
  IntervalsClient: vi.fn().mockImplementation(function() {
    return {
      getActivities: vi.fn().mockResolvedValue([]),
      getPlannedEvents: vi.fn().mockResolvedValue([]),
      getFitnessMetrics: vi.fn().mockResolvedValue([]),
      getTrainingLoadTrends: vi.fn().mockResolvedValue({ data: [], summary: {} }),
      getAthleteTimezone: vi.fn().mockResolvedValue('America/New_York'),
      getAthleteProfile: vi.fn().mockResolvedValue({ id: 'test', sports: [] }),
      getActivityIntervals: vi.fn().mockResolvedValue({ activity_id: 'test', intervals: [], groups: [] }),
      getSportSettingsForSport: vi.fn().mockResolvedValue({ sport: 'cycling', settings: {} }),
      getUnitPreferences: vi.fn().mockResolvedValue({ system: 'metric', weight: 'kg', temperature: 'celsius' }),
      setCoachIdGetter: vi.fn(),
      getKeyOwnerId: vi.fn().mockResolvedValue('i999'),
    };
  }),
}));

vi.mock('../../src/clients/whoop.js', () => ({
  WhoopClient: vi.fn().mockImplementation(function() {
    return {
      getTodayRecovery: vi.fn().mockResolvedValue(null),
      getStrainData: vi.fn().mockResolvedValue([]),
      getRecoveries: vi.fn().mockResolvedValue([]),
      getWorkouts: vi.fn().mockResolvedValue([]),
      setTimezoneGetter: vi.fn(),
    };
  }),
}));

vi.mock('../../src/clients/trainerroad.js', () => ({
  TrainerRoadClient: vi.fn().mockImplementation(function() {
    return {
      getPlannedWorkouts: vi.fn().mockResolvedValue([]),
      getUpcomingWorkouts: vi.fn().mockResolvedValue([]),
    };
  }),
}));

const fullConfig = {
  intervals: { accessToken: 'test', athleteId: 'test' },
  whoop: {
    accessToken: 'test',
    refreshToken: 'test',
    clientId: 'test',
    clientSecret: 'test',
  },
  trainerroad: { calendarUrl: 'https://test.com' },
};

function collectRegisteredTools(registry: ToolRegistry): string[] {
  const names: string[] = [];
  const mockServer = {
    registerTool: vi.fn().mockImplementation((name: string) => {
      names.push(name);
    }),
  };
  registry.registerTools(mockServer as any);
  return names;
}

/** Phrases that tell the model what to do, rather than what a tool does. */
const INSTRUCTIONS =
  /without asking|ask (them|the athlete|first)|confirm with|offer (to|before)|always prefer|do not re-|never (estimate|infer)|tell the (athlete|user)|consider following/i;

describe('ToolRegistry', () => {
  let registry: ToolRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    registry = new ToolRegistry(fullConfig);
  });

  describe('constructor', () => {
    it('should create registry with all clients', () => {
      expect(registry).toBeDefined();
    });

    it('should create registry without Whoop client', () => {
      const registryWithoutWhoop = new ToolRegistry({
        intervals: { accessToken: 'test', athleteId: 'test' },
        whoop: null,
        trainerroad: { calendarUrl: 'https://test.com' },
      });

      expect(registryWithoutWhoop).toBeDefined();
    });

    it('should create registry without TrainerRoad client', () => {
      const registryWithoutTr = new ToolRegistry({
        intervals: { accessToken: 'test', athleteId: 'test' },
        whoop: {
          accessToken: 'test',
          refreshToken: 'test',
          clientId: 'test',
          clientSecret: 'test',
        },
        trainerroad: null,
      });

      expect(registryWithoutTr).toBeDefined();
    });
  });

  it("recognizes the coach by its own key's account", async () => {
    vi.mocked(IntervalsClient).mockClear();
    new ToolRegistry({ ...fullConfig, coach: { apiKey: 'coach-key' } });

    const [athlete, coach] = vi.mocked(IntervalsClient).mock.results.map((r) => r.value);
    expect(vi.mocked(IntervalsClient).mock.calls[1][0]).toEqual({ athleteId: 'test', apiKey: 'coach-key' });
    expect(await athlete.setCoachIdGetter.mock.calls[0][0]()).toBe('i999');
    expect(coach.getKeyOwnerId).toHaveBeenCalledOnce();
  });

  it('registers the coach tools, and names them in other tools, only with a coach', () => {
    const describeAll = (registry: ToolRegistry) => {
      const tools = new Map<string, string>();
      registry.registerTools({ registerTool: vi.fn((name: string, config: { description: string }) => tools.set(name, config.description)) } as any);
      return tools;
    };
    const coachTools = ['post_coach_comment', 'create_coach_note', 'get_coach_notes'];

    const withCoach = describeAll(new ToolRegistry({ ...fullConfig, coach: { apiKey: 'coach-key' } }));
    expect([...withCoach.keys()]).toEqual(expect.arrayContaining(coachTools));
    expect(withCoach.size).toBe(35);
    expect(withCoach.get('create_calendar_event')).toContain('create_coach_note');
    for (const type of COACH_NOTE_TYPES) expect(withCoach.get('create_coach_note')).toContain(`\`${type}\`: `);

    const without = describeAll(new ToolRegistry({ ...fullConfig, coach: null }));
    expect(without.size).toBe(32);
    for (const description of without.values()) expect(description).not.toMatch(/coach_note|coach_comment/);
  });

  it('describes the tools without telling the model how to behave, and short enough not to be cut', () => {
    const tools = new Map<string, string>();
    new ToolRegistry({ ...fullConfig, coach: { apiKey: 'coach-key' }, googleWeather: { apiKey: 'k' }, settings: {} as any }).registerTools({
      registerTool: vi.fn((name: string, config: { description: string }) => tools.set(name, config.description)),
    } as any);
    expect(tools.has('delete_routine')).toBe(true);
    for (const [name, description] of tools) {
      // Older Claude Code versions cut a description at 2,048 characters.
      expect(description.length, name).toBeLessThanOrEqual(2048);
      expect(description, name).not.toMatch(INSTRUCTIONS);
    }
  });

  it("doesn't tell the model how to behave in field descriptions either", () => {
    new ToolRegistry({ ...fullConfig, coach: { apiKey: 'coach-key' }, googleWeather: { apiKey: 'k' }, settings: {} as any }).registerTools({
      registerTool: vi.fn((name: string, config: { inputSchema: z.ZodType; outputSchema: z.ZodType }) => {
        for (const schema of [config.inputSchema, config.outputSchema]) {
          expect(JSON.stringify(z.toJSONSchema(schema, { unrepresentable: 'any' })), name).not.toMatch(INSTRUCTIONS);
        }
      }),
    } as any);
  });

  describe('registerTools', () => {
    it('should register tools with mock server', () => {
      const registeredTools: string[] = [];
      const mockServer = {
        registerTool: vi.fn().mockImplementation((name: string) => {
          registeredTools.push(name);
        }),
      };

      registry.registerTools(mockServer as any);

      expect(registeredTools).toContain('get_todays_summary');
      expect(registeredTools).toContain('get_todays_activities');
      expect(registeredTools).toContain('get_athlete_profile');
      expect(registeredTools).toContain('get_strain_history');
      expect(registeredTools).toContain('get_activity_history');
      expect(registeredTools).toContain('search_activities');
      expect(registeredTools).toContain('get_recovery_trends');
      expect(registeredTools).toContain('get_upcoming_activities');
      expect(registeredTools).toContain('search_zwift_routes');
      // Analysis tools
      expect(registeredTools).toContain('get_training_load_trends');
      expect(registeredTools).toContain('get_workout_details');
      expect(registeredTools).toContain('get_activity_streams');
      expect(registeredTools).toContain('get_period_review');
      // Performance curves
      expect(registeredTools).toContain('get_power_curve');
      expect(registeredTools).toContain('get_pace_curve');
      expect(registeredTools).toContain('get_hr_curve');
      // Sports settings
      expect(registeredTools).toContain('get_sports_settings');
      expect(registeredTools).toContain('update_sports_settings');
      // Wellness
      expect(registeredTools).toContain('get_wellness_trends');
      // Activity totals
      expect(registeredTools).toContain('get_activity_totals');
      // Workout management tools
      expect(registeredTools).toContain('create_workout');
      expect(registeredTools).toContain('update_workout');
      expect(registeredTools).toContain('delete_workout');
      expect(registeredTools).toContain('compare_trainerroad_runs');
      expect(registeredTools).toContain('set_workout_intervals');
      expect(registeredTools).toContain('update_activity');
      expect(registeredTools).toContain('add_activity_comment');
      expect(registeredTools).toContain('log_activity');
      expect(registeredTools).toContain('log_wellness');
      expect(registeredTools).not.toContain('update_heat_adaptation_score');
      // Removed tools (folded into get_upcoming_activities via type filter)
      expect(registeredTools).not.toContain('get_upcoming_races');
      expect(registeredTools).toContain('create_calendar_event');
      expect(registeredTools).toContain('update_calendar_event');
      expect(registeredTools).toContain('delete_calendar_event');
      expect(registeredTools).not.toContain('create_annotation');
      expect(registeredTools).not.toContain('regenerate_descriptions');
      expect(registeredTools).not.toContain('update_location');
      expect(registeredTools.length).toBe(32);
    });

    it('should call server.registerTool for each tool', () => {
      const mockServer = {
        registerTool: vi.fn(),
      };

      registry.registerTools(mockServer as any);

      expect(mockServer.registerTool).toHaveBeenCalledTimes(32);
    });

    it('leaves every object in an output schema open to new fields', () => {
      // A client checks results against the schema it fetched when it
      // connected, so a closed object turns the next added field into an error.
      const closed: string[] = [];
      const walk = (node: unknown, path: string) => {
        if (!node || typeof node !== 'object') return;
        const { type, additionalProperties } = node as Record<string, unknown>;
        if (type === 'object' && additionalProperties === false) closed.push(path);
        for (const [key, value] of Object.entries(node)) walk(value, `${path}/${key}`);
      };
      new ToolRegistry({ ...fullConfig, coach: { apiKey: 'coach-key' }, googleWeather: { apiKey: 'k' }, settings: {} as any }).registerTools({
        registerTool: vi.fn((name: string, config: { outputSchema: z.ZodType }) => walk(z.toJSONSchema(config.outputSchema, { io: 'output' }), name)),
      } as any);
      expect(closed).toEqual([]);
    });

    it('skips Whoop-dependent tools when Whoop is not configured', () => {
      const registryNoWhoop = new ToolRegistry({ ...fullConfig, whoop: null });
      const names = collectRegisteredTools(registryNoWhoop);

      expect(names).not.toContain('get_strain_history');
      expect(names).not.toContain('get_recovery_trends');
      // Tools that use Whoop only for optional enrichment stay registered
      expect(names).toContain('get_todays_summary');
      expect(names).toContain('get_todays_activities');
      expect(names).toContain('get_activity_history');
      expect(names.length).toBe(30);
    });

    it('skips TrainerRoad-dependent tools when TrainerRoad is not configured', () => {
      const registryNoTr = new ToolRegistry({ ...fullConfig, trainerroad: null });
      const names = collectRegisteredTools(registryNoTr);

      expect(names).not.toContain('compare_trainerroad_runs');
      // Planning tools that only need Intervals stay registered
      expect(names).toContain('get_upcoming_activities');
      expect(names).toContain('create_workout');
      expect(names.length).toBe(31);
    });

    it('compares TrainerRoad runs without changing anything', () => {
      const annotations = new Map<string, unknown>();
      registry.registerTools({ registerTool: vi.fn((name: string, config: { annotations: unknown }) => annotations.set(name, config.annotations)) } as any);
      expect(annotations.get('compare_trainerroad_runs')).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    });

    it("doesn't offer to sync TrainerRoad runs when TrainerRoad doesn't plan them", () => {
      const names = (sports: ('cycling' | 'running')[]) =>
        collectRegisteredTools(new ToolRegistry({ ...fullConfig, trainerroad: { calendarUrl: 'https://test.com', sports } }));

      expect(names(['cycling'])).not.toContain('compare_trainerroad_runs');
      expect(names(['cycling', 'running'])).toContain('compare_trainerroad_runs');
    });

    it('registers only Intervals-only tools when all optional clients are missing', () => {
      const registryMinimal = new ToolRegistry({
        intervals: fullConfig.intervals,
        whoop: null,
        trainerroad: null,
      });
      const names = collectRegisteredTools(registryMinimal);

      expect(names).not.toContain('get_strain_history');
      expect(names).not.toContain('get_recovery_trends');
      expect(names).not.toContain('compare_trainerroad_runs');
      // 29 - 3 skipped (Whoop x2, TR x1) = 26
      expect(names.length).toBe(29);
    });

    it('should pass config object with title, description, and annotations to each tool', () => {
      const mockServer = {
        registerTool: vi.fn(),
      };

      registry.registerTools(mockServer as any);

      // Check first tool call has correct structure (registerTool uses name, config, handler)
      const [name, config, handler] = mockServer.registerTool.mock.calls[0];
      expect(typeof name).toBe('string');
      expect(typeof config).toBe('object');
      expect(typeof config.title).toBe('string'); // Human-readable title
      expect(typeof config.description).toBe('string');
      expect(config.annotations).toBeDefined();
      expect(typeof handler).toBe('function');

      // Verify all tools have titles
      for (const call of mockServer.registerTool.mock.calls) {
        const [toolName, toolConfig] = call;
        expect(toolConfig.title, `Tool ${toolName} should have a title`).toBeDefined();
        expect(typeof toolConfig.title).toBe('string');
      }
    });
  });
});
