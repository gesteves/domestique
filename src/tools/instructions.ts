/** Which optional tools an athlete has, so the instructions name only those. */
export interface InstructionsContext {
  hasWhoop: boolean;
  hasTrainerRoad: boolean;
  hasCoach: boolean;
}

/**
 * The server's instructions: what no single tool description can say, such as
 * what Domestique covers and how its tools fit together. Clients that load
 * tools on demand see only this and the tool names at first. Facts, not
 * policy, as in tool descriptions (see .claude/rules/tool-output.md), and
 * under 2,048 characters, where older Claude Code versions cut it.
 */
export function buildInstructions({ hasWhoop, hasTrainerRoad, hasCoach }: InstructionsContext): string {
  const planned = hasTrainerRoad ? 'TrainerRoad and Intervals.icu' : 'Intervals.icu';
  return [
    `Domestique has one athlete's endurance training data (cycling, running, swimming, strength): completed and planned workouts, races, training load and form, power, pace and heart rate bests, wellness${hasWhoop ? ', Whoop recovery, sleep and strain' : ''}, and calendar notes such as illness and holidays. It can also plan workouts, log activities and wellness, and edit the calendar, all in Intervals.icu.`,

    `Where to start: get_todays_summary for today, get_period_review for a week, month or year, get_activity_history for past workouts in a date range, search_activities to find a workout by name or intervals, get_upcoming_activities for what's planned.`,

    `Completed and planned workouts are different things with different IDs. A completed one is an activity: its \`id\` is the \`activity_id\` of get_workout_details, get_activity_streams and update_activity. A planned one is a calendar event: its \`id\` is the \`event_id\` of update_workout and delete_workout. Notes, sick days and races are events too, changed with update_calendar_event and delete_calendar_event.`,

    ...(hasTrainerRoad
      ? [`Planned workouts are merged from ${planned}. Only the Intervals.icu copy can be changed: a workout with \`source\` trainerroad lists it in \`also_planned_in\`.`]
      : []),

    ...(hasWhoop
      ? [`HRV, resting heart rate and sleep can come from both Whoop and Intervals.icu, where another device may have recorded them, so the two can differ. Whoop's strain and Intervals.icu's load are different scales.`]
      : []),

    `What the write tools save appears as the athlete's own${hasCoach ? ', except post_coach_comment and create_coach_note, which write as the coach' : ''}.`,

    `Dates are in the athlete's timezone and values in the athlete's units. Date arguments take YYYY-MM-DD or phrases like "last Monday". List tools leave out detail that get_workout_details has.`,
  ].join('\n\n');
}
