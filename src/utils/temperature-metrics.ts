/**
 * Stream data response from Intervals.icu API for temperature.
 */
interface StreamDataPoint {
  type: string;
  data: number[];
}

/**
 * Temperature metrics calculated from stream data
 */
export interface TemperatureMetrics {
  min_ambient_temperature: number;
  max_ambient_temperature: number;
  median_ambient_temperature: number;
  start_ambient_temperature: number;
  end_ambient_temperature: number;
}

/**
 * Parse stream data response from Intervals.icu API for temperature.
 *
 * @param streams - Array of stream data from the API
 * @returns Object with time and temp arrays, or null if temperature data not available
 */
export function parseTemperatureStreams(
  streams: StreamDataPoint[]
): { time: number[]; temp: number[] } | null {
  const timeStream = streams.find((s) => s.type === 'time');
  const tempStream = streams.find((s) => s.type === 'temp');

  if (!timeStream || !tempStream) {
    return null;
  }

  return {
    time: timeStream.data,
    temp: tempStream.data,
  };
}

/**
 * Calculate comprehensive temperature metrics from activity stream data.
 *
 * @param timeData - Array of time values in seconds
 * @param tempData - Array of temperature values in Celsius (aligned with timeData)
 * @returns Temperature metrics including min, max, median, start, and end
 */
export function calculateTemperatureMetrics(
  timeData: number[],
  tempData: number[]
): TemperatureMetrics {
  if (timeData.length !== tempData.length) {
    throw new Error('Time and temperature data arrays must have the same length');
  }

  // Streams can carry null gaps (sensor dropouts): leave them out, or they
  // count as 0 °C. A loop, not Math.min(...), which overflows the stack on
  // very long streams.
  const recorded = tempData.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  let minTemp = recorded.length > 0 ? Infinity : 0;
  let maxTemp = recorded.length > 0 ? -Infinity : 0;
  for (const v of recorded) {
    if (v < minTemp) minTemp = v;
    if (v > maxTemp) maxTemp = v;
  }

  // Calculate median temperature
  // Median is more robust to outliers and brief temperature changes (e.g., air temp during transitions)
  let medianTemp = 0;
  if (recorded.length > 0) {
    const sorted = [...recorded].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    medianTemp = sorted.length % 2 === 0
      ? (sorted[mid - 1] + sorted[mid]) / 2
      : sorted[mid];
  }

  // Start is the first recorded value, end the last
  const startTemp = recorded.length > 0 ? recorded[0] : 0;
  const endTemp = recorded.length > 0 ? recorded[recorded.length - 1] : 0;

  return {
    min_ambient_temperature: Math.round(minTemp * 10) / 10, // Round to 1 decimal
    max_ambient_temperature: Math.round(maxTemp * 10) / 10, // Round to 1 decimal
    median_ambient_temperature: Math.round(medianTemp * 10) / 10, // Round to 1 decimal
    start_ambient_temperature: Math.round(startTemp * 10) / 10, // Round to 1 decimal
    end_ambient_temperature: Math.round(endTemp * 10) / 10, // Round to 1 decimal
  };
}
