import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// The server actions need a Next.js request; the list only passes them along.
vi.mock('../../src/web/settings-actions.js', () => ({
  deleteRoutine: vi.fn(),
  setRoutinePaused: vi.fn(),
  saveRoutine: vi.fn(),
  runRoutine: vi.fn(),
}));

import { RoutineList, sportsPhrase, type TriggerAvailability } from '../../src/components/routine-list.js';
import { INTERVALS_SPORTS } from '../../src/users/activity-types.js';
import { DEFAULT_ROUTINE_SPORTS, type SavedRoutine } from '../../src/users/routines.js';
import type { RoutineRun } from '../../src/webhooks/routine-last-run.js';

const ALL: TriggerAvailability = { activity_uploaded: null, whoop_recovery: null, whoop_sleep: null };

const analysis: SavedRoutine = {
  id: 'r1',
  name: 'Workout analysis',
  trigger: 'activity_uploaded',
  sports: [...DEFAULT_ROUTINE_SPORTS],
  waitForWhoop: true,
  paused: false,
  quietHours: null,
  url: 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire',
  token: 'secret-token',
  needsSetup: false,
  tokenUnreadable: false,
};
const morning: SavedRoutine = { ...analysis, id: 'r2', name: 'Morning check-in', trigger: 'whoop_recovery', sports: [] };

/** The opening tag of the `<wa-badge>` with this label. */
function badge(html: string, label: string): string {
  const match = [...html.matchAll(/<wa-badge[^>]*>.*?<\/wa-badge>/g)].find((m) => m[0].replace(/<[^>]+>/g, '') === label);
  if (!match) throw new Error(`No ${label} badge`);
  return match[0].slice(0, match[0].indexOf('>') + 1);
}

/** The opening tag of the `<wa-button>` with this label. */
function button(html: string, label: string): string {
  const match = [...html.matchAll(/<wa-button[^>]*>.*?<\/wa-button>/g)].find((m) => m[0].replace(/<[^>]+>/g, '') === label);
  if (!match) throw new Error(`No ${label} button`);
  return match[0].slice(0, match[0].indexOf('>') + 1);
}

