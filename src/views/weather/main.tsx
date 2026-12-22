import { useMemo, useState } from 'react';
import { ticks } from 'd3-array';
import { mountView } from '../shared/mount.js';
import { useView } from '../shared/use-view.js';
import { LineChart, useWidth, type Scales } from '../shared/chart.js';
import { METRICS } from '../shared/metrics.js';
import { longDay, parseClockTime, parseDay, parseNumber, parseUnit, round, shortDay } from '../shared/format.js';
import { Header, Notice, Readouts, Segmented, Skeleton, Status, ViewRoot, type ReadoutItem } from '../shared/ui.js';

interface AirQuality {
  aqi: number;
  category?: string;
  index_display_name?: string;
}

interface Conditions {
  condition?: string;
  temperature?: string;
  temperature_apparent?: string;
  precipitation_amount?: string;
  precipitation_chance?: string;
  precipitation_type?: string;
  thunderstorm_probability?: string;
  uv_index?: number;
  wind_direction?: string;
  wind_speed?: string;
  wind_gust?: string;
  air_quality?: AirQuality;
}

export interface Hour extends Conditions {
  forecast_start?: string;
}

interface Alert {
  title?: string;
  description?: string;
  event_type?: string;
  severity?: string;
  expiration_time?: string;
}

export interface Forecast {
  location?: string;
  forecast_date?: string;
  current_conditions?: Conditions | null;
  daily_summary?: {
    condition?: string;
    temperature_max?: string;
    temperature_min?: string;
    sun_events?: { sunrise?: string; sunset?: string };
  };
  hourly_forecast?: Hour[];
  alerts?: Alert[];
  pollen?: { universal_pollen_index: Array<{ value: number; category?: string; pollen_types?: string[]; plants?: string[] }> };
}

interface Output {
  forecasts?: Forecast[];
}

const DISPLAY_MODES = ['inline'] as const;

export function WeatherView() {
  const view = useView<{ date?: string; location?: string }, Output>('weather', [...DISPLAY_MODES]);
  const [selected, setSelected] = useState(0);

  if (view.failure) {
    return (
      <ViewRoot mode="inline">
        <Notice tone="error">{view.failure}</Notice>
      </ViewRoot>
    );
  }
  if (!view.output) {
    return (
      <ViewRoot mode="inline" busy>
        <Skeleton height={20} width={200} />
        <Skeleton height={44} />
        <Skeleton height={300} />
      </ViewRoot>
    );
  }

  const forecasts = view.output.forecasts ?? [];
  const forecast = forecasts[selected] ?? forecasts[0];
  if (!forecast) {
    return (
      <ViewRoot mode="inline">
        <Notice>No forecast came back. Ask about a specific place, or check the weather locations in your Intervals.icu settings.</Notice>
      </ViewRoot>
    );
  }

  const hours = forecast.hourly_forecast ?? [];
  const day = parseDay(forecast.forecast_date);
  const condition = forecast.current_conditions?.condition ?? forecast.daily_summary?.condition;
  const storms = thunderstorms(hours);
  const chartsAir = hours.length > 1 && hasPoorAir(hours);
  const details = [chartsAir ? null : airQualityLine(forecast), pollenLine(forecast)].filter(Boolean).join(' ');

  return (
    <ViewRoot mode="inline">
      <Header
        title={forecast.location ?? 'Weather forecast'}
        subtitle={[day != null ? longDay(day) : null, condition].filter(Boolean).join('. ')}
      />
      {forecasts.length > 1 && (
        <div className="controls places">
          <Segmented
            label="Location"
            choices={forecasts.map((f, i) => ({ value: String(i), label: placeLabel(forecasts, i) }))}
            value={String(forecasts.indexOf(forecast))}
            onChange={(value) => setSelected(Number(value))}
          />
        </div>
      )}
      {(forecast.alerts ?? []).map((alert, i) => (
        <AlertRow key={`${selected}-${i}`} alert={alert} day={day} />
      ))}
      {storms && (
        <p className="storms">
          <Status tone="caution">Thunderstorms possible</Status> <span>{storms}</span>
        </p>
      )}
      <Readouts items={readouts(forecast)} />
      {/* One hour left in the day is a point, not a chart: the readouts cover it. */}
      {hours.length > 1 && <HourlyPanels key={selected} hours={hours} sun={forecast.daily_summary?.sun_events} />}
      {details && <p className="subtitle">{details}</p>}
    </ViewRoot>
  );
}

