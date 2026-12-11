import { describe, it, expect } from 'vitest';
import { readRoutineForm, SAVED_TOKEN_MASK } from '../../src/web/routine-form.js';

const URL_ = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire';

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const v of Array.isArray(value) ? value : [value]) data.append(name, v);
  }
  return data;
}

const valid = { name: ' Workout analysis ', trigger: 'activity_uploaded', sports: ['Run', 'VirtualRide', 'Ride'], url: URL_, token: ' tok ' };

describe('readRoutineForm', () => {
  it('reads a valid form, with sports in their usual order', () => {
    expect(readRoutineForm(form(valid))).toEqual({
      name: 'Workout analysis',
      trigger: 'activity_uploaded',
      sports: ['Ride', 'VirtualRide', 'Run'],
      waitForWhoop: false,
      url: URL_,
      token: 'tok',
    });
  });

  it('reads the Wait for Whoop Strain box, for upload tasks only', () => {
    expect(readRoutineForm(form({ ...valid, waitForWhoop: 'on' }))).toMatchObject({ waitForWhoop: true });
    expect(readRoutineForm(form({ ...valid, trigger: 'whoop_sleep', waitForWhoop: 'on' }))).toMatchObject({ waitForWhoop: false });
  });

  it('leaves a blank token out, so an edit keeps the saved one', () => {
    expect(readRoutineForm(form({ ...valid, token: '  ' }))).toMatchObject({ token: undefined });
  });

  it('treats the masked token like a blank one, so an edit keeps the saved token', () => {
    expect(SAVED_TOKEN_MASK).toBe('••••••••••••');
    expect(readRoutineForm(form({ ...valid, token: SAVED_TOKEN_MASK }))).toMatchObject({ token: undefined });
  });

  it("doesn't need sports for a Whoop trigger, and drops unknown ones", () => {
    expect(readRoutineForm(form({ ...valid, trigger: 'whoop_recovery', sports: ['Juggling'] }))).toMatchObject({
      trigger: 'whoop_recovery',
      sports: [],
    });
  });

  it.each([
    ['no name', { name: '  ' }, 'Give the task a name.'],
    ['a long name', { name: 'x'.repeat(61) }, 'Keep the name under 60 characters.'],
    ['an unknown trigger', { trigger: 'WELLNESS_UPDATED' }, 'Choose what starts the task.'],
    ['no sports for an upload task', { sports: [] }, 'Pick at least one sport.'],
    ['another URL', { url: 'https://example.com/fire' }, "That isn't a trigger URL. Copy it from the task's API trigger in Claude Code; it ends in /fire."],
  ])('says what to fix for %s', (_label, overrides, message) => {
    expect(readRoutineForm(form({ ...valid, ...overrides }))).toBe(message);
  });
});
