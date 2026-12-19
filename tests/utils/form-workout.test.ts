import { describe, it, expect } from 'vitest';
import { summarizeFormWorkout } from '../../src/utils/form-workout.js';
import { loadPrompt } from '../../src/utils/load-prompt.js';

describe('summarizeFormWorkout', () => {
  it('totals reps and rounds', () => {
    const summary = summarizeFormWorkout(
      'Warm-Up Set\n200 choice at easy effort\n\nMain Set (3 rounds)\n2 × 100 freestyle at fast effort on 15s rest\n50 freestyle at easy effort\n\nWarm-Down Set\n100 choice at easy effort'
    );
    expect(summary).toEqual({ distance: '1050 m/yd' });
  });

  it('lists entries without an effort, with their rounds', () => {
    const summary = summarizeFormWorkout(
      'Warm-Up Set\n200 choice\n\nMain Set (2 rounds)\n4 × 50 freestyle on 20s rest\n100 freestyle at easy effort'
    );
    expect(summary.steps_without_target).toEqual(['200 choice', '4 × 50 freestyle on 20s rest (in "Main Set (2 rounds)")']);
  });

  it.each([
    '100 freestyle building effort',
    '4 × 50 freestyle descending on 20s rest',
    '200 freestyle at 7/10 effort',
    '200 freestyle in Z2',
    '10 × 100 freestyle at 1:40 pace on 1:55',
    '4 × 150 freestyle as 50 max 100 easy on 15s rest',
    '4 x 50m 6-kick switch drill at easy effort with fins',
  ])('reads an effort in "%s"', (entry) => {
    expect(summarizeFormWorkout(`Main Set\n${entry}`).steps_without_target).toBeUndefined();
  });

  it.each([
    ['a step with only a time', 'Main Set\n25 min easy', /"25 min easy" has no distance/],
    ['a clock time', 'Main Set\n1:45 freestyle', /has no distance/],
    ['prose', 'Main Set\nSwim smoothly', /"Swim smoothly" has no distance/],
    ['an odd distance', 'Main Set\n4 × 60 freestyle at easy effort', /isn't a multiple of 25/],
    ['an entry outside a section', '200 choice at easy effort', /isn't in a section/],
    ['a workout with no swims', 'Main Set', /it has no swims/],
  ])('refuses %s', (_name, text, message) => {
    expect(() => summarizeFormWorkout(text)).toThrow(message);
  });

  it('reads every complete example in the prompt, at its stated distance', () => {
    const examples = [
      ...loadPrompt('swimming-workout-structure.md').matchAll(/^### .+ \(([\d,]+)m\)\n\n```\n([\s\S]*?)\n```/gm),
    ];
    expect(examples.length).toBeGreaterThan(5);
    for (const [, meters, text] of examples) {
      expect(summarizeFormWorkout(text)).toEqual({ distance: `${meters.replace(',', '')} m/yd` });
    }
  });
});