function render(props: Partial<Parameters<typeof RoutineList>[0]> = {}): string {
  const html = renderToStaticMarkup(
    createElement(RoutineList, {
      routines: [analysis, morning],
      runs: new Map(),
      unavailable: ALL,
      whoopLinked: true,
      offered: true,
      isOwner: false,
      timezoneNote: 'Times are in your Intervals.icu time zone.',
      ...props,
    })
  );
  // Plain text, apostrophes included, for readable assertions.
  return html.replace(/&#x27;/g, "'");
}

describe('RoutineList', () => {
  it('says when each task runs and what it is waiting for, without its token', () => {
    const html = render();
    expect(html).toContain('Runs once for each ride, run or swim you upload to Intervals.icu, after Whoop scores it.');
    expect(html).toContain('Runs once a day, when Whoop scores your recovery.');
    expect(html).toContain('Waiting for your next upload.');
    expect(html).toContain('Waiting for Whoop to score your recovery.');
    expect(html).toContain('Delete');
    expect(html).toContain('Add task');
    expect(html).not.toContain('secret-token');
  });

  it('edits a task in its dialog only, with no link to its own page', () => {
    expect(render()).not.toContain('/settings/tasks/');
  });

  it('flags a task Claude added until it has its URL and token, and offers no Run now', () => {
    const html = render({ routines: [{ ...analysis, url: null, token: '', needsSetup: true }] });
    expect(html).toContain('Claude added this task. To finish setting it up, add its trigger URL and token under Edit.');
    expect(html).toContain('Needs attention');
    expect(() => button(html, 'Run now')).toThrow('No Run now button');
    expect(button(html, 'Edit')).toContain('variant="brand"');
  });

  it('calls a task for every sport one for each activity', () => {
    const html = render({
      routines: [{ ...analysis, sports: INTERVALS_SPORTS.map((s) => s.type) }],
    });
    expect(html).toContain('Runs once for each activity you upload to Intervals.icu, after Whoop scores it.');
  });

  it("says a task that doesn't wait for Whoop Strain runs as soon as the upload comes in", () => {
    expect(render({ routines: [{ ...analysis, waitForWhoop: false }] })).toContain(
      'Runs once for each ride, run or swim, as soon as you upload it to Intervals.icu.'
    );
    // Without Whoop, there's nothing to wait for.
    expect(render({ routines: [analysis], whoopLinked: false })).toContain(
      'Runs once for each ride, run or swim, as soon as you upload it to Intervals.icu.'
    );
  });

  it("adds a task's quiet hours to when it runs", () => {
    const html = render({ routines: [{ ...morning, quietHours: { start: '22:00', end: '07:00' } }] });
    expect(html).toContain('Runs once a day, when Whoop scores your recovery, except from 10:00 PM to 7:00 AM.');
  });

  it('says a run was skipped for quiet hours, without flagging the task', () => {
    const runs = new Map<string, RoutineRun>([
      ['r1', { activityId: 'i100', at: '2026-12-11T05:00:00Z', outcome: 'skipped' }],
      ['r2', { date: '2026-12-11', at: '2026-12-11T10:00:00Z', outcome: 'skipped' }],
    ]);
    const html = render({ runs });
    expect(html).toContain(': you uploaded it during quiet hours.');
    expect(html).toContain(': Whoop scored your recovery during quiet hours.');
    expect(badge(html, 'Active')).toContain('variant="success"');
    expect(html).not.toContain('Needs attention');
  });

  it('flags a failed run only once Domestique stops retrying it', () => {
    const failed = (retryUntil: string) =>
      render({ routines: [analysis], runs: new Map<string, RoutineRun>([['r1', { activityId: 'i100', at: '2026-12-11T14:00:00Z', outcome: 'failed', status: 500, retryUntil }]]) });
    const retrying = failed(new Date(Date.now() + 3_600_000).toISOString());
    expect(badge(retrying, 'Retrying')).toContain('variant="neutral" appearance="filled-outlined"');
    expect(retrying).toContain('Domestique keeps trying until');
    const gaveUp = failed('2026-12-11T15:00:00Z');
    expect(badge(gaveUp, 'Needs attention')).toContain('variant="warning"');
    expect(gaveUp).toContain('so Domestique stopped trying.');
  });

  it("warns about a task whose trigger the server no longer has", () => {
    const html = render({ routines: [analysis], unavailable: { ...ALL, activity_uploaded: 'Not available on this server.' } });
    expect(badge(html, 'Not available')).toContain('variant="warning"');
  });

  it('flags a rejected task and makes Edit the button to press', () => {
    const runs = new Map<string, RoutineRun>([['r1', { activityId: 'i100', at: '2026-12-11T14:00:00Z', outcome: 'rejected', status: 401 }]]);
    const html = render({ runs });
    expect(badge(html, 'Not working')).toContain('variant="danger" appearance="accent"');
    expect(html).toContain('the task rejected its token. Paste a new token under Edit.');
    expect(button(html, 'Edit')).toContain('variant="brand"');
    expect(button(html, 'Run now')).toContain('variant="neutral"');
    // Every form waits in a closed dialog until its button is pressed.
    expect(html).not.toContain('<form');
  });

  it("flags a task whose token can't be read and makes Edit the button to press", () => {
    const html = render({ routines: [{ ...analysis, token: '', tokenUnreadable: true }] });
    expect(badge(html, 'Not working')).toContain('variant="danger"');
    expect(html).toContain("Domestique can't read the saved token, so this task won't run. Paste the token again under Edit.");
    expect(button(html, 'Edit')).toContain('variant="brand"');
  });

  it('closes only confirmations on a click outside, never a form', () => {
    const dialogs = render({ routines: [analysis] }).match(/<wa-dialog[^>]*>/g) ?? [];
    const dismissable = (label: string) => dialogs.find((d) => d.includes(`label="${label}"`))?.includes('light-dismiss');
    expect(dismissable('Delete Workout analysis?')).toBe(true);
    expect(dismissable('Edit Workout analysis')).toBe(false);
    expect(dismissable('Add task')).toBe(false);
  });

  it('outlines Delete in red, with an icon', () => {
    const html = render({ routines: [analysis] });
    expect(button(html, 'Delete')).toContain('variant="danger" appearance="outlined"');
    expect(html).toContain('name="trash-can"');
  });

  it('offers to pause an active task', () => {
    const html = render({ routines: [analysis] });
    expect(html).toContain('Active');
    expect(button(html, 'Pause')).toContain('variant="neutral"');
    expect(html).not.toContain('Resume');
  });

  it("marks a paused task, says it won't run, and makes Resume the button to press", () => {
    const runs = new Map<string, RoutineRun>([['r1', { activityId: 'i100', at: '2026-12-11T14:00:00Z', outcome: 'rejected', status: 401 }]]);
    const html = render({ routines: [{ ...analysis, paused: true }], runs, whoopLinked: false });
    expect(badge(html, 'Paused')).toContain('variant="warning" appearance="accent"');
    expect(html).toContain("It won't run until you resume it.");
    // Being paused outranks the problems it would have if it ran.
    expect(html).not.toContain('Not working');
    expect(button(html, 'Resume')).toContain('variant="brand"');
    expect(button(html, 'Edit')).toContain('variant="neutral"');
    expect(html).not.toContain('>Pause<');
    // Run now still works, to try it out.
    expect(html).toContain('Run now');
  });

  it('asks to connect Whoop for a Whoop task without it', () => {
    const html = render({ whoopLinked: false, unavailable: { ...ALL, whoop_recovery: 'Connect Whoop first.', whoop_sleep: 'Connect Whoop first.' } });
    expect(html).toContain('This task needs Whoop. Connect it under Services.');
  });

  it('invites a first task, with Add task as the main button', () => {
    const html = render({ routines: [] });
    expect(html).toContain('No tasks yet.');
    expect(button(html, 'Add task')).toContain('variant="brand"');
  });

  it('keeps offering to add tasks, however many there are', () => {
    const html = render({ routines: Array.from({ length: 25 }, (_, i) => ({ ...analysis, id: `r${i}` })) });
    expect(button(html, 'Add task')).toContain('variant="neutral"');
  });

  it("says when the server offers no triggers, and tells the owner how to turn them on", () => {
    const html = render({ routines: [], offered: false, isOwner: true });
    expect(html).toContain("Tasks aren't available on this server.");
    expect(html).toContain('INTERVALS_WEBHOOK_SECRET');
  });
});

describe('sportsPhrase', () => {
  it.each([
    [['Ride', 'VirtualRide', 'GravelRide', 'MountainBikeRide', 'EBikeRide', 'EMountainBikeRide', 'TrackRide', 'Cyclocross', 'Velomobile', 'Handcycle'], 'ride'],
    [['VirtualRide', 'TrailRun'], 'virtual ride or trail run'],
    [['Ride', 'GravelRide'], 'regular ride or gravel ride'],
    [['Swim', 'OpenWaterSwim', 'Yoga'], 'swim or yoga session'],
    [['Ride', 'VirtualRide', 'GravelRide', 'Run', 'Yoga', 'Golf'], 'regular ride, virtual ride, gravel ride or 3 other kinds of activity'],
  ])('names %j as "%s"', (sports, phrase) => {
    expect(sportsPhrase(sports)).toBe(phrase);
  });
});