/** "Jackson Hole" for "Jackson Hole, Wyoming", unless another place shares the short name. */
function placeLabel(forecasts: Forecast[], index: number): string {
  const full = forecasts[index].location ?? `Location ${index + 1}`;
  const short = full.split(',')[0];
  return forecasts.some((f, i) => i !== index && f.location?.split(',')[0] === short) ? full : short;
}

/** An alert's name and end, with its full text a tap away. */
function AlertRow({ alert, day }: { alert: Alert; day: number | null }) {
  const severe = /extreme|severe/i.test(alert.severity ?? '');
  const ends = parseClockTime(alert.expiration_time);
  const endDay = parseDay(alert.expiration_time);
  const until = ends ? `Until ${ends}${endDay != null && endDay !== day ? `, ${shortDay(endDay)}` : ''}` : null;
  const heading = (
    <>
      <Status tone={severe ? 'critical' : 'caution'}>{alert.title ?? alert.event_type ?? 'Weather alert'}</Status>
      {until && <span className="until">{until}</span>}
    </>
  );
  if (!alert.description) return <div className="weather-alert">{heading}</div>;
  return (
    <details className="weather-alert">
      <summary>{heading}</summary>
      <p>{alert.description}</p>
    </details>
  );
}

/**
 * Five readouts at most. Rain, gusts and UV are the peaks of the hours charted
 * below, not the daily summary's: that covers the daytime only, so in the
 * evening it would describe hours already gone.
 */
export function readouts(forecast: Forecast): ReadoutItem[] {
  const items: ReadoutItem[] = [];
  const hours = forecast.hourly_forecast ?? [];
  const now = forecast.current_conditions;
  const daily = forecast.daily_summary;

  if (now?.temperature) {
    items.push({
      label: 'Now',
      value: degrees(now.temperature),
      note: now.temperature_apparent ? `Feels like ${degrees(now.temperature_apparent)}` : undefined,
    });
  }
  if (daily?.temperature_max) {
    items.push({
      label: 'High',
      value: degrees(daily.temperature_max),
      note: daily.temperature_min ? `Low ${degrees(daily.temperature_min)}` : undefined,
    });
  }
  const chance = peak(hours, (h) => parseNumber(h.precipitation_chance));
  if (chance) {
    items.push({
      label: precipitationLabel(hours),
      value: round(chance.value, 0),
      unit: '%',
      note: chance.value > 0 ? `Peak at ${hourLabel(chance.hour)}` : undefined,
    });
  }
  const gust = peak(hours, (h) => parseNumber(h.wind_gust));
  if (gust) {
    items.push({ label: 'Gusts', value: round(gust.value, 0), unit: parseUnit(gust.hour.wind_gust), note: `Peak at ${hourLabel(gust.hour)}` });
  }
  const uv = peak(hours, (h) => h.uv_index ?? null);
  if (uv && uv.value > 0) {
    items.push({ label: 'UV index', value: round(uv.value, 0), note: `${uvBand(uv.value)} at ${hourLabel(uv.hour)}` });
  }
  return items;
}

/** The first hour with the highest value. */
function peak(hours: Hour[], read: (hour: Hour) => number | null): { hour: Hour; value: number } | null {
  let best: { hour: Hour; value: number } | null = null;
  for (const hour of hours) {
    const value = read(hour);
    if (value != null && (!best || value > best.value)) best = { hour, value };
  }
  return best;
}

/**
 * The chance of thunderstorms worth mentioning, in percent. Google gives 10%
 * to any unsettled hour, midwinter snow included, so lower values say nothing.
 */
const STORM_CHANCE = 20;

const stormChance = (hour: Hour): number => parseNumber(hour.thunderstorm_probability) ?? 0;

