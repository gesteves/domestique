import { describe, it, expect } from 'vitest';
import { activityUploadedMessage, whoopRecoveryMessage, whoopSleepMessage } from '../../src/webhooks/routine-messages.js';

const details = (text: string) => JSON.parse(text.split('\n\n')[1]);
const DENVER = 'America/Denver';

describe('routine messages', () => {
  it("gives an activity's end and the time now in the athlete's timezone, not UTC", () => {
    // A run that ended at 6:53 PM MST on Sunday, fired seven minutes later: Monday in UTC.
    const text = activityUploadedMessage(
      {
        id: 'i9',
        name: 'Base Run',
        activity_type: 'Running',
        start_time: '2026-12-13T18:23:00-07:00',
        end_time: '2026-12-13T18:53:00-07:00',
      },
      { now: Date.parse('2026-12-14T02:00:00Z'), timezone: DENVER }
    );
    expect(text).toMatch(/^Intervals\.icu activity i9 was uploaded\.\n\n\{/);
    expect(details(text)).toEqual({
      trigger: 'activity_uploaded',
      activity_id: 'i9',
      name: 'Base Run',
      sport: 'Running',
      start_time: '2026-12-13T18:23:00-07:00',
      end_time: '2026-12-13T18:53:00-07:00',
      current_time: '2026-12-13T19:00:00-07:00',
      timezone: DENVER,
    });
  });

  it('uses the offset in force at the moment it fires', () => {
    const clock = { now: Date.parse('2026-07-09T15:00:00Z'), timezone: DENVER };
    const sleep = { date: '2026-07-09', sleepId: 's1', cycleId: '42' };
    expect(details(whoopRecoveryMessage(sleep, clock))).toMatchObject({ current_time: '2026-07-09T09:00:00-06:00', timezone: DENVER });
    expect(details(whoopSleepMessage(sleep, clock))).toMatchObject({ current_time: '2026-07-09T09:00:00-06:00', timezone: DENVER });
  });

  it('leaves out an end time the activity lacks', () => {
    const text = activityUploadedMessage(
      { id: 'i9', start_time: '2026-12-13T18:23:00-07:00' },
      { now: Date.parse('2026-12-14T02:00:00Z'), timezone: DENVER }
    );
    expect(details(text)).not.toHaveProperty('end_time');
  });
});
