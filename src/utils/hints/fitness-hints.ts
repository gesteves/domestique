/**
 * Hint generators for fitness and training load tools.
 * These hints guide the LLM on what other tools to call for deeper analysis.
 */

import type { HintGenerator } from '../hints.js';
import type {
  PowerCurvesResponse,
  PaceCurvesResponse,
} from '../../types/index.js';

/**
 * Hint for power curve analysis.
 * Points at the current settings if there are improvements.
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
      `Best power is up 3% or more on the comparison period for at least one duration. get_sports_settings ` +
      `with sports=['cycling'] has the current FTP and power zones.`
    );
  }

  return undefined;
};

/**
 * Hint for pace curve analysis.
 * Points at the current settings if there are improvements.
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
      `Best times are 3% or more faster than in the comparison period for at least one distance. ` +
      `get_sports_settings with sports=['${sport}'] has the current threshold pace and pace zones.`
    );
  }

  return undefined;
};
