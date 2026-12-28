import { describe, it, expect } from 'vitest';
import { loadPrompt } from '../../src/utils/load-prompt.js';

// Intervals.icu reads `60^ Halfway<!> 3m 75%` as a timed message, but not
// `60^Halfway`, and without `<!>` it takes numbers in a message for the step's
// duration or target. Claude API copies the examples, so they have to be right.
describe.each(['cycling-workout-structure.md', 'running-workout-structure.md'])('timed messages in %s', (file) => {
  const steps = [...loadPrompt(file).matchAll(/```\n([\s\S]*?)```/g)]
    .flatMap((block) => block[1].split('\n'))
    .filter((line) => line.startsWith('- ') && line.includes('^'));

  it('has examples', () => {
    expect(steps.length).toBeGreaterThan(0);
  });

  it.each(steps)('%s', (step) => {
    expect(step).not.toMatch(/\^(?! )/);
    expect(step).toMatch(/^- [^<]*\d+\^ [^<]*<!> \d/);
  });
});
