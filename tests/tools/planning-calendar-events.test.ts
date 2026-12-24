import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PlanningTools } from '../../src/tools/planning.js';
import { IntervalsClient } from '../../src/clients/intervals.js';
import { TrainerRoadClient } from '../../src/clients/trainerroad.js';

vi.mock('../../src/clients/intervals.js');
vi.mock('../../src/clients/trainerroad.js');

describe('PlanningTools calendar event lifecycle', () => {
  let tools: PlanningTools;
  let mockIntervalsClient: IntervalsClient;
  let mockTrainerRoadClient: TrainerRoadClient;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-12-15T12:00:00Z'));

    mockIntervalsClient = new IntervalsClient({ accessToken: 'test', athleteId: 'test' });
    mockTrainerRoadClient = new TrainerRoadClient({ calendarUrl: 'https://test.com' });

    vi.mocked(mockIntervalsClient.getAthleteTimezone).mockResolvedValue('UTC');

    vi.mocked(mockIntervalsClient.getAthleteTimezoneStrict).mockResolvedValue('UTC');

    tools = new PlanningTools(mockIntervalsClient, mockTrainerRoadClient);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('createCalendarEvent', () => {
    it('creates a single-day SeasonStart with no tags and no end_date', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 200,
        uid: 'uid-200',
        name: '2025 season',
        start_date_local: '2025-01-01',
        type: 'Note',
        category: 'SEASON_START',
      });

      const result = await tools.createCalendarEvent({
        category: 'season_start',
        start_date: '2025-01-01',
        name: '2025 season',
      });

      expect(result.category).toBe('SeasonStart');
      expect(result.start_date).toBe('2025-01-01');
      expect(result.end_date).toBeUndefined();
      expect(result.intervals_icu_url).toContain('2025-01-01');
      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'SEASON_START',
          start_date_local: '2025-01-01T00:00:00',
        })
      );
      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.not.objectContaining({ end_date_local: expect.anything() })
      );
      expect(vi.mocked(mockIntervalsClient.createEvent).mock.calls[0][0]).not.toHaveProperty('tags');
    });

    it('creates a multi-day Sick annotation with end_date', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 201,
        uid: 'uid-201',
        name: 'Flu',
        start_date_local: '2024-12-16',
        type: 'Note',
        category: 'SICK',
      });

      const result = await tools.createCalendarEvent({
        category: 'sick',
        start_date: '2024-12-16',
        end_date: '2024-12-18',
        name: 'Flu',
      });

      expect(result.category).toBe('Sick');
      expect(result.end_date).toBe('2024-12-18');
      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'SICK',
          start_date_local: '2024-12-16T00:00:00',
          end_date_local: '2024-12-19T00:00:00',
        })
      );
    });

    it('drops end_date when it equals start_date (single-day input)', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 202,
        uid: 'uid-202',
        name: 'Holiday',
        start_date_local: '2024-12-25',
        type: 'Note',
        category: 'HOLIDAY',
      });

      await tools.createCalendarEvent({
        category: 'holiday',
        start_date: '2024-12-25',
        end_date: '2024-12-25',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.not.objectContaining({ end_date_local: expect.anything() })
      );
    });

    it('rejects an end_date earlier than start_date', async () => {
      await expect(
        tools.createCalendarEvent({
          category: 'sick',
          start_date: '2024-12-18',
          end_date: '2024-12-16',
        })
      ).rejects.toThrow('end_date must be on or after start_date');
      expect(mockIntervalsClient.createEvent).not.toHaveBeenCalled();
    });

    it('falls back to a default name when none is provided', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue({
        id: 203,
        uid: 'uid-203',
        name: 'Note',
        start_date_local: '2024-12-16',
        type: 'Note',
        category: 'NOTE',
      });

      await tools.createCalendarEvent({
        category: 'note',
        start_date: '2024-12-16',
        description: 'Felt sluggish today',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Note' })
      );
    });
  });

  describe('updateCalendarEvent', () => {
    it("keeps the tag on the coach's notes, which marks them as the coach's", async () => {
      const event = {
        id: 301,
        uid: 'uid-301',
        name: 'Review',
        start_date_local: '2024-12-16T00:00:00',
        type: 'Note',
        category: 'NOTE',
        tags: ['domestique'],
        external_id: 'domestique-coach:i1:review:2024-12-16',
      };
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(event);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue(event);

      await tools.updateCalendarEvent({ event_id: '301', description: 'Corrected' });

      expect(vi.mocked(mockIntervalsClient.updateEvent).mock.calls[0][1]).toEqual({ description: 'Corrected' });
    });

    it('updates name and description on a Domestique-tagged annotation', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 300,
        uid: 'uid-300',
        name: 'Sick',
        start_date_local: '2024-12-16',
        type: 'Note',
        category: 'SICK',
        tags: ['domestique'],
      });
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 300,
        uid: 'uid-300',
        name: 'Flu',
        start_date_local: '2024-12-16',
        type: 'Note',
        category: 'SICK',
        tags: ['domestique'],
      });

      const result = await tools.updateCalendarEvent({
        event_id: '300',
        name: 'Flu',
        description: 'Fever, body aches',
      });

      expect(result.name).toBe('Flu');
      expect(result.updated_fields).toEqual(expect.arrayContaining(['name', 'description']));
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '300',
        expect.objectContaining({
          name: 'Flu',
          description: 'Fever, body aches',
          tags: [],
        })
      );
    });

    it('changes category from note to sick', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 301,
        uid: 'uid-301',
        name: 'Off day',
        start_date_local: '2024-12-16',
        type: 'Note',
        category: 'NOTE',
        tags: ['domestique'],
      });
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 301,
        uid: 'uid-301',
        name: 'Off day',
        start_date_local: '2024-12-16',
        type: 'Note',
        category: 'SICK',
        tags: ['domestique'],
      });

      const result = await tools.updateCalendarEvent({
        event_id: '301',
        category: 'sick',
      });

      expect(result.category).toBe('Sick');
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '301',
        expect.objectContaining({ category: 'SICK' })
      );
    });

    it('clears end_date when an empty string is passed', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 302,
        uid: 'uid-302',
        name: 'Trip',
        start_date_local: '2024-12-20',
        end_date_local: '2024-12-26T00:00:00',
        type: 'Note',
        category: 'HOLIDAY',
        tags: ['domestique'],
      });
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({
        id: 302,
        uid: 'uid-302',
        name: 'Trip',
        start_date_local: '2024-12-20',
        type: 'Note',
        category: 'HOLIDAY',
        tags: ['domestique'],
      });

      const result = await tools.updateCalendarEvent({
        event_id: '302',
        end_date: '',
      });

      expect(result.end_date).toBeUndefined();
      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith(
        '302',
        expect.objectContaining({ end_date_local: '2024-12-21T00:00:00' })
      );
    });

    describe('dates', () => {
      const oneDay = {
        id: 310,
        uid: 'uid-310',
        name: 'FTP detection',
        start_date_local: '2024-12-16T00:00:00',
        end_date_local: '2024-12-17T00:00:00',
        type: 'Note',
        category: 'NOTE',
      };
      const threeDays = { ...oneDay, category: 'SICK', end_date_local: '2024-12-19T00:00:00' };

      const update = async (existing: typeof oneDay, input: { start_date?: string; end_date?: string; name?: string }) => {
        vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(existing);
        vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue(existing);
        const result = await tools.updateCalendarEvent({ event_id: '310', ...input });
        return { result, payload: vi.mocked(mockIntervalsClient.updateEvent).mock.calls[0][1] };
      };

      it('sends midnight after the last day and returns the last day', async () => {
        const { result, payload } = await update(oneDay, { end_date: '2024-12-18' });
        expect(payload).toMatchObject({ end_date_local: '2024-12-19T00:00:00' });
        expect(result.end_date).toBe('2024-12-18');
      });

      it.each(['2024-12-10', '2024-12-17', '2024-12-20'])('moves a one-day entry to %s without stretching it', async (day) => {
        const { result, payload } = await update(oneDay, { start_date: day });
        const next = `2024-12-${Number(day.slice(8)) + 1}T00:00:00`;
        expect(payload).toMatchObject({ start_date_local: `${day}T00:00:00`, end_date_local: next });
        expect(result.start_date).toBe(day);
        expect(result.end_date).toBeUndefined();
        expect(result.updated_fields).toEqual(['start_date']);
      });

      it('keeps the start and end times of a race that moves', async () => {
        const race = { ...oneDay, category: 'RACE_A', type: 'Run', start_date_local: '2024-12-16T07:00:00', end_date_local: '2024-12-16T10:00:00' };
        const { payload } = await update(race, { start_date: '2024-12-21' });
        expect(payload).toMatchObject({ start_date_local: '2024-12-21T07:00:00', end_date_local: '2024-12-21T10:00:00' });
      });

      it('moves a week-long target without changing its length', async () => {
        const target = { ...oneDay, category: 'TARGET', end_date_local: '2024-12-23T00:00:00' };
        const { payload } = await update(target, { start_date: '2024-12-23' });
        expect(payload).toMatchObject({ start_date_local: '2024-12-23T00:00:00', end_date_local: '2024-12-30T00:00:00' });
      });

      it('keeps the last day when only the start of a multi-day entry moves', async () => {
        const { result, payload } = await update(threeDays, { start_date: '2024-12-17' });
        expect(payload).not.toHaveProperty('end_date_local');
        expect(result.end_date).toBe('2024-12-18');
      });

      it('leaves the end alone when no date changes', async () => {
        const { result, payload } = await update(threeDays, { name: 'Flu' });
        expect(payload).not.toHaveProperty('end_date_local');
        expect(result.end_date).toBe('2024-12-18');
      });
    });

    it('updates a calendar entry Domestique did not create', async () => {
      const existing = {
        id: 303,
        uid: 'uid-303',
        name: 'User-made note',
        start_date_local: '2024-12-16',
        type: 'Note',
        category: 'NOTE',
        tags: ['manual'],
      };
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(existing);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({ ...existing, name: 'Renamed' });

      await tools.updateCalendarEvent({ event_id: '303', name: 'Renamed' });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith('303', expect.objectContaining({ name: 'Renamed' }));
    });

    it('throws when no fields are provided', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 304,
        uid: 'uid-304',
        name: 'Sick',
        start_date_local: '2024-12-16',
        type: 'Note',
        category: 'SICK',
        tags: ['domestique'],
      });

      await expect(tools.updateCalendarEvent({ event_id: '304' })).rejects.toThrow(
        'No fields provided to update'
      );
      expect(mockIntervalsClient.updateEvent).not.toHaveBeenCalled();
    });
  });

  describe('deleteCalendarEvent', () => {
    it('deletes a Domestique-tagged annotation', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 400,
        uid: 'uid-400',
        name: 'Sick',
        start_date_local: '2024-12-16',
        type: 'Note',
        category: 'SICK',
        tags: ['domestique'],
      });
      vi.mocked(mockIntervalsClient.deleteEvent).mockResolvedValue(undefined);

      const result = await tools.deleteCalendarEvent('400');

      expect(result.deleted).toBe(true);
      expect(mockIntervalsClient.deleteEvent).toHaveBeenCalledWith('400');
    });

    it('deletes a calendar entry Domestique did not create', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 401,
        uid: 'uid-401',
        name: 'User-made note',
        start_date_local: '2024-12-16',
        type: 'Note',
        category: 'NOTE',
        tags: ['manual'],
      });

      const result = await tools.deleteCalendarEvent('401');

      expect(result.deleted).toBe(true);
      expect(mockIntervalsClient.deleteEvent).toHaveBeenCalledWith('401');
    });

    it('refuses to delete a planned workout via the calendar-event tool', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 402,
        uid: 'uid-402',
        name: 'Threshold intervals',
        start_date_local: '2024-12-16T09:00:00',
        type: 'Ride',
        category: 'WORKOUT',
        tags: ['domestique'],
      });

      await expect(tools.deleteCalendarEvent('402')).rejects.toThrow('Use the delete_workout tool for planned workouts');
      expect(mockIntervalsClient.deleteEvent).not.toHaveBeenCalled();
    });
  });

  describe('category and range guards', () => {
    const domestiqueWorkout = {
      id: 500,
      uid: 'uid-500',
      name: 'Threshold intervals',
      start_date_local: '2024-12-16T09:00:00',
      type: 'Ride',
      category: 'WORKOUT',
      tags: ['domestique'],
    };
    const domestiqueSick = {
      id: 501,
      uid: 'uid-501',
      name: 'Flu',
      start_date_local: '2024-12-16T00:00:00',
      end_date_local: '2024-12-19T00:00:00',
      type: 'Note',
      category: 'SICK',
      tags: ['domestique'],
    };

    it('refuses to turn a workout into an annotation via update_calendar_event', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(domestiqueWorkout);
      await expect(tools.updateCalendarEvent({ event_id: '500', category: 'sick' })).rejects.toThrow(
        'Use the update_workout tool for planned workouts'
      );
      expect(mockIntervalsClient.updateEvent).not.toHaveBeenCalled();
    });

    it('refuses to delete an annotation via delete_workout', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(domestiqueSick);
      await expect(tools.deleteWorkout('501')).rejects.toThrow('not a planned workout');
      expect(mockIntervalsClient.deleteEvent).not.toHaveBeenCalled();
    });

    it('rejects moving only end_date before the existing start_date', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(domestiqueSick);
      await expect(tools.updateCalendarEvent({ event_id: '501', end_date: '2024-12-10' })).rejects.toThrow(
        'must be on or after start_date'
      );
      expect(mockIntervalsClient.updateEvent).not.toHaveBeenCalled();
    });

    it('rejects moving only start_date past the existing end_date', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(domestiqueSick);
      await expect(tools.updateCalendarEvent({ event_id: '501', start_date: '2024-12-20' })).rejects.toThrow(
        'must be on or after start_date'
      );
      expect(mockIntervalsClient.updateEvent).not.toHaveBeenCalled();
    });

    it('allows moving start_date past the old end_date when end_date is cleared in the same call', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(domestiqueSick);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({ ...domestiqueSick, id: 501, name: 'Flu' });
      await expect(
        tools.updateCalendarEvent({ event_id: '501', start_date: '2024-12-20', end_date: '' })
      ).resolves.toBeDefined();
    });
  });

  describe('races, weekly targets and availability', () => {
    const created = (category: string) => ({
      id: 300, uid: 'uid-300', name: 'x', start_date_local: '2024-12-21T00:00:00', type: 'Run', category,
    });

    it('creates a race with priority, sport and race details', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue(created('RACE_B'));

      const result = await tools.createCalendarEvent({
        category: 'race',
        start_date: '2025-03-01',
        name: 'Half marathon',
        priority: 'B',
        sport: 'running',
        distance: '21.1 km',
        duration_minutes: 95,
        carbs_per_hour: 60,
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(expect.objectContaining({
        category: 'RACE_B',
        type: 'Run',
        distance: 21100,
        moving_time: 5700,
        carbs_per_hour: 60,
        start_date_local: '2025-03-01T00:00:00',
      }));
      expect(result.category).toBe('Race');
      expect(result.details).toEqual({ sport: 'running', priority: 'B', distance: '21.1 km', duration: '1:35:00', carbs_per_hour: 60 });
    });

    it('refuses a race without priority or sport, and multi-day races', async () => {
      await expect(tools.createCalendarEvent({ category: 'race', start_date: '2025-03-01', sport: 'running' })).rejects.toThrow('needs a priority');
      await expect(
        tools.createCalendarEvent({ category: 'race', start_date: '2025-03-01', end_date: '2025-03-02', priority: 'A', sport: 'cycling' })
      ).rejects.toThrow('single day');
      expect(mockIntervalsClient.createEvent).not.toHaveBeenCalled();
    });

    it('creates a weekly target on the Monday of its week', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue(created('TARGET'));

      const result = await tools.createCalendarEvent({
        category: 'weekly_target',
        start_date: '2024-12-19', // Thursday
        load_target: 450,
        time_target_minutes: 600,
        sport: 'cycling',
      });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(expect.objectContaining({
        category: 'TARGET',
        start_date_local: '2024-12-16T00:00:00',
        load_target: 450,
        time_target: 36000,
        type: 'Ride',
      }));
      expect(result.start_date).toBe('2024-12-16');
      expect(result.category).toBe('WeeklyTarget');
    });

    it.each([
      ['purple', 'purple', 'purple'],
      ['magenta', 'margenta', 'magenta'], // Intervals.icu's spelling
      ['#2196F3', '#2196f3', '#2196f3'],
    ])('sets the color of a note to %s', async (color, sent, returned) => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue(created('NOTE'));

      const result = await tools.createCalendarEvent({ category: 'note', start_date: '2024-12-24', color });

      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(expect.objectContaining({ category: 'NOTE', color: sent }));
      expect(result.details).toEqual({ color: returned });
    });

    it('changes only the color of an existing note, and refuses one on other entries', async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue(created('NOTE'));
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue(created('NOTE'));

      const result = await tools.updateCalendarEvent({ event_id: '300', color: 'purple' });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith('300', { color: 'purple', tags: undefined });
      expect(result.updated_fields).toEqual(['color']);
      expect(result.details).toEqual({ color: 'purple' });

      await expect(
        tools.createCalendarEvent({ category: 'sick', start_date: '2024-12-24', color: 'purple' })
      ).rejects.toThrow('color only applies to note entries, not sick.');
    });

    it('refuses a weekly target with no target', async () => {
      await expect(tools.createCalendarEvent({ category: 'weekly_target', start_date: '2024-12-16' })).rejects.toThrow('at least one of');
    });

    it('sets availability on a holiday and refuses options for other categories', async () => {
      vi.mocked(mockIntervalsClient.createEvent).mockResolvedValue(created('HOLIDAY'));

      await tools.createCalendarEvent({
        category: 'holiday', start_date: '2024-12-24', end_date: '2024-12-28', availability: 'limited', max_training_minutes: 45,
      });
      expect(mockIntervalsClient.createEvent).toHaveBeenCalledWith(expect.objectContaining({
        category: 'HOLIDAY', training_availability: 'LIMITED', max_training_time: 2700,
      }));

      await expect(
        tools.createCalendarEvent({ category: 'note', start_date: '2024-12-24', priority: 'A' })
      ).rejects.toThrow('priority only applies to race entries, not note.');
    });

    it("changes a race's priority, dropping the domestique tag and keeping the others", async () => {
      vi.mocked(mockIntervalsClient.getEvent).mockResolvedValue({
        id: 600, name: 'Gran Fondo', start_date_local: '2025-05-10T00:00:00', type: 'Ride', category: 'RACE_B', tags: ['domestique', 'gravel'],
      } as never);
      vi.mocked(mockIntervalsClient.updateEvent).mockResolvedValue({ id: 600, uid: 'u', name: 'Gran Fondo' } as never);

      const result = await tools.updateCalendarEvent({ event_id: '600', priority: 'A' });

      expect(mockIntervalsClient.updateEvent).toHaveBeenCalledWith('600', { category: 'RACE_A', tags: ['gravel'] });
      expect(result.updated_fields).toEqual(['priority']);
      expect(result.details).toMatchObject({ priority: 'A', sport: 'cycling' });
    });
  });
});
