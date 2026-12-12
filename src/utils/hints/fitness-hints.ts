/**
 * Hint generators for fitness and training load tools.
 * These hints guide the LLM on what other tools to call for deeper analysis.
 */

import type { HintGenerator } from '../hints.js';
import type {
  PowerCurvesResponse,
  PaceCurvesResponse,
  EfficiencyTrendsResponse,
  CompareWorkoutsResponse,
} from '../../types/index.js';

/**
 * Hint for power curve analysis.
 * Guides LLM to check settings if there are improvements.
 */
export const powerCurveProgressHint: HintGenerator<PowerCurvesResponse> = (data) => {
  if (!data.comparison) {
    return (
      `To compare power curves between periods, call this tool again with compare_to_oldest and ` +
      `compare_to_newest parameters to see progress over time.`
    );
  }

  const improvements = data.comparison.changes.filter((c) => c.improved && parseFloat(c.change_percent) >= 3);
  if (improvements.length > 0) {
    return (
      `Significant power improvements detected. Use get_sports_settings with sports=['cycling'] to check ` +
      `if FTP should go up; if so, confirm the new value with the athlete, then set it with update_sports_settings.`
    );
  }

  return undefined;
};

/**
 * Hint for pace curve analysis.
 * Guides LLM to check settings if there are improvements.
 */
export const paceCurveProgressHint: HintGenerator<PaceCurvesResponse> = (data) => {
  if (!data.comparison) {
    return (
      `To compare pace curves between periods, call this tool again with compare_to_oldest and ` +
      `compare_to_newest parameters to see progress over time.`
    );
  }

  // For pace, an improvement is a *faster* time, so change_percent is
  // negative; compare its magnitude.
  const improvements = data.comparison.changes.filter(
    (c) => c.improved && Math.abs(parseFloat(c.change_percent)) >= 3
  );
  if (improvements.length > 0) {
    const sport = data.sport === 'swimming' ? 'swimming' : 'running';
    return (
      `Significant pace improvements detected. Use get_sports_settings with sports=['${sport}'] to check ` +
      `if threshold pace should be faster; if so, confirm the new value with the athlete, then set it with update_sports_settings.`
    );
  }

  return undefined;
};

/** Too few sessions to read a trend from. */
export const efficiencyTrendsHint: HintGenerator<EfficiencyTrendsResponse> = (data) => {
  if (data.sessions.length >= 4) return undefined;
  return data.steady_only
    ? `Only ${data.sessions.length} steady session(s) with efficiency data in this range, too few for a trend. ` +
        `Widen the range, or call again with steady_only: false to include every session (less comparable).`
    : `Only ${data.sessions.length} session(s) with efficiency data in this range, too few for a trend. Widen the range.`;
};

/** No earlier executions found. */
export const compareWorkoutsHint: HintGenerator<CompareWorkoutsResponse> = (data) => {
  if (data.previous.length > 0) return undefined;
  const variants = data.include_variants
    ? ''
    : ' Call again with include_variants: true to also match its harder and easier variants (e.g. "+2" or "-1").';
  return (
    `No earlier executions of "${data.workout}" in the ${data.lookback_days} days before this one.` +
    `${variants} A longer lookback_days may find more.`
  );
};
