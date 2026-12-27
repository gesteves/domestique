/**
 * Reads a swim workout written in the syntax FORM goggles import.
 *
 * Intervals.icu doesn't send planned swims to FORM, so a swim event holds text
 * the athlete pastes into the FORM app's "Create from text". Intervals.icu
 * finds no steps in that text, so nothing there catches a bad conversion:
 * `create_workout` and `update_workout` check it here before saving, and use
 * the result for the `planned` summary.
 *
 * The syntax is described in `src/prompts/swimming-workout-structure.md`.
 */

import { ToolInputError } from '../errors/index.js';
import type { PlannedWorkoutSummary } from './workout-check.js';

/** A section header, optionally with rounds: `Main Set (4 rounds)`. */
const SECTION = /^(?:Warm-Up Set|Pre-Set|Drill Set|Main Set|Post-Set|Warm-Down Set)(?: \((\d+) rounds?\))?$/i;

/** An entry: optional reps, a distance, and the rest of the line. */
const ENTRY = /^(?:(\d+)\s*[×x]\s*)?(\d+)(?:m|yds?)?(?:\s+(.*))?$/i;

/** What follows the number when it is a time (`25 min easy`), not a distance. */
const TIME_UNIT = /^(?:h|hrs?|hours?|min|mins|minutes?|s|secs?|seconds?)\b/i;

/** Any way the syntax states how hard an entry is. */
const EFFORT = /\beffort\b|\bdescending\b|\bpace\b|\bin Z\d|\bas \d+/i;

/** Every pool FORM text is written for has lengths of 25 or 50. */
const DISTANCE_STEP = 25;

export interface FormSection {
  header: string;
  /** Total distance, rounds included, in the pool's own unit. */
  distance: number;
  lines: string[];
}

/**
 * FORM text as sections, for the planned workout view. Null when it isn't
 * FORM text, such as a swim written in Intervals.icu's own syntax.
 */
export function formSections(text: string): FormSection[] | null {
  const sections: FormSection[] = [];
  let rounds = 1;
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!line) continue;
    const header = SECTION.exec(line);
    if (header) {
      rounds = header[1] ? Number(header[1]) : 1;
      sections.push({ header: line, distance: 0, lines: [] });
      continue;
    }
    const section = sections.at(-1);
    const entry = ENTRY.exec(line);
    if (!section || !entry) return null;
    section.distance += rounds * (entry[1] ? Number(entry[1]) : 1) * Number(entry[2]);
    section.lines.push(line);
  }
  return sections.length > 0 ? sections : null;
}

/**
 * Check FORM text and summarize it: the total distance, and the entries with
 * no effort. The text doesn't say whether the pool is in meters or yards, so
 * the distance is labeled the way the FORM app does.
 *
 * @throws ToolInputError naming each line that isn't valid.
 */
export function summarizeFormWorkout(text: string): PlannedWorkoutSummary {
  const problems: string[] = [];
  const withoutEffort: string[] = [];
  let section: { header: string; rounds: number } | undefined;
  let total = 0;

  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!line) continue;

    const header = SECTION.exec(line);
    if (header) {
      section = { header: line, rounds: header[1] ? Number(header[1]) : 1 };
      continue;
    }

    const entry = ENTRY.exec(line);
    const detail = entry?.[3] ?? '';
    if (!entry || TIME_UNIT.test(detail)) {
      problems.push(`"${line}" has no distance`);
      continue;
    }
    if (!section) {
      problems.push(`"${line}" isn't in a section`);
      continue;
    }
    const distance = Number(entry[2]);
    if (distance === 0 || distance % DISTANCE_STEP !== 0) {
      problems.push(`"${line}" isn't a multiple of ${DISTANCE_STEP}`);
      continue;
    }

    total += section.rounds * (entry[1] ? Number(entry[1]) : 1) * distance;
    if (!EFFORT.test(detail)) {
      withoutEffort.push(section.rounds > 1 ? `${line} (in "${section.header}")` : line);
    }
  }

  if (problems.length === 0 && total === 0) problems.push('it has no swims');
  if (problems.length > 0) {
    throw new ToolInputError(
      `The converted swim can't be imported into FORM, so nothing was saved: ${problems.join('; ')}. ` +
      `Rephrase \`structure\` so every step has a distance that is a multiple of ${DISTANCE_STEP}, and try again. Converted text:\n${text}`
    );
  }

  return {
    distance: `${total} m/yd`,
    ...(withoutEffort.length > 0 ? { steps_without_target: withoutEffort } : {}),
  };
}
