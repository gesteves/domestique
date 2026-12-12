import { describe, it, expect } from 'vitest';
import { readRoutineForm, SAVED_TOKEN_MASK, validateRoutineFields } from '../../src/web/routine-form.js';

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

  it('refuses a token typed into the masked field, and one far too long', () => {
    expect(readRoutineForm(form({ ...valid, token: `${SAVED_TOKEN_MASK}abc` }))).toMatch(/^That isn't a token\./);
    expect(readRoutineForm(form({ ...valid, token: 'x'.repeat(1001) }))).toMatch(/^That isn't a token\./);
  });

  it('refuses a trigger URL far too long to be real', () => {
    expect(readRoutineForm(form({ ...valid, url: `${URL_.replace('/fire', '')}/${'x'.repeat(500)}/fire` }))).toMatch(/^That isn't a trigger URL/);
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

describe('validateRoutineFields', () => {
  it('checks the name, trigger and sports the tools send, without a URL or token', () => {
    expect(validateRoutineFields({ name: ' Notes ', trigger: 'activity_uploaded', sports: ['Run', 'Nope', 'Ride'], waitForWhoop: true })).toEqual({
      name: 'Notes',
      trigger: 'activity_uploaded',
      sports: ['Ride', 'Run'],
      waitForWhoop: true,
    });
    // Only upload tasks wait for Whoop.
    expect(validateRoutineFields({ name: 'Check-in', trigger: 'whoop_recovery', sports: [], waitForWhoop: true })).toMatchObject({ waitForWhoop: false });
    expect(validateRoutineFields({ name: ' ', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: false })).toBe('Give the task a name.');
    expect(validateRoutineFields({ name: 'X', trigger: 'activity_uploaded', sports: ['Nope'], waitForWhoop: false })).toBe('Pick at least one sport.');
  });
});