/** When thunderstorms are possible, and how likely at most: "2 PM to 6 PM, up to 40%". */
export function thunderstorms(hours: Hour[]): string | null {
  const stormy = hours.flatMap((h, i) => (stormChance(h) >= STORM_CHANCE ? [i] : []));
  if (stormy.length === 0) return null;
  const first = stormy[0];
  const last = stormy[stormy.length - 1];
  // An hour's forecast runs to the start of the next one; the last runs to midnight.
  const end = hours[last + 1];
  const when = end ? `${hourLabel(hours[first])} to ${hourLabel(end)}` : first === 0 ? 'Through the end of the day' : `From ${hourLabel(hours[first])} on`;
  return `${when}, up to ${round(Math.max(...hours.map(stormChance)), 0)}%`;
}

/** The World Health Organization's UV bands. */
function uvBand(uv: number): string {
  if (uv < 3) return 'Low';
  if (uv < 6) return 'Moderate';
  if (uv < 8) return 'High';
  if (uv < 11) return 'Very high';
  return 'Extreme';
}

/** What the chance is of: rain or snow when the hours agree, otherwise precipitation. */
export function precipitationLabel(hours: Hour[]): string {
  const types = hours
    .filter((h) => (parseNumber(h.precipitation_chance) ?? 0) > 0)
    .map((h) => h.precipitation_type?.toLowerCase())
    .filter((t): t is string => !!t && t !== 'none');
  if (types.length > 0 && types.every((t) => t.includes('snow') && !t.includes('rain'))) return 'Chance of snow';
  if (types.every((t) => t.includes('rain') && !t.includes('snow') && !t.includes('freezing'))) return 'Chance of rain';
  return 'Chance of precipitation';
}

/** "18.6 °F" → "19°", with a true minus sign. */
function degrees(value: string | number): string {
  return `${round(parseNumber(value) ?? 0, 0).replace('-', '−')}°`;
}

/** An hour's start, short: "7 AM". */
function hourLabel(hour: Hour | undefined): string {
  return (parseClockTime(hour?.forecast_start) ?? '').replace(':00', '');
}

/** A clock time as minutes after midnight: "4:48 PM" → 1008. */
function clockMinutes(time: string | null): number | null {
  const match = time?.match(/^(\d{1,2}):(\d{2})\s?([AP])M$/);
  if (!match) return null;
  return ((Number(match[1]) % 12) + (match[3] === 'P' ? 12 : 0)) * 60 + Number(match[2]);
}

/**
 * Where a clock time falls on the hourly axis, or null when it's outside it.
 * Found through the hour it belongs to, so a clock change can't shift it.
 */
export function positionOf(time: string | undefined, hours: Hour[]): number | null {
  const at = clockMinutes(parseClockTime(time));
  if (at == null) return null;
  const index = hours.findIndex((h) => {
    const start = clockMinutes(parseClockTime(h.forecast_start));
    return start != null && at >= start && at < start + 60;
  });
  if (index === -1) return null;
  const position = index + (at - clockMinutes(parseClockTime(hours[index].forecast_start))!) / 60;
  return position <= hours.length - 1 ? position : null;
}

const TOP_SPACE = 14;

