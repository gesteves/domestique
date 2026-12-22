/**
 * The metrics the views draw, each with its one color. A metric keeps its
 * color in every view (power is violet in the workout chart and the power
 * curve alike), and two metrics never share one. Colors are CSS variables
 * from view.css, validated together with the dataviz palette checks.
 */
export interface MetricStyle {
  label: string;
  color: string;
}

export const METRICS = {
  power: { label: 'Power', color: 'var(--power)' },
  heart_rate: { label: 'Heart rate', color: 'var(--heart-rate)' },
  speed: { label: 'Speed', color: 'var(--speed)' },
  pace: { label: 'Pace', color: 'var(--speed)' },
  cadence: { label: 'Cadence', color: 'var(--cadence)' },
  fitness: { label: 'Fitness', color: 'var(--fitness)' },
  fatigue: { label: 'Fatigue', color: 'var(--fatigue)' },
  form: { label: 'Form', color: 'var(--ink)' },
  temperature: { label: 'Temperature', color: 'var(--temperature)' },
  precipitation: { label: 'Precipitation', color: 'var(--precipitation)' },
  wind: { label: 'Wind', color: 'var(--wind)' },
  air_quality: { label: 'Air quality', color: 'var(--ink)' },
} satisfies Record<string, MetricStyle>;

export type MetricName = keyof typeof METRICS;

/**
 * Workout channels in panel order. The order is part of the palette check:
 * stacked, heart rate's red sits beside speed's aqua, never cadence's amber.
 */
export const WORKOUT_CHANNELS = ['power', 'heart_rate', 'speed', 'pace', 'cadence'] as const;
export type WorkoutChannel = (typeof WORKOUT_CHANNELS)[number];

/** Which channel a sport leads with. */
export function leadChannel(activityType: string | undefined, available: string[]): WorkoutChannel {
  const sport = (activityType ?? '').toLowerCase();
  const prefer: WorkoutChannel[] = sport.includes('run')
    ? ['pace', 'heart_rate', 'power']
    : sport.includes('swim')
      ? ['heart_rate', 'pace']
      : ['power', 'heart_rate', 'speed'];
  return prefer.find((c) => available.includes(c)) ?? (WORKOUT_CHANNELS.find((c) => available.includes(c)) as WorkoutChannel) ?? 'heart_rate';
}
