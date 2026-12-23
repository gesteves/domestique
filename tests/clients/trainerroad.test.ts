import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mergeWorkouts } from '../../src/utils/workout-utils.js';
import { TrainerRoadClient } from '../../src/clients/trainerroad.js';
import { categorizeAnnotation } from '../../src/utils/annotation-categorizer.js';
import { classifyRacePriority } from '../../src/utils/race-priority-classifier.js';

vi.mock('../../src/utils/annotation-categorizer.js', () => ({
  categorizeAnnotation: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../src/utils/race-priority-classifier.js', () => ({
  classifyRacePriority: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../src/utils/training-phase-cache.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/training-phase-cache.js')>()),
  TRAINING_PHASE_NAMES: ['Base', 'Build', 'Specialty', 'Recovery Week'],
  loadMarkers: vi.fn().mockResolvedValue([]),
  rememberMarkers: vi.fn().mockResolvedValue(undefined),
  _CACHE_KEY_FOR_TESTING: 'domestique:training-phase-markers:v1',
}));

describe('TrainerRoadClient', () => {
  let client: TrainerRoadClient;
  const mockFetch = vi.fn();

  // Real TrainerRoad calendar format based on actual data
  const mockIcsData = `BEGIN:VCALENDAR
PRODID:-// Trainer Road LLC// Cycling// EN
VERSION:2.0
CALSCALE:GREGORIAN
METHOD:PUBLISH
BEGIN:VEVENT
TRANSP:TRANSPARENT
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
DTSTAMP:20241215T120000Z
UID:workout-1@trainerroad.com
STATUS:CONFIRMED
SUMMARY:2:00 - Gibbs
DESCRIPTION:TSS 81, IF 0.64, kJ(Cal) 1263.  Description: Gibbs consists of 2 hours of aerobic Endurance riding spent between 60-70% FTP.
END:VEVENT
BEGIN:VEVENT
TRANSP:TRANSPARENT
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
DTSTAMP:20241215T120000Z
UID:workout-2@trainerroad.com
STATUS:CONFIRMED
SUMMARY:1:30 - Heng Shan
DESCRIPTION:TSS 119, IF 0.89, kJ(Cal) 1186.  Description: Heng Shan consists of 4 sets of short efforts lasting between 1-4 minutes at 96-117% FTP with very short, 30-second recoveries between intervals.
END:VEVENT
BEGIN:VEVENT
TRANSP:TRANSPARENT
DTSTART;VALUE=DATE:20241220
DTEND;VALUE=DATE:20241221
DTSTAMP:20241215T120000Z
UID:workout-3@trainerroad.com
STATUS:CONFIRMED
SUMMARY:1:00 - Denali
DESCRIPTION:TSS 77, IF 0.88, kJ(Cal) 723.  Description: Denali is 4x6-minute intervals at 105-109% FTP with 6-minute recoveries following each interval.
END:VEVENT
END:VCALENDAR`;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-12-15T12:00:00Z'));

    client = new TrainerRoadClient({
      calendarUrl: 'https://www.trainerroad.com/calendar/ical/test-token',
    });
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    mockFetch.mockReset();
  });

  describe('with only some sports planned in TrainerRoad', () => {
    const event = (uid: string, summary: string, description = '') =>
      `BEGIN:VEVENT\nDTSTART;VALUE=DATE:20241216\nDTEND;VALUE=DATE:20241217\nUID:${uid}\nSUMMARY:${summary}\nDESCRIPTION:${description}\nEND:VEVENT\n`;
    const feed =
      'BEGIN:VCALENDAR\nVERSION:2.0\n' +
      event('ride', '2:00 - Gibbs', 'TSS 86') +
      event('run', '0:30 - Brick Run', '10min Easy') +
      event('swim', '1:00 - Base Intervals', '400m Easy Warm-Up') +
      event('race', 'Escape from Alcatraz') +
      event('leg1', '0:45 - Escape from Alcatraz') +
      event('leg2', '1:00 - Escape from Alcatraz') +
      event('leg3', '1:10 - Escape from Alcatraz') +
      'END:VCALENDAR';
    const cyclingOnly = () => new TrainerRoadClient({ calendarUrl: 'https://www.trainerroad.com/ical', sports: ['cycling'] });

    beforeEach(() => {
      mockFetch.mockImplementation(async () => new Response(feed));
    });

    it('leaves out planned workouts in the other sports, but not races', async () => {
      const tr = cyclingOnly();
      expect((await tr.getPlannedWorkouts('2024-12-16', '2024-12-16')).map((w) => w.name)).toEqual(['Gibbs']);
      expect((await tr.getRaces('2024-12-16', '2024-12-16')).map((r) => r.name)).toEqual(['Escape from Alcatraz']);
      expect(await tr.getAnnotations('2024-12-16', '2024-12-16')).toEqual([]);
    });

    it("still knows a left-out run is in the feed, so its synced copy isn't an orphan", async () => {
      const tr = cyclingOnly();
      expect(await tr.getEventIds()).toContain('run');
      expect(await tr.getWorkoutName('run')).toBeUndefined();
      expect(await tr.getWorkoutName('ride')).toBe('Gibbs');
    });

    it("keeps the load of a run planned in Intervals.icu with the same name", async () => {
      const mine = { id: '1', name: 'Brick Run', scheduled_for: '2024-12-16T00:00:00Z', sport: 'Running' as const, expected_tss: 21, source: 'intervals.icu' as const };
      const merge = async (tr: TrainerRoadClient) =>
        mergeWorkouts(await tr.getPlannedWorkouts('2024-12-16', '2024-12-16'), [mine]).find((w) => w.name === 'Brick Run');

      expect(await merge(client)).toMatchObject({ source: 'trainerroad', expected_tss: undefined });
      expect(await merge(cyclingOnly())).toEqual(mine);
    });
  });

  describe('getPlannedWorkouts', () => {
    it('should fetch and parse iCal data', async () => {
      mockFetch.mockResolvedValueOnce(new Response(mockIcsData));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-20');

      expect(result).toHaveLength(3);
      expect(result[0].name).toBe('Gibbs');
      expect(result[0].source).toBe('trainerroad');
    });

    it('should trim trailing whitespace from the SUMMARY name', async () => {
      // TrainerRoad iCal SUMMARY values can carry a trailing space, e.g.
      // "2:00 - Tortoise Shell ". Left intact it breaks `activity.name`
      // `includes(planned.name)` matching (e.g. race-leg detection).
      // Trailing space built explicitly so editors/linters can't silently strip it.
      const summaryLine = `SUMMARY:2:00 - Tortoise Shell${' '}`;
      const icsWithTrailingSpace = [
        'BEGIN:VCALENDAR',
        'PRODID:-// Trainer Road LLC// Cycling// EN',
        'VERSION:2.0',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'BEGIN:VEVENT',
        'TRANSP:TRANSPARENT',
        'DTSTART;VALUE=DATE:20241216',
        'DTEND;VALUE=DATE:20241217',
        'DTSTAMP:20241215T120000Z',
        'UID:workout-ts@trainerroad.com',
        'STATUS:CONFIRMED',
        summaryLine,
        'DESCRIPTION:TSS 86, IF 0.66, kJ(Cal) 1332.  Description: Aerobic endurance.',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      mockFetch.mockResolvedValueOnce(new Response(icsWithTrailingSpace));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Tortoise Shell');
      expect('Zwift - TrainerRoad: Tortoise Shell'.includes(result[0].name)).toBe(true);
    });

    it('should parse TSS from description', async () => {
      mockFetch.mockResolvedValueOnce(new Response(mockIcsData));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].expected_tss).toBe(81);
    });

    it('should parse IF from description', async () => {
      mockFetch.mockResolvedValueOnce(new Response(mockIcsData));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].expected_if).toBe(0.64);
    });

    it('should filter events by date range', async () => {
      mockFetch.mockResolvedValueOnce(new Response(mockIcsData));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-17');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Gibbs');
    });

    it('reads the feed once for reads within 30 seconds, then fetches it again', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        mockFetch.mockImplementation(async () => new Response(mockIcsData));

        // Reads made together, as one tool call makes them, share one fetch.
        await Promise.all([client.getPlannedWorkouts('2024-12-16', '2024-12-20'), client.getUpcomingRaces('UTC')]);
        await client.getPlannedWorkouts('2024-12-16', '2024-12-20');
        expect(mockFetch).toHaveBeenCalledTimes(1);

        vi.setSystemTime(Date.now() + 31_000);
        await client.getPlannedWorkouts('2024-12-16', '2024-12-20');
        expect(mockFetch).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("doesn't keep a failed fetch", async () => {
      mockFetch.mockResolvedValueOnce(new Response('', { status: 404 }));
      await expect(client.getPlannedWorkouts('2024-12-16', '2024-12-20')).rejects.toThrow();

      mockFetch.mockImplementation(async () => new Response(mockIcsData));
      await expect(client.getPlannedWorkouts('2024-12-16', '2024-12-20')).resolves.toBeDefined();
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('should throw error on fetch failure', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      });

      await expect(client.getPlannedWorkouts('2024-12-16', '2024-12-20'))
        .rejects.toThrow("I couldn't find the TrainerRoad calendar");
    });

    it('should handle empty calendar', async () => {
      const emptyIcs = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//TrainerRoad//Calendar//EN
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(emptyIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-20');

      expect(result).toHaveLength(0);
    });
  });

  describe('getWorkoutName', () => {
    it("gives a workout's name as the plan lists it, whatever its date, and nothing for an unknown UID", async () => {
      mockFetch.mockResolvedValueOnce(new Response(mockIcsData));

      expect(await client.getWorkoutName('workout-2@trainerroad.com')).toBe('Heng Shan');
      expect(await client.getWorkoutName('gone@trainerroad.com')).toBeUndefined();
    });
  });

  describe('getUpcomingWorkouts', () => {
    it('should return workouts for next N days', async () => {
      mockFetch.mockResolvedValueOnce(new Response(mockIcsData));

      const result = await client.getUpcomingWorkouts(7);

      expect(result.length).toBeGreaterThan(0);
      result.forEach((workout) => {
        const workoutDate = new Date(workout.scheduled_for);
        const now = new Date('2024-12-15T12:00:00Z');
        const daysFromNow = (workoutDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
        expect(daysFromNow).toBeLessThanOrEqual(7);
      });
    });
  });

  describe('sport detection', () => {
    it('should detect Bike sport by default', async () => {
      mockFetch.mockResolvedValueOnce(new Response(mockIcsData));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].sport).toBe('Cycling');
    });

    it('should detect Run sport from workout name', async () => {
      const runIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:run@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:0:45 - Easy Run
DESCRIPTION:TSS 30, IF 0.65.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(runIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].sport).toBe('Running');
    });

    it('should detect Swim sport from workout name', async () => {
      const swimIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:swim@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:0:30 - Endurance Swim
DESCRIPTION:TSS 40, IF 0.70.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(swimIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].sport).toBe('Swimming');
    });

    it('should not match sport keywords that are substrings of workout names', async () => {
      const garrowbyIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:garrowby@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:2:00 - Garrowby +7
DESCRIPTION:TSS 128, IF 0.80, kJ(Cal) 1503. Garrowby +7 is a 4x18-minute segmented Sweet Spot workout.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(garrowbyIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      // "Garrowby" contains "row" but should NOT be classified as Rowing
      expect(result[0].sport).toBe('Cycling');
      expect(result[0].name).toBe('Garrowby +7');
    });

    it('should detect Rowing sport when "row" is a standalone word', async () => {
      const rowIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:row@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:0:30 - Easy Row
DESCRIPTION:Easy rowing session.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(rowIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].sport).toBe('Rowing');
    });

    it('should not match "run" as a substring in workout names', async () => {
      const brunIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:brun@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:1:30 - Brundage +2
DESCRIPTION:TSS 95, IF 0.75. Brundage +2 is a steady endurance ride.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(brunIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      // "Brundage" contains "run" but should NOT be classified as Running
      expect(result[0].sport).toBe('Cycling');
    });

    // Names and descriptions as TrainerRoad's feed has them.
    it.each([
      ['1:02 - Base + VO2max Intervals', '400m Easy Warm-Up (RPE 4) 12x25m Bilateral Breathing Drills w/ 10s rest', 'Swimming'],
      ['1:00 - Continuous Base', '300m Easy Warm-Up (RPE 4) 2400m Easy-Moderate (RPE5) 300m Easy Cool-Down (RPE 4)', 'Swimming'],
      ['0:50 - Time Trial', '250m Easy Warm-Up (RPE 4) 1931m (1.2 mile) Hard (RPE8) 250m Easy Cool-Down (RPE 4)', 'Swimming'],
      ['1:00 - Base Intervals', 'Description: 350m Easy Warm-Up (RPE 4) 7x200m Easy-Moderate (RPE5) w/ 10s rest', 'Swimming'],
      ['1:00 - Time Trial', 'TSS 75. 400m of climbing', 'Cycling'],
      ['1:00 - TrainerRoad Workout', 'TSS 75. TrainerRoad Workout', 'Cycling'],
      ['1:00 - Tempo Intervals', '10min Easy RPE4 (Endurance) pace to warm up', 'Cycling'],
      ['1:00 - Mystery', undefined, 'Cycling'],
      ['0:50 - Brick Run', '50min at an Easy RPE4 (Endurance) pace. Familiarize yourself with running off the bike.', 'Running'],
      ['0:45 - Track Run', '400m Easy Warm-Up 8x400m Hard', 'Running'],
    ])('detects the sport of "%s" described as "%s"', async (summary, description, sport) => {
      const ics = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:w1@trainerroad.com',
        'DTSTART;VALUE=DATE:20241216', 'DTEND;VALUE=DATE:20241217', `SUMMARY:${summary}`,
        ...(description ? [`DESCRIPTION:${description}`] : []),
        'END:VEVENT', 'END:VCALENDAR',
      ].join('\r\n');
      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');
      expect(result.map((w) => w.sport)).toEqual([sport]);
    });

    it('should detect Swim sport for "Endless Pool" workouts', async () => {
      const endlessPoolIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:endless-pool@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:0:30 - Endless Pool
DESCRIPTION:Endless Pool
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(endlessPoolIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].sport).toBe('Swimming');
      expect(result[0].name).toBe('Endless Pool');
    });

    it('should detect Swim sport for "Endless Pool" workouts case-insensitively', async () => {
      const endlessPoolIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:endless-pool-case@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:0:45 - ENDLESS POOL Session
DESCRIPTION:Some unrelated description
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(endlessPoolIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].sport).toBe('Swimming');
    });

    it('should not match "Endless Pool" from description alone', async () => {
      const descriptionOnlyIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:endless-pool-desc@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:1:30 - Brundage +2
DESCRIPTION:TSS 95, IF 0.75. Workout to do in the Endless Pool sometime.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(descriptionOnlyIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      // "Endless Pool" appears only in description, not in name → should remain Cycling
      expect(result[0].sport).toBe('Cycling');
    });
  });

  describe('duration formatting', () => {
    it('should format short durations as minutes', async () => {
      const shortIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:short@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:0:45 - Short Workout
DESCRIPTION:TSS 30, IF 0.60.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(shortIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].expected_duration).toBe('0:45:00');
      expect(result[0].name).toBe('Short Workout');
    });

    it('should format long durations as hours:minutes:seconds', async () => {
      const longIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:long@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:2:30 - Apikuni
DESCRIPTION:TSS 93, IF 0.61, kJ(Cal) 1544.  Description: Apikuni is 2.5 hours of aerobic Endurance riding.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(longIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].expected_duration).toBe('2:30:00');
      expect(result[0].name).toBe('Apikuni');
    });

    it('should strip duration from name for runs too', async () => {
      const runIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:run@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:1:00 - Easy Run
DESCRIPTION:TSS 40, IF 0.65.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(runIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].sport).toBe('Running');
      expect(result[0].expected_duration).toBe('1:00:00');
      expect(result[0].name).toBe('Easy Run');
    });

    it('should parse duration from workout name for all-day events', async () => {
      mockFetch.mockResolvedValueOnce(new Response(mockIcsData));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      // Duration parsed from "2:00 - Gibbs" workout name
      expect(result[0].expected_duration).toBe('2:00:00');
      expect(result[0].name).toBe('Gibbs');
    });

    it('should ignore all-day event durations for non-workout events', async () => {
      // Real example: annotations like "Boise" or plan names like "Off-Season - Increasing FTP"
      // These don't have duration prefixes, so they should be filtered out
      const annotationIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:annotation@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241219
SUMMARY:Boise
DESCRIPTION: Description: Boise
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(annotationIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      // Annotations without duration prefixes should be filtered out
      expect(result).toHaveLength(0);
    });
  });

  describe('source detection', () => {
    it('should detect Zwift source from workout name', async () => {
      const zwiftIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:zwift@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:1:00 - Zwift Race
DESCRIPTION:TSS 80, IF 0.90.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(zwiftIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].source).toBe('zwift');
    });

    it('should detect Zwift source from description', async () => {
      const zwiftIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:zwift@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:1:00 - Group Ride
DESCRIPTION:TSS 60, IF 0.70. Join the Zwift group ride!
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(zwiftIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].source).toBe('zwift');
    });

    it('should detect Zwift source case-insensitively', async () => {
      const zwiftIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:zwift@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:1:00 - ZWIFT Event
DESCRIPTION:TSS 75, IF 0.85.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(zwiftIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].source).toBe('zwift');
    });

    it('should default to trainerroad source for regular workouts', async () => {
      mockFetch.mockResolvedValueOnce(new Response(mockIcsData));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result[0].source).toBe('trainerroad');
    });
  });

  describe('date formatting', () => {
    it('should output full datetime for DATE events (shown as midnight in user timezone)', async () => {
      // Events with VALUE=DATE represent all-day events without a specific time
      // These are now shown as midnight in the user's timezone
      const dateOnlyIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:date-only@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:1:00 - Bald
DESCRIPTION:TSS 44, IF 0.66.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(dateOnlyIcs));

      // Pass a timezone to get consistent output
      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16', 'America/Los_Angeles');

      // Should output full datetime in user's timezone (midnight shows as 00:00:00)
      expect(result[0].scheduled_for).toMatch(/^2024-12-16T00:00:00[+-]\d{2}:\d{2}$/);
    });

    it('should output full ISO datetime for DATE-TIME events (specific time set)', async () => {
      // Events with VALUE=DATE-TIME represent events with a specific start time
      const dateTimeIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:date-time@trainerroad.com
DTSTART;VALUE=DATE-TIME:20241216T160000Z
DTEND;VALUE=DATE-TIME:20241216T173000Z
SUMMARY:1:30 - Eric Min's Festive 500 Christmas Ride
DESCRIPTION:TSS 51. Description: Holiday Spirit.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(dateTimeIcs));

      // Pass a timezone to get consistent output (16:00 UTC = 08:00 PST)
      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16', 'America/Los_Angeles');

      // Should output full ISO datetime in user's timezone
      expect(result[0].scheduled_for).toMatch(/^2024-12-16T08:00:00[+-]\d{2}:\d{2}$/);
    });

    it('should handle mixed DATE and DATE-TIME events correctly', async () => {
      const mixedIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:date-time@trainerroad.com
DTSTART;VALUE=DATE-TIME:20241216T160000Z
DTEND;VALUE=DATE-TIME:20241216T173000Z
SUMMARY:1:30 - Zwift Group Ride
DESCRIPTION:TSS 51.
END:VEVENT
BEGIN:VEVENT
UID:date-only@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:1:00 - Bald
DESCRIPTION:TSS 44.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(mixedIcs));

      // Pass a timezone to get consistent output
      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16', 'America/Los_Angeles');

      expect(result).toHaveLength(2);

      // Find each workout by name
      const zwiftRide = result.find((w) => w.name === 'Zwift Group Ride');
      const baldWorkout = result.find((w) => w.name === 'Bald');

      // DATE-TIME event should have full ISO datetime in user's timezone (16:00 UTC = 08:00 PST)
      expect(zwiftRide?.scheduled_for).toMatch(/^2024-12-16T08:00:00[+-]\d{2}:\d{2}$/);

      // DATE event should have full datetime at midnight in user's timezone
      expect(baldWorkout?.scheduled_for).toMatch(/^2024-12-16T00:00:00[+-]\d{2}:\d{2}$/);
    });
  });

  describe('description parsing', () => {
    it('should parse real TrainerRoad description format', async () => {
      // Real format: "TSS 81, IF 0.64, kJ(Cal) 1263.  Description: ..."
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:test@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:2:00 - Gibbs
DESCRIPTION:TSS 81, IF 0.64, kJ(Cal) 1263.  Description: Gibbs consists of 2 hours of aerobic Endurance riding spent between 60-70% FTP.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');
      expect(result[0].expected_tss).toBe(81);
      expect(result[0].expected_if).toBe(0.64);
    });

    it('should handle various TSS formats', async () => {
      const variations = [
        { desc: 'TSS: 75', expected: 75 },
        { desc: 'TSS 80', expected: 80 },
        { desc: 'tss: 65.5', expected: 65.5 },
      ];

      for (const { desc, expected } of variations) {
        const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:test@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:1:00 - Test Workout
DESCRIPTION:${desc}
END:VEVENT
END:VCALENDAR`;

        mockFetch.mockResolvedValueOnce(new Response(ics));

        // A new client for each feed: a client reuses the feed it just read.
        const fresh = new TrainerRoadClient({ calendarUrl: 'https://www.trainerroad.com/app/calendar/ical/abc' });
        const result = await fresh.getPlannedWorkouts('2024-12-16', '2024-12-16');
        expect(result[0].expected_tss).toBe(expected);
      }
    });

    it('should handle various IF formats', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:test@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:1:00 - Test Workout
DESCRIPTION:Intensity Factor: 85%
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');
      expect(result[0].expected_if).toBe(0.85);
    });
  });

  describe('DATE-TIME workout detection', () => {
    it('should detect DATE-TIME events with reasonable duration as workouts', async () => {
      // Event with 2 hour duration (120 minutes) - should be a workout
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:datetime-workout@trainerroad.com
DTSTART;VALUE=DATE-TIME:20241216T160000Z
DTEND;VALUE=DATE-TIME:20241216T180000Z
SUMMARY:Klammspitze
DESCRIPTION:TSS 81, IF 0.64.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16', 'America/Los_Angeles');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Klammspitze');
      expect(result[0].expected_duration).toBe('2:00:00');
    });

    it('should reject DATE-TIME events with duration >= 1440 minutes as non-workouts', async () => {
      // Event with 24 hour duration (1440 minutes) - should NOT be a workout
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:allday-datetime@trainerroad.com
DTSTART;VALUE=DATE-TIME:20241216T000000Z
DTEND;VALUE=DATE-TIME:20241217T000000Z
SUMMARY:Rest Day Note
DESCRIPTION:Take it easy today.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16', 'America/Los_Angeles');

      expect(result).toHaveLength(0);
    });

    it('should parse duration from event start/end times for DATE-TIME events', async () => {
      // 90 minute workout
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:duration-test@trainerroad.com
DTSTART;VALUE=DATE-TIME:20241216T180000Z
DTEND;VALUE=DATE-TIME:20241216T193000Z
SUMMARY:Morning Ride
DESCRIPTION:TSS 60.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16', 'America/Los_Angeles');

      expect(result).toHaveLength(1);
      expect(result[0].expected_duration).toBe('1:30:00');
    });
  });

  describe('race event exclusion', () => {
    it('should exclude race legs when a race event exists with same name', async () => {
      // Simulates triathlon race: main event "Escape from Alcatraz" + legs with duration prefixes
      const raceIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:race-event@trainerroad.com
DTSTART;VALUE=DATE:20260607
DTEND;VALUE=DATE:20260608
SUMMARY:Escape from Alcatraz
DESCRIPTION:Escape from Alcatraz Triathlon
END:VEVENT
BEGIN:VEVENT
UID:swim-leg@trainerroad.com
DTSTART;VALUE=DATE:20260607
DTEND;VALUE=DATE:20260608
SUMMARY:0:45 - Escape from Alcatraz
DESCRIPTION:Swim leg
END:VEVENT
BEGIN:VEVENT
UID:bike-leg@trainerroad.com
DTSTART;VALUE=DATE:20260607
DTEND;VALUE=DATE:20260608
SUMMARY:1:00 - Escape from Alcatraz
DESCRIPTION:Bike leg
END:VEVENT
BEGIN:VEVENT
UID:run-leg@trainerroad.com
DTSTART;VALUE=DATE:20260607
DTEND;VALUE=DATE:20260608
SUMMARY:1:10 - Escape from Alcatraz
DESCRIPTION:Run leg
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(raceIcs));

      const result = await client.getPlannedWorkouts('2026-06-07', '2026-06-07');

      // All legs should be excluded because the race event exists
      expect(result).toHaveLength(0);
    });

    it('should include workouts with duration when no matching race event exists', async () => {
      // Normal workouts should still work
      const workoutIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:workout@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:2:00 - Gibbs
DESCRIPTION:TSS 81, IF 0.64.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(workoutIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Gibbs');
    });

    it('should handle partial name matches correctly (only exact matches excluded)', async () => {
      // "Escape from Alcatraz 2026" is NOT the same as "Escape from Alcatraz"
      const partialMatchIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:race-event@trainerroad.com
DTSTART;VALUE=DATE:20260607
DTEND;VALUE=DATE:20260608
SUMMARY:Escape from Alcatraz 2026
DESCRIPTION:Race annotation
END:VEVENT
BEGIN:VEVENT
UID:swim-leg@trainerroad.com
DTSTART;VALUE=DATE:20260607
DTEND;VALUE=DATE:20260608
SUMMARY:0:45 - Escape from Alcatraz
DESCRIPTION:Swim leg
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(partialMatchIcs));

      const result = await client.getPlannedWorkouts('2026-06-07', '2026-06-07');

      // Swim leg should be included because the race event name doesn't exactly match
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Escape from Alcatraz');
    });

    it('should not affect DATE-TIME workout detection', async () => {
      // DATE-TIME events use different detection logic (duration-based)
      const mixedIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:race-event@trainerroad.com
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:Morning Workout
DESCRIPTION:Race annotation
END:VEVENT
BEGIN:VEVENT
UID:datetime-workout@trainerroad.com
DTSTART;VALUE=DATE-TIME:20241216T160000Z
DTEND;VALUE=DATE-TIME:20241216T180000Z
SUMMARY:Morning Workout
DESCRIPTION:TSS 81.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(mixedIcs));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16', 'America/Los_Angeles');

      // DATE-TIME event should still be included (uses different detection logic)
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Morning Workout');
    });

    it('should handle race on different day than workouts', async () => {
      // Race on day 2, workout on day 1 - workout should still be included
      const differentDayIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:race-event@trainerroad.com
DTSTART;VALUE=DATE:20260608
DTEND;VALUE=DATE:20260609
SUMMARY:Escape from Alcatraz
DESCRIPTION:Race day
END:VEVENT
BEGIN:VEVENT
UID:workout@trainerroad.com
DTSTART;VALUE=DATE:20260607
DTEND;VALUE=DATE:20260608
SUMMARY:0:45 - Escape from Alcatraz
DESCRIPTION:Warmup workout
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(differentDayIcs));

      // Query only June 7 - should include the workout
      const result = await client.getPlannedWorkouts('2026-06-07', '2026-06-07');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Escape from Alcatraz');
    });
  });

  describe('sport detection with TSS', () => {
    it('should detect cycling when description starts with TSS', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:tss-cycling@trainerroad.com
DTSTART;VALUE=DATE-TIME:20241216T180000Z
DTEND;VALUE=DATE-TIME:20241216T200000Z
SUMMARY:Klammspitze
DESCRIPTION:TSS 81, IF 0.64. A great endurance workout.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16', 'America/Los_Angeles');

      expect(result).toHaveLength(1);
      expect(result[0].sport).toBe('Cycling');
    });

    it('should still detect running from name even with TSS in description', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:run-with-tss@trainerroad.com
DTSTART;VALUE=DATE-TIME:20241216T180000Z
DTEND;VALUE=DATE-TIME:20241216T190000Z
SUMMARY:Morning Run
DESCRIPTION:TSS 40. Easy pace.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getPlannedWorkouts('2024-12-16', '2024-12-16', 'America/Los_Angeles');

      expect(result).toHaveLength(1);
      expect(result[0].sport).toBe('Running');
    });
  });

  describe('getRaces', () => {
    it('gives the races in a range, past ones included', async () => {
      const race = (uid: string, start: string, end: string, name: string) => `BEGIN:VEVENT
UID:${uid}
DTSTART;VALUE=DATE:${start}
DTEND;VALUE=DATE:${end}
SUMMARY:${name}
END:VEVENT
BEGIN:VEVENT
UID:${uid}-leg
DTSTART;VALUE=DATE:${start}
DTEND;VALUE=DATE:${end}
SUMMARY:0:30 - ${name}
END:VEVENT`;
      // Today is 2024-12-15.
      mockFetch.mockResolvedValueOnce(
        new Response(`BEGIN:VCALENDAR
VERSION:2.0
${race('before', '20241130', '20241201', 'Before Tri')}
${race('past', '20241201', '20241202', 'Past Tri')}
${race('last', '20241231', '20250101', 'New Year Tri')}
${race('after', '20250101', '20250102', 'After Tri')}
END:VCALENDAR`)
      );

      const names = (races: Array<{ name: string }>) => races.map((r) => r.name);
      expect(names(await client.getRaces('2024-12-01', '2024-12-31', 'America/Denver'))).toEqual(['Past Tri', 'New Year Tri']);
      expect(names(await client.getUpcomingRaces('America/Denver'))).toEqual(['New Year Tri', 'After Tri']);
    });
  });

  describe('getUpcomingRaces', () => {
    it('should detect a race when there is an all-day event with matching workout legs', async () => {
      // Mock current date to 2024-12-15
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-12-15T10:00:00Z'));

      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:race-event
DTSTART;VALUE=DATE:20261207
DTEND;VALUE=DATE:20261208
SUMMARY:Escape from Alcatraz
DESCRIPTION:Race day!
END:VEVENT
BEGIN:VEVENT
UID:swim-leg
DTSTART;VALUE=DATE:20261207
DTEND;VALUE=DATE:20261208
SUMMARY:0:30 - Escape from Alcatraz
DESCRIPTION:Swim leg
END:VEVENT
BEGIN:VEVENT
UID:bike-leg
DTSTART;VALUE=DATE:20261207
DTEND;VALUE=DATE:20261208
SUMMARY:1:10 - Escape from Alcatraz
DESCRIPTION:Bike leg
END:VEVENT
BEGIN:VEVENT
UID:run-leg
DTSTART;VALUE=DATE:20261207
DTEND;VALUE=DATE:20261208
SUMMARY:0:50 - Escape from Alcatraz
DESCRIPTION:Run leg
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getUpcomingRaces('America/Los_Angeles');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Escape from Alcatraz');
      expect(result[0].description).toBe('Race day!');
      expect(result[0].sport).toBe('Triathlon');
      expect(result[0].scheduled_for).toBe('2026-12-07T00:00:00-08:00');

      vi.useRealTimers();
    });

    it('should return empty array when there are no races', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-12-15T10:00:00Z'));

      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:workout1
DTSTART;VALUE=DATE-TIME:20241216T090000Z
DTEND;VALUE=DATE-TIME:20241216T100000Z
SUMMARY:Sweet Spot Intervals
DESCRIPTION:TSS 75. Power workout.
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getUpcomingRaces('America/Los_Angeles');

      expect(result).toHaveLength(0);

      vi.useRealTimers();
    });

    it('should not detect a race when all-day event has no matching workout legs', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-12-15T10:00:00Z'));

      // All-day event without matching workout legs (different name)
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:event1
DTSTART;VALUE=DATE:20241216
DTEND;VALUE=DATE:20241217
SUMMARY:Race Day Off
DESCRIPTION:Day off for race prep
END:VEVENT
BEGIN:VEVENT
UID:workout1
DTSTART;VALUE=DATE-TIME:20241216T090000Z
DTEND;VALUE=DATE-TIME:20241216T100000Z
SUMMARY:0:30 - Different Workout
DESCRIPTION:Not related
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getUpcomingRaces('America/Los_Angeles');

      expect(result).toHaveLength(0);

      vi.useRealTimers();
    });

    it('should not include past races', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-12-15T10:00:00Z'));

      // Race in the past (December 10)
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:past-race
DTSTART;VALUE=DATE:20241210
DTEND;VALUE=DATE:20241211
SUMMARY:Past Triathlon
DESCRIPTION:Already happened
END:VEVENT
BEGIN:VEVENT
UID:past-swim
DTSTART;VALUE=DATE-TIME:20241210T080000Z
DTEND;VALUE=DATE-TIME:20241210T083000Z
SUMMARY:0:30 - Past Triathlon
DESCRIPTION:Swim
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getUpcomingRaces('America/Los_Angeles');

      expect(result).toHaveLength(0);

      vi.useRealTimers();
    });

    it('should include races happening today', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-12-15T10:00:00Z'));

      // Race today (December 15) - legs are DATE events with duration prefix
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:today-race
DTSTART;VALUE=DATE:20241215
DTEND;VALUE=DATE:20241216
SUMMARY:Today Triathlon
DESCRIPTION:Race day today!
END:VEVENT
BEGIN:VEVENT
UID:today-swim
DTSTART;VALUE=DATE:20241215
DTEND;VALUE=DATE:20241216
SUMMARY:0:30 - Today Triathlon
DESCRIPTION:Swim leg
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getUpcomingRaces('America/Los_Angeles');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Today Triathlon');

      vi.useRealTimers();
    });

    it('should handle race without description', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-12-15T10:00:00Z'));

      // Legs are DATE events with duration prefix
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:race-no-desc
DTSTART;VALUE=DATE:20241220
DTEND;VALUE=DATE:20241221
SUMMARY:Triathlon XYZ
END:VEVENT
BEGIN:VEVENT
UID:swim-leg
DTSTART;VALUE=DATE:20241220
DTEND;VALUE=DATE:20241221
SUMMARY:0:30 - Triathlon XYZ
DESCRIPTION:Swim
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getUpcomingRaces('America/Los_Angeles');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Triathlon XYZ');
      expect(result[0].description).toBeUndefined();

      vi.useRealTimers();
    });

    it('should also detect race legs as DATE-TIME events and use earliest start time', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-12-15T10:00:00Z'));

      // Race legs as DATE-TIME events (no duration prefix in name)
      // Swim at 8am, Bike at 9am, Run at 11am - should use 8am (earliest)
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:race-event
DTSTART;VALUE=DATE:20241220
DTEND;VALUE=DATE:20241221
SUMMARY:Date Time Race
DESCRIPTION:A race with DATE-TIME legs
END:VEVENT
BEGIN:VEVENT
UID:bike-leg
DTSTART;VALUE=DATE-TIME:20241220T170000Z
DTEND;VALUE=DATE-TIME:20241220T180000Z
SUMMARY:Date Time Race
DESCRIPTION:Bike leg
END:VEVENT
BEGIN:VEVENT
UID:swim-leg
DTSTART;VALUE=DATE-TIME:20241220T160000Z
DTEND;VALUE=DATE-TIME:20241220T163000Z
SUMMARY:Date Time Race
DESCRIPTION:Swim leg
END:VEVENT
BEGIN:VEVENT
UID:run-leg
DTSTART;VALUE=DATE-TIME:20241220T190000Z
DTEND;VALUE=DATE-TIME:20241220T200000Z
SUMMARY:Date Time Race
DESCRIPTION:Run leg
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getUpcomingRaces('America/Los_Angeles');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Date Time Race');
      // 16:00 UTC = 08:00 PST (earliest leg start)
      expect(result[0].scheduled_for).toBe('2024-12-20T08:00:00-08:00');

      vi.useRealTimers();
    });

    it('attaches a priority returned by classifyRacePriority', async () => {
      vi.mocked(classifyRacePriority).mockResolvedValueOnce('A');
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:tri-umbrella
DTSTART;VALUE=DATE:20260620
DTEND;VALUE=DATE:20260621
SUMMARY:Boulder 70.3
DESCRIPTION:A race
END:VEVENT
BEGIN:VEVENT
UID:tri-leg-1
DTSTART;VALUE=DATE:20260620
DTEND;VALUE=DATE:20260621
SUMMARY:0:35 - Boulder 70.3
END:VEVENT
END:VCALENDAR`;
      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getUpcomingRaces();

      expect(result).toHaveLength(1);
      expect(result[0].priority).toBe('A');
      expect(classifyRacePriority).toHaveBeenCalledWith({
        name: 'Boulder 70.3',
        description: 'A race',
      });
    });

    it('omits priority entirely when classifyRacePriority returns null (no hallucinated default)', async () => {
      vi.mocked(classifyRacePriority).mockResolvedValueOnce(null);
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:tri-umbrella-2
DTSTART;VALUE=DATE:20260620
DTEND;VALUE=DATE:20260621
SUMMARY:Mystery Tri
DESCRIPTION:fun event
END:VEVENT
BEGIN:VEVENT
UID:tri-leg-2
DTSTART;VALUE=DATE:20260620
DTEND;VALUE=DATE:20260621
SUMMARY:0:35 - Mystery Tri
END:VEVENT
END:VCALENDAR`;
      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getUpcomingRaces();

      expect(result).toHaveLength(1);
      expect('priority' in result[0]).toBe(false);
      expect(JSON.stringify(result[0])).not.toContain('"priority"');
    });
  });

  describe('getAnnotations', () => {
    it('returns single-day all-day events without duration prefix as Note annotations', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:vacation-day@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:Day off
DESCRIPTION:Description: Resting today
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getAnnotations('2024-12-16', '2024-12-20');

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        id: 'vacation-day@trainerroad.com',
        category: 'Note',
        name: 'Day off',
        description: 'Resting today',
        start_date: '2024-12-18',
        end_date: undefined,
      });
    });

    it('includes a multi-day all-day event whose start_date is before the range but overlaps it', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:vacation@trainerroad.com
DTSTART;VALUE=DATE:20241210
DTEND;VALUE=DATE:20241220
SUMMARY:Beach trip
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getAnnotations('2024-12-16', '2024-12-25');

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: 'vacation@trainerroad.com',
        category: 'Note',
        name: 'Beach trip',
        // DTEND is exclusive, so the inclusive last day is the day before.
        start_date: '2024-12-10',
        end_date: '2024-12-19',
      });
    });

    it('excludes a multi-day all-day event that ended before the range', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:past-vacation@trainerroad.com
DTSTART;VALUE=DATE:20241201
DTEND;VALUE=DATE:20241210
SUMMARY:Past trip
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getAnnotations('2024-12-16', '2024-12-20');

      expect(result).toHaveLength(0);
    });

    it('excludes a multi-day all-day event that starts after the range', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:future-vacation@trainerroad.com
DTSTART;VALUE=DATE:20250101
DTEND;VALUE=DATE:20250110
SUMMARY:Future trip
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getAnnotations('2024-12-16', '2024-12-20');

      expect(result).toHaveLength(0);
    });

    it('excludes race umbrellas (DATE event without duration prefix that has matching duration-prefixed legs on the same day)', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:race-umbrella@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:Escape from Alcatraz
DESCRIPTION:Triathlon
END:VEVENT
BEGIN:VEVENT
UID:race-leg-1@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:0:45 - Escape from Alcatraz
DESCRIPTION:Swim leg
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getAnnotations('2024-12-16', '2024-12-20');

      expect(result).toHaveLength(0);
    });

    it('excludes ordinary workouts (DATE-TIME events with normal duration)', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:workout@trainerroad.com
DTSTART;VALUE=DATE-TIME:20241218T090000Z
DTEND;VALUE=DATE-TIME:20241218T100000Z
SUMMARY:Easy spin
DESCRIPTION:60 min
END:VEVENT
BEGIN:VEVENT
UID:date-workout@trainerroad.com
DTSTART;VALUE=DATE:20241219
DTEND;VALUE=DATE:20241220
SUMMARY:1:00 - Recovery ride
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getAnnotations('2024-12-16', '2024-12-20');

      expect(result).toHaveLength(0);
    });

    it('treats DATE-TIME events spanning >= 24 hours as annotations', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:multi-day-event@trainerroad.com
DTSTART;VALUE=DATE-TIME:20241217T080000Z
DTEND;VALUE=DATE-TIME:20241219T170000Z
SUMMARY:Conference
DESCRIPTION:Out of town
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getAnnotations('2024-12-16', '2024-12-20', 'UTC');

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        category: 'Note',
        name: 'Conference',
        description: 'Out of town',
        start_date: '2024-12-17',
        end_date: '2024-12-19',
      });
    });

    it('includes a DATE event without duration prefix that has no matching legs (orphan all-day event)', async () => {
      // Important: distinguishes from race umbrellas. Same input shape as a
      // potential race name, but no leg has a matching stripped-name on the
      // same day, so it should be surfaced as an annotation.
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:orphan@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:Travel day
END:VEVENT
BEGIN:VEVENT
UID:unrelated-workout@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:0:30 - Recovery spin
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getAnnotations('2024-12-16', '2024-12-20');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Travel day');
    });

    it('uses the category returned by the categorizer when one is provided', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:cold@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:Cold
DESCRIPTION:feeling unwell
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));
      vi.mocked(categorizeAnnotation).mockResolvedValueOnce('Sick');

      const result = await client.getAnnotations('2024-12-16', '2024-12-20');

      expect(result).toHaveLength(1);
      expect(result[0].category).toBe('Sick');
      expect(categorizeAnnotation).toHaveBeenCalledWith({
        name: 'Cold',
        description: 'feeling unwell',
      });
    });

    it("falls back to 'Note' when the categorizer returns null", async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:event@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:Some annotation
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));
      vi.mocked(categorizeAnnotation).mockResolvedValueOnce(null);

      const result = await client.getAnnotations('2024-12-16', '2024-12-20');

      expect(result).toHaveLength(1);
      expect(result[0].category).toBe('Note');
    });

    it('excludes training-phase-start markers (Base/Build/Specialty/Recovery Week) from annotations', async () => {
      vi.mocked(categorizeAnnotation).mockClear();
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:phase@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:Build
END:VEVENT
BEGIN:VEVENT
UID:other@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:Travel day
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getAnnotations('2024-12-16', '2024-12-20');

      // Only the Travel day annotation; the Build phase marker is filtered out
      // and surfaced via getTrainingPhaseStarts instead. The categorizer should
      // never even see the Build event.
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Travel day');
      expect(categorizeAnnotation).toHaveBeenCalledTimes(1);
      expect(categorizeAnnotation).toHaveBeenCalledWith({
        name: 'Travel day',
        description: undefined,
      });
    });
  });

  describe('getTrainingPhaseStarts', () => {
    const phaseIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:phase-base@trainerroad.com
DTSTART;VALUE=DATE:20241201
DTEND;VALUE=DATE:20241202
SUMMARY:Base
END:VEVENT
BEGIN:VEVENT
UID:phase-build@trainerroad.com
DTSTART;VALUE=DATE:20241229
DTEND;VALUE=DATE:20241230
SUMMARY:Build
END:VEVENT
BEGIN:VEVENT
UID:phase-specialty@trainerroad.com
DTSTART;VALUE=DATE:20250126
DTEND;VALUE=DATE:20250127
SUMMARY:Specialty
END:VEVENT
BEGIN:VEVENT
UID:phase-recovery@trainerroad.com
DTSTART;VALUE=DATE:20250223
DTEND;VALUE=DATE:20250224
SUMMARY:Recovery Week
END:VEVENT
BEGIN:VEVENT
UID:workout@trainerroad.com
DTSTART;VALUE=DATE:20241229
DTEND;VALUE=DATE:20241230
SUMMARY:1:00 - Pettit
END:VEVENT
BEGIN:VEVENT
UID:noise@trainerroad.com
DTSTART;VALUE=DATE:20241229
DTEND;VALUE=DATE:20241230
SUMMARY:Travel day
END:VEVENT
END:VCALENDAR`;

    it('emits a single-day annotation per phase marker that falls in range', async () => {
      mockFetch.mockResolvedValueOnce(new Response(phaseIcs));

      const result = await client.getTrainingPhaseStarts('2024-12-15', '2025-01-31');

      expect(result.map((a) => ({ name: a.name, date: a.start_date }))).toEqual([
        { name: 'Build', date: '2024-12-29' },
        { name: 'Specialty', date: '2025-01-26' },
      ]);
      for (const a of result) {
        expect(a.category).toBe('TrainingPhaseStart');
        expect(a.end_date).toBeUndefined();
      }
    });

    it('matches phase names case-insensitively', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:phase@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:  build
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getTrainingPhaseStarts('2024-12-15', '2024-12-20');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Build');
    });

    it('excludes events with duration prefixes that happen to share a phase name', async () => {
      // A workout titled "Build" with a duration prefix is just a workout,
      // not a phase marker. parseDurationFromName guards against this.
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:wk@trainerroad.com
DTSTART;VALUE=DATE:20241218
DTEND;VALUE=DATE:20241219
SUMMARY:1:00 - Build
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getTrainingPhaseStarts('2024-12-15', '2024-12-20');

      expect(result).toEqual([]);
    });

    it('excludes events outside the requested range', async () => {
      mockFetch.mockResolvedValueOnce(new Response(phaseIcs));

      const result = await client.getTrainingPhaseStarts('2025-02-01', '2025-02-28');

      expect(result.map((a) => a.name)).toEqual(['Recovery Week']);
    });
  });

  describe('getCurrentTrainingPhase', () => {
    const phaseIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:phase-build@trainerroad.com
DTSTART;VALUE=DATE:20241229
DTEND;VALUE=DATE:20241230
SUMMARY:Build
END:VEVENT
BEGIN:VEVENT
UID:phase-specialty@trainerroad.com
DTSTART;VALUE=DATE:20250126
DTEND;VALUE=DATE:20250127
SUMMARY:Specialty
END:VEVENT
END:VCALENDAR`;

    it('returns the active phase with computed week and weeks_remaining', async () => {
      mockFetch.mockResolvedValueOnce(new Response(phaseIcs));

      // 14 days into Build (Dec 29 → Jan 12); next phase Jan 26 → 14 days remain
      const result = await client.getCurrentTrainingPhase('2025-01-12');

      expect(result).toEqual({
        name: 'Build',
        started_on: '2024-12-29',
        ends_on: '2025-01-26',
        week: 3, // floor(14/7) + 1
        weeks_remaining: 2, // floor(14/7)
      });
    });

    it('returns null when no marker is on or before the queried date', async () => {
      mockFetch.mockResolvedValueOnce(new Response(phaseIcs));

      const result = await client.getCurrentTrainingPhase('2024-12-01');

      expect(result).toBeNull();
    });

    it('returns ends_on=null and weeks_remaining=null when no next marker is known', async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:phase-build@trainerroad.com
DTSTART;VALUE=DATE:20241229
DTEND;VALUE=DATE:20241230
SUMMARY:Build
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getCurrentTrainingPhase('2025-01-15');

      expect(result).toEqual({
        name: 'Build',
        started_on: '2024-12-29',
        ends_on: null,
        week: 3,
        weeks_remaining: null,
      });
    });

    it('uses the cached marker when the active marker is not in the live feed', async () => {
      const { rememberMarkers } = await import(
        '../../src/utils/training-phase-cache.js'
      );
      vi.mocked(rememberMarkers).mockClear();

      const { loadMarkers } = await import(
        '../../src/utils/training-phase-cache.js'
      );
      vi.mocked(loadMarkers).mockResolvedValueOnce([
        { date: '2024-12-29', name: 'Build' },
      ]);

      // Live feed has only the upcoming Specialty marker; Build has rolled out
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:phase-specialty@trainerroad.com
DTSTART;VALUE=DATE:20250126
DTEND;VALUE=DATE:20250127
SUMMARY:Specialty
END:VEVENT
END:VCALENDAR`;

      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getCurrentTrainingPhase('2025-01-15');

      expect(result).toEqual({
        name: 'Build',
        started_on: '2024-12-29',
        ends_on: '2025-01-26',
        week: 3,
        weeks_remaining: 1, // 11 days remain → floor(11/7) = 1
      });
    });

    it('ignores a cached marker inside the live feed window that the feed no longer has (moved in TR)', async () => {
      const { loadMarkers } = await import('../../src/utils/training-phase-cache.js');
      // Cached: Build was on 2025-01-06, but the athlete re-planned and moved it to 2025-01-20.
      vi.mocked(loadMarkers).mockResolvedValueOnce([
        { date: '2024-12-01', name: 'Base' },
        { date: '2025-01-06', name: 'Build' },
      ]);

      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:some-workout@trainerroad.com
DTSTART;VALUE=DATE:20250101
DTEND;VALUE=DATE:20250102
SUMMARY:Note
END:VEVENT
BEGIN:VEVENT
UID:phase-build@trainerroad.com
DTSTART;VALUE=DATE:20250120
DTEND;VALUE=DATE:20250121
SUMMARY:Build
END:VEVENT
END:VCALENDAR`;
      mockFetch.mockResolvedValueOnce(new Response(ics));

      const result = await client.getCurrentTrainingPhase('2025-01-08');

      expect(result?.name).toBe('Base');
      expect(result?.started_on).toBe('2024-12-01');
      expect(result?.ends_on).toBe('2025-01-20');
    });
  });
});