/** Temperature, rain, wind and (when it's poor) air quality on one time axis, so the hours can be weighed against each other. */
function HourlyPanels({ hours, sun }: { hours: Hour[]; sun?: { sunrise?: string; sunset?: string } }) {
  const [hover, setHover] = useState<number | null>(null);
  const [ref, width] = useWidth<HTMLElement>();
  const data = useMemo(() => {
    const read = (key: 'temperature' | 'temperature_apparent' | 'precipitation_chance' | 'thunderstorm_probability' | 'wind_speed' | 'wind_gust') =>
      hours.map((h) => parseNumber(h[key]));
    return {
      x: hours.map((_, i) => i),
      temperature: read('temperature'),
      apparent: read('temperature_apparent'),
      chance: read('precipitation_chance'),
      storms: read('thunderstorm_probability'),
      wind: read('wind_speed'),
      gust: read('wind_gust'),
      aqi: hours.map((h) => h.air_quality?.aqi ?? null),
      // Every third hour of the clock, so labels land on 6 AM, 9 AM, noon.
      ticks: hours.flatMap((h, i) => ((clockMinutes(parseClockTime(h.forecast_start)) ?? 1) % 180 === 0 ? [i] : [])),
    };
  }, [hours]);

  const at = hover != null ? hours[hover] : null;
  const temperatureUnit = parseUnit(hours.find((h) => h.temperature)?.temperature);
  const windUnit = parseUnit(hours.find((h) => h.wind_speed)?.wind_speed);
  const rainLabel = precipitationLabel(hours);
  // Drawn on the same days as the line of text about them.
  const stormy = thunderstorms(hours) != null;
  const aqiScale = scaleName(hours.find((h) => h.air_quality)?.air_quality);
  const usAqi = /\bUS\b/.test(aqiScale);
  const aqiMax = Math.max(1, ...data.aqi.map((v) => v ?? 0));
  const aqiTop = usAqi ? usAqiTop(aqiMax) : aqiMax;
  const windTop = Math.max(1, ...data.wind.map((v) => v ?? 0), ...data.gust.map((v) => v ?? 0));
  const has = (values: Array<number | null>) => values.some((v) => v != null);

  const sunrise = positionOf(sun?.sunrise, hours);
  const sunset = positionOf(sun?.sunset, hours);
  const night = ({ x, height }: Scales) => (
    <g fill="var(--terrain)">
      {sunrise != null && <rect x={0} width={x(sunrise)} y={0} height={height} />}
      {sunset != null && <rect x={x(sunset)} width={x(hours.length - 1) - x(sunset)} y={0} height={height} />}
    </g>
  );
  const sunLabels = ({ x, width }: Scales) => (
    <g className="direct-label">
      {sunrise != null && (
        <text x={x(sunrise)} y={-5} textAnchor={sideAnchor(x(sunrise), width)}>
          Sunrise {parseClockTime(sun?.sunrise)}
        </text>
      )}
      {sunset != null && (
        <text x={x(sunset)} y={-5} textAnchor={sideAnchor(x(sunset), width)}>
          Sunset {parseClockTime(sun?.sunset)}
        </text>
      )}
    </g>
  );

  // A phone fits a label every six hours of a full day, not every three.
  const sparse = width < 480 && hours.length > 12;
  const xTicks = sparse ? data.ticks.filter((i) => clockMinutes(parseClockTime(hours[i].forecast_start))! % 360 === 0) : data.ticks;
  const shared = { x: data.x, xTicks, formatX: (i: number) => hourLabel(hours[i]), hover, onHover: setHover };
  const panels = [
    has(data.temperature) && {
      id: 'temperature',
      heading: (
        <PanelLabel
          color={METRICS.temperature.color}
          label="Temperature"
          value={at?.temperature && degrees(at.temperature)}
          unit={temperatureUnit}
          second={has(data.apparent) ? { label: 'Feels like', value: at?.temperature_apparent && degrees(at.temperature_apparent) } : undefined}
        />
      ),
      chart: {
        label: `Temperature by hour, ${spread(data.temperature, (v) => degrees(v))}.${sunText(sun)}`,
        series: [
          { id: 'apparent', label: 'Feels like', color: 'var(--ink-3)', values: data.apparent, comparison: true, unit: temperatureUnit },
          { id: 'temperature', label: 'Temperature', color: METRICS.temperature.color, values: data.temperature, unit: temperatureUnit },
        ],
        height: 132,
        topSpace: sunrise != null || sunset != null ? TOP_SPACE : 0,
        over: sunLabels,
        yTickValues: wholeTicks(3),
        formatY: (v: number) => round(v, 0).replace('-', '−'),
      },
    },
    has(data.chance) && {
      id: 'chance',
      heading: (
        <PanelLabel
          color={METRICS.precipitation.color}
          // Short enough that a phone fits it beside the thunderstorms without wrapping.
          label={rainLabel.replace('Chance of precipitation', 'Precipitation')}
          value={at?.precipitation_chance}
          unit="%"
          after={at && (parseNumber(at.precipitation_amount) ?? 0) > 0 ? at.precipitation_amount : undefined}
          second={stormy ? { label: 'Thunderstorms', value: at?.thunderstorm_probability } : undefined}
        />
      ),
      chart: {
        label: `${rainLabel} by hour, ${spread(data.chance, (v) => `${round(v, 0)}%`)}${stormy ? ', with the chance of thunderstorms' : ''}.`,
        series: [
          ...(stormy
            ? [{ id: 'storms', label: 'Thunderstorms', color: 'var(--ink-3)', values: data.storms, comparison: true, unit: '%' }]
            : []),
          { id: 'chance', label: rainLabel, color: METRICS.precipitation.color, values: data.chance, fill: true, unit: '%' },
        ],
        height: 72,
        yDomain: [0, 100] as [number, number],
        yTickValues: () => [0, 50, 100],
        formatY: (v: number) => round(v, 0),
      },
    },
    has(data.wind) && {
      id: 'wind',
      heading: (
        <PanelLabel
          color={METRICS.wind.color}
          label="Wind"
          value={at?.wind_speed && round(parseNumber(at.wind_speed) ?? 0, 0)}
          unit={windUnit}
          after={at?.wind_direction ? `from ${at.wind_direction.replace(/^\d+°\s*/, '')}` : undefined}
          second={has(data.gust) ? { label: 'Gusts', value: at?.wind_gust && round(parseNumber(at.wind_gust) ?? 0, 0) } : undefined}
        />
      ),
      chart: {
        label: `Wind by hour, ${spread(data.wind, (v) => `${round(v, 0)} ${windUnit}`)}, with gusts.`,
        series: [
          { id: 'gust', label: 'Gusts', color: 'var(--ink-3)', values: data.gust, comparison: true, unit: windUnit },
          { id: 'wind', label: 'Wind', color: METRICS.wind.color, values: data.wind, unit: windUnit },
        ],
        height: 96,
        topSpace: TOP_SPACE,
        yDomain: [0, windTop] as [number, number],
        yTickValues: wholeTicks(2),
        formatY: (v: number) => round(v, 0),
        over: ({ x }: Scales) => <WindArrows hours={hours} at={data.ticks} x={x} />,
      },
    },
    hasPoorAir(hours) && {
      id: 'air',
      heading: (
        <PanelLabel
          color={METRICS.air_quality.color}
          label={aqiScale}
          value={at?.air_quality && String(at.air_quality.aqi)}
          after={at?.air_quality?.category?.replace(/ air quality/i, '').toLowerCase()}
        />
      ),
      chart: {
        label: `Air quality by hour, ${aqiScale} ${spread(data.aqi, (v) => round(v, 0))}.${isInverted(aqiScale) ? ' Higher is cleaner.' : ''}${usAqi ? ' Above 100 is unhealthy for sensitive groups.' : ''}`,
        series: [{ id: 'air', label: aqiScale, color: METRICS.air_quality.color, values: data.aqi }],
        height: usAqi ? 150 : 96,
        yDomain: [0, aqiTop] as [number, number],
        yTickValues: usAqi ? () => [0, ...US_AQI_BANDS.map((b) => b.to).filter((to) => to <= aqiTop)] : wholeTicks(3),
        formatY: (v: number) => round(v, 0),
        ...(usAqi ? { under: (scales: Scales) => <AqiBands scales={scales} values={data.aqi} top={aqiTop} /> } : {}),
      },
    },
  ].filter((p) => p !== false);
  if (panels.length === 0) return null;

  return (
    <section ref={ref} className="forecast-panels" aria-label="Hourly forecast">
      <p className="forecast-hour" aria-hidden="true">
        <strong>{at ? hourLabel(at) : 'Hour by hour'}</strong>
        {at?.condition && <span>{at.condition}</span>}
      </p>
      {panels.map((panel, i) => (
        <div key={panel.id}>
          {panel.heading}
          <LineChart {...shared} under={night} {...panel.chart} showXAxis={i === panels.length - 1} />
        </div>
      ))}
      <div className="visually-hidden">
        <HourlyTable hours={hours} rainLabel={rainLabel} />
      </div>
    </section>
  );
}

