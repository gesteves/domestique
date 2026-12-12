import { describe, it, expect } from 'vitest';
import { CURVE_VIEW_POINTS, curveViewSeries, paceUnit, thinCurve, toPace } from '../../src/utils/curve-view.js';
import { runWithUnitPreferences } from '../../src/utils/unit-context.js';

/** A mean-max curve sampled every second from 1 s to `n` s. */
function curve(n: number) {
  const x = Array.from({ length: n }, (_, i) => i + 1);
  return { x, y: x.map((s) => Math.round(1000 / Math.sqrt(s))), activity_ids: x.map((s) => `i${s}`) };
}

describe('thinCurve', () => {
  it('thins to about the requested count, log-spaced, keeping the ends', () => {
    const thin = thinCurve(curve(7200), 50);
    expect(thin.x.length).toBeLessThanOrEqual(50);
    expect(thin.x.length).toBeGreaterThan(30);
    expect(thin.x[0]).toBe(1);
    expect(thin.x[thin.x.length - 1]).toBe(7200);
    // Log spacing: as many points under a minute as over 20 minutes, roughly.
    expect(thin.x.filter((x) => x <= 60).length).toBeGreaterThan(thin.x.filter((x) => x >= 1200).length / 2);
  });

  it('keeps the canonical durations the view marks', () => {
    const thin = thinCurve(curve(7200), 20, [5, 60, 300, 1200]);
    for (const x of [5, 60, 300, 1200]) expect(thin.x).toContain(x);
  });

  it('keeps each point’s activity, and drops empty values', () => {
    const points = { x: [1, 2, 3], y: [500, 0, 400], activity_ids: ['a', 'b', 'c'] };
    expect(thinCurve(points, 10)).toEqual({ x: [1, 3], y: [500, 400], activity_ids: ['a', 'c'] });
  });

  it('returns an empty curve for no data', () => {
    expect(thinCurve({ x: [], y: [], activity_ids: [] })).toEqual({ x: [], y: [], activity_ids: [] });
  });

  it('defaults to CURVE_VIEW_POINTS', () => {
    expect(thinCurve(curve(20000)).x.length).toBeLessThanOrEqual(CURVE_VIEW_POINTS);
  });
});

describe('pace conversion', () => {
  const metric = { system: 'metric' } as never;
  const imperial = { system: 'imperial' } as never;

  it('converts time over a distance to seconds per km, mile, 100 m or 100 yd', () => {
    runWithUnitPreferences(metric, () => {
      expect(toPace(1500, 5000, false)).toBe(300);
      expect(toPace(90, 100, true)).toBe(90);
      expect(paceUnit(false)).toBe('/km');
      expect(paceUnit(true)).toBe('/100m');
    });
    runWithUnitPreferences(imperial, () => {
      expect(toPace(1500, 5000, false)).toBeCloseTo(482.8, 1);
      expect(toPace(90, 100, true)).toBeCloseTo(82.3, 1);
      expect(paceUnit(false)).toBe('/mi');
      expect(paceUnit(true)).toBe('/100yd');
    });
  });

  it('turns a pace curve’s times into paces', () => {
    const points = { x: [1000, 5000], y: [270, 1500], activity_ids: ['a', 'b'] };
    const series = runWithUnitPreferences(metric, () =>
      curveViewSeries('pace', points, { start_date: '2026-09-01', end_date: '2026-12-01' }, [])
    );
    expect(series).toEqual({ start_date: '2026-09-01', end_date: '2026-12-01', x: [1000, 5000], y: [270, 300], activity_ids: ['a', 'b'] });
  });
});
