import { describe, expect, it } from 'vitest';
import { formatRecordedCadence } from '../../src/utils/recorded-cadence.js';

describe('formatRecordedCadence', () => {
  it.each(['Run', 'VirtualRun', 'TrailRun', 'Running', 'Walk', 'Hike'])('counts both legs for %s', (type) => {
    expect(formatRecordedCadence(94, type)).toBe('188 spm');
  });

  it('doubles before rounding', () => {
    expect(formatRecordedCadence(87.3, 'Run')).toBe('175 spm');
  });

  it('leaves bike cadence and swim stroke rate alone', () => {
    expect(formatRecordedCadence(88, 'VirtualRide')).toBe('88 rpm');
    expect(formatRecordedCadence(28, 'Swim')).toBe('28 spm');
  });
});