/**
 * A panel's name and legend. The values under the crosshair appear here, not in
 * a tooltip: one over a panel this short would cover it.
 */
function PanelLabel({
  color,
  label,
  value,
  unit,
  after,
  second,
}: {
  color: string;
  label: string;
  value?: string | null;
  unit?: string;
  after?: string;
  second?: { label: string; value?: string | null };
}) {
  return (
    <div className="panel-label" aria-hidden="true">
      <span>
        <i className="swatch" style={{ color }} /> {label}
        {value ? null : unit && ` (${unit})`} {value && <strong>{value}</strong>} {value && after}
      </span>
      {second && (
        <span>
          <i className="swatch dashed" /> {second.label} {second.value && <strong>{second.value}</strong>}
        </span>
      )}
    </div>
  );
}

/** Arrows pointing the way the wind blows, every third hour. */
function WindArrows({ hours, at, x }: { hours: Hour[]; at: number[]; x: (i: number) => number }) {
  return (
    <g fill="none" stroke="var(--ink-2)" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round">
      {at.map((i) => {
        const from = parseNumber(hours[i].wind_direction);
        if (from == null) return null;
        return <path key={i} d="M0 4.5V-4.5M-3 -1.5 0 -4.5 3 -1.5" transform={`translate(${x(i)},-9) rotate(${(from + 180) % 360})`} />;
      })}
    </g>
  );
}

