import { describe, it, expect } from 'vitest';
import { formSections } from '../../src/utils/form-workout.js';
import { plannedSteps } from '../../src/utils/planned-steps.js';

describe('plannedSteps', () => {
  const texts = (steps: unknown[]) => plannedSteps({ steps: steps as never })?.steps?.map((s) => ('reps' in s ? s.reps : s.target?.text));

  it('writes targets in the unit they were planned in', () => {
    expect(texts([{ duration: 60, pace: { start: 285, end: 275, units: 'secs/km' } }])).toEqual(['4:35–4:45/km']);
    expect(texts([{ duration: 60, pace: { value: 360, units: 'secs/km' } }])).toEqual(['6:00/km']);
    expect(texts([{ duration: 60, power: { start: 200, end: 240, units: 'w' } }])).toEqual(['200–240 W']);
    expect(texts([{ duration: 60, power: { value: 95, units: '%ftp' } }])).toEqual(['95% FTP']);
    expect(texts([{ duration: 60, pace: { value: 2, units: 'pace_zone' } }])).toEqual(['Zone 2']);
    expect(texts([{ duration: 60, hr: { start: 80, end: 85, units: '%lthr' } }])).toEqual(['80–85% of threshold HR']);
    expect(texts([{ duration: 60, pace: { start: 0, end: 72, units: '%pace' } }])).toEqual(['Up to 72% of threshold pace']);
  });

  it('keeps the direction of a ramp', () => {
    const result = plannedSteps({ steps: [{ duration: 600, ramp: true, power: { start: 50, end: 40, units: '%ftp' } } as never] });
    expect(result?.steps).toEqual([{ duration: 600, ramp: true, target: { from: 50, to: 40, text: '50 to 40% FTP' } }]);
  });

  it('names warm-ups and cool-downs, and drops the count from a repeat’s name', () => {
    const result = plannedSteps({
      steps: [{ duration: 60, warmup: true } as never, { reps: 5, text: 'Main Set 5x', steps: [{ duration: 60 }] }, { duration: 60, cooldown: true } as never],
    });
    expect(result?.steps).toMatchObject([{ name: 'Warm-up' }, { name: 'Main Set', reps: 5 }, { name: 'Cool-down' }]);
  });

  it('has no axis for mixed units, for steps with no duration, or with no targets', () => {
    const watts = { duration: 60, power: { value: 200, units: 'w' } };
    expect(plannedSteps({ steps: [watts] })?.axis).toEqual({ metric: 'power', scale: 'watts', unit: ' W' });
    expect(plannedSteps({ steps: [watts, { duration: 60, power: { value: 95, units: '%ftp' } }] })?.axis).toBeUndefined();
    expect(plannedSteps({ steps: [watts, { distance: 400 }] })?.axis).toBeUndefined();
    expect(plannedSteps({ steps: [{ duration: 60 }] })?.axis).toBeUndefined();
  });

  it('gives up on a unit it doesn’t know, rather than misreading it', () => {
    expect(plannedSteps({ steps: [{ duration: 60, power: { value: 90, units: '%mmp' } }] })).toBeUndefined();
    expect(plannedSteps({ steps: [] })).toBeUndefined();
    expect(plannedSteps(null)).toBeUndefined();
  });
});

describe('formSections', () => {
  it('adds up each set, rounds included', () => {
    expect(formSections('Main Set (2 rounds)\n4 × 100 freestyle at strong effort\n50 kick drill')).toEqual([
      { header: 'Main Set (2 rounds)', distance: 900, lines: ['4 × 100 freestyle at strong effort', '50 kick drill'] },
    ]);
  });

  it('is null for anything else', () => {
    expect(formSections('- Warmup 10m 60%')).toBeNull();
    expect(formSections('')).toBeNull();
  });
});