/** The US index's bands. Other countries' indexes have their own numbers, so they get none. */
const US_AQI_BANDS = [
  { to: 50, name: 'Good', color: 'var(--aqi-good)' },
  { to: 100, name: 'Moderate', color: 'var(--aqi-moderate)' },
  { to: 150, name: 'Unhealthy for sensitive groups', short: 'Sensitive groups', color: 'var(--aqi-sensitive)' },
  { to: 200, name: 'Unhealthy', color: 'var(--aqi-unhealthy)' },
  { to: 300, name: 'Very unhealthy', color: 'var(--aqi-very-unhealthy)' },
  { to: 500, name: 'Hazardous', color: 'var(--aqi-hazardous)' },
];

/** The top of the band the day's worst hour falls in: whole bands, and at least the first two. */
export function usAqiTop(max: number): number {
  return Math.max(100, US_AQI_BANDS.find((b) => max <= b.to)?.to ?? Math.ceil(max / 100) * 100);
}

/** The bands behind the line, each named where the line leaves the most room. */
function AqiBands({ scales: { x, y, width }, values, top }: { scales: Scales; values: Array<number | null>; top: number }) {
  /** The line's height at a pixel, between hours too. */
  const lineAt = (px: number): number | null => {
    const at = x.invert(px);
    const a = values[Math.floor(at)];
    const b = values[Math.ceil(at)];
    return a == null || b == null ? null : y(a + (b - a) * (at - Math.floor(at)));
  };
  const spot = (name: string, from: number, to: number) => {
    const length = name.length * 6;
    let best = { left: 6, middle: to - 8, room: -1 };
    for (let left = 6; left + length <= width - 6; left += 12) {
      for (const middle of [from + 8, to - 8]) {
        let room = Infinity;
        for (let px = left - 4; px <= left + length + 4; px += 4) {
          const line = lineAt(px);
          if (line != null) room = Math.min(room, Math.abs(line - middle));
        }
        // Clear is clear: past that, the leftmost spot wins, so the names line up.
        room = Math.min(room, 10);
        if (room > best.room) best = { left, middle, room };
      }
    }
    return best;
  };
  return (
    <g>
      {US_AQI_BANDS.map((band, i) => {
        const low = US_AQI_BANDS[i - 1]?.to ?? 0;
        if (low >= top) return null;
        // Past 500 is still hazardous.
        const high = i === US_AQI_BANDS.length - 1 ? top : band.to;
        const from = y(high);
        const height = y(low) - from;
        const name = width < 480 && band.short ? band.short : band.name;
        const at = spot(name, from, from + height);
        return (
          <g key={band.name}>
            <rect x={0} width={width} y={from} height={height} fill={band.color} />
            {height >= 13 && (
              <text className="direct-label" style={{ fill: 'var(--ink)' }} x={at.left} y={at.middle} dy="0.35em">
                {name}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

function HourlyTable({ hours, rainLabel }: { hours: Hour[]; rainLabel: string }) {
  return (
    <table>
      <caption>Hourly forecast</caption>
      <thead>
        <tr>
          {['Hour', 'Conditions', 'Temperature', 'Feels like', rainLabel, 'Amount', 'Thunderstorms', 'Wind', 'Gusts', 'From', 'UV index', 'Air quality'].map((h) => (
            <th key={h} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {hours.map((h, i) => (
          <tr key={i}>
            <th scope="row">{hourLabel(h)}</th>
            {[
              h.condition,
              h.temperature,
              h.temperature_apparent,
              h.precipitation_chance,
              h.precipitation_amount,
              h.thunderstorm_probability,
              h.wind_speed,
              h.wind_gust,
              h.wind_direction,
              h.uv_index,
              h.air_quality && [h.air_quality.aqi, h.air_quality.category].filter((v) => v != null).join(', '),
            ].map((value, j) => (
              <td key={j}>{value ?? 'No value'}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Whole-number ticks: a narrow range would otherwise repeat a rounded label. */
function wholeTicks(count: number) {
  return ([lo, hi]: [number, number]) => ticks(lo, hi, count).filter(Number.isInteger);
}

/** Keep a label about 90px wide inside the plot. */
function sideAnchor(x: number, width: number): 'start' | 'middle' | 'end' {
  if (x < 48) return 'start';
  return x > width - 48 ? 'end' : 'middle';
}

function spread(values: Array<number | null>, format: (value: number) => string): string {
  const known = values.filter((v): v is number => v != null);
  const lo = format(Math.min(...known));
  const hi = format(Math.max(...known));
  return lo === hi ? `steady at ${lo}` : `from ${lo} to ${hi}`;
}

function sunText(sun: { sunrise?: string; sunset?: string } | undefined): string {
  const parts = [
    parseClockTime(sun?.sunrise) && `sunrise at ${parseClockTime(sun?.sunrise)}`,
    parseClockTime(sun?.sunset) && `sunset at ${parseClockTime(sun?.sunset)}`,
  ].filter(Boolean);
  return parts.length ? ` ${parts.join(', ').replace(/^s/, 'S')}.` : '';
}

/** Air quality now, or at its worst over the forecast's hours. */
export function airQualityLine(forecast: Forecast): string | null {
  const now = forecast.current_conditions?.air_quality;
  const reading = now ?? worstAirQuality(forecast.hourly_forecast ?? []);
  if (!reading) return null;
  const scale = scaleName(reading);
  const name = reading.category ?? 'Air quality';
  return now ? `${name} now, ${scale} ${reading.aqi}.` : `${name}, ${scale} ${reading.aqi} at its worst.`;
}

/** "AQI (US)" → "US AQI". */
function scaleName(reading: AirQuality | undefined): string {
  return (reading?.index_display_name ?? 'AQI').replace(/^AQI \((.+)\)$/, '$1 AQI');
}

/** Google's universal index runs the other way: 100 is the cleanest air. */
function isInverted(scale: string | undefined): boolean {
  return /universal/i.test(scale ?? '');
}

/**
 * Whether any hour's air is worse than "Good": only then is it worth a chart.
 * Read from the category, since every country's index has its own numbers.
 */
export function hasPoorAir(hours: Hour[]): boolean {
  return hours.some(({ air_quality: aq }) => !!aq?.category && !/\b(good|excellent)\b|\blow\b.*pollution/i.test(aq.category));
}

function worstAirQuality(hours: Hour[]): AirQuality | null {
  let worst: AirQuality | null = null;
  for (const { air_quality: aq } of hours) {
    if (!aq) continue;
    if (!worst || (isInverted(aq.index_display_name) ? aq.aqi < worst.aqi : aq.aqi > worst.aqi)) worst = aq;
  }
  return worst;
}

function pollenLine(forecast: Forecast): string | null {
  const top = forecast.pollen?.universal_pollen_index[0];
  if (!top) return null;
  const kinds = (top.pollen_types ?? top.plants ?? []).join(', ').toLowerCase();
  return `${top.category ? `${top.category} pollen` : `Pollen index ${top.value}`}${kinds ? ` (${kinds})` : ''}.`;
}

mountView(WeatherView);
