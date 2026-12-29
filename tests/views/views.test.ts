import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CallToolResult } from '@modelcontextprotocol/client';

// The views read their state through useView; a test hands each one a result.
const state = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('../../src/views/shared/use-view.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/views/shared/use-view.js')>()),
  useView: () => state.current,
}));

import { CurveView, CurveTooltip, type Curve } from '../../src/views/curve/main.js';
import { TodayView, WorkoutList } from '../../src/views/today/main.js';
import { WeatherView, airQualityLine, positionOf, precipitationLabel, readouts, thunderstorms, usAqiTop } from '../../src/views/weather/main.js';
import { WorkoutView, groupSegments } from '../../src/views/workout/main.js';
import { PlannedWorkoutView, scheduledTime } from '../../src/views/planned-workout/main.js';
import { layOut, missingTargets, yDomain, yTicks } from '../../src/views/planned-workout/steps.js';
import { plannedSteps } from '../../src/utils/planned-steps.js';
import { ZwiftRoutesView, lapsFor } from '../../src/views/zwift-routes/main.js';
import { RouteMap } from '../../src/views/workout/map.js';
import { buildRoute, samplesBetween } from '../../src/views/workout/route.js';
import { ViewErrorBoundary } from '../../src/views/shared/mount.js';
import { scaleLinear } from 'd3-scale';
import { LineChart, SeriesPath } from '../../src/views/shared/chart.js';
import { failureMessage, structuredOutput } from '../../src/views/shared/use-view.js';

function viewState(overrides: Record<string, unknown>) {
  return {
    app: null,
    context: {},
    input: null,
    output: null,
    viewData: null,
    failure: null,
    displayMode: 'inline',
    canFullscreen: false,
    toggleFullscreen: () => {},
    ...overrides,
  };
}

const render = (component: Parameters<typeof createElement>[0], props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(component, props));

beforeEach(() => {
  state.current = viewState({});
});

describe('planned workout view', () => {
  const pace = (start: number, end: number) => ({ start, end, units: 'secs/km' });
  const run = plannedSteps({
    steps: [
      { duration: 600, pace: pace(355, 335), text: 'Warm-up' },
      { reps: 3, text: 'Main Set 3x', steps: [{ duration: 480, pace: pace(285, 275), text: 'Threshold' }, { duration: 120, text: 'Easy jog' }] },
    ],
  })!;
  const output = {
    name: 'Threshold Run',
    scheduled_for: 'Wednesday, December 30, 2026 at 12:00 AM MST',
    workout_doc: '- Warm-up 10m 5:55-5:35/km Pace',
    planned: { duration: '0:40:00', distance: '7.6 km', load: 55, steps_without_target: ['Easy jog 0:02:00'] },
  };
  const swimText = 'Warm-Up Set\n200 choice at easy effort\n\nMain Set (2 rounds)\n4 × 100 freestyle at strong effort on 15s rest\n100 backstroke';

  it('charts a run, lists its steps for screen readers and names the ones with no target', () => {
    state.current = viewState({ output, viewData: { sport: 'running', indoor: true, ...run }, canFullscreen: true });
    const html = render(PlannedWorkoutView);
    expect(html).toContain('<p class="dateline">Wednesday, December 30</p>');
    expect(html).toContain('<p class="subtitle">Running</p>');
    expect(html).toContain('<dd>40<small>min</small></dd><dt>Duration');
    expect(html).toContain('aria-roledescription="chart"');
    expect(html).toContain('visually-hidden"><table class="step-list"');
    expect(html).toContain('Main Set, 3 times');
    expect(html).toContain('4:35–4:45/km');
    expect(html).toMatch(/1 step has no target<\/span><span class="callout-detail">Easy jog, 2 min</);
    expect(html).toContain('Expand');
    expect(html).not.toContain('Copy for FORM');
  });

  it('lists the steps without a chart when they mix kinds of target', () => {
    const mixed = plannedSteps({ steps: [{ duration: 600, power: { value: 200, units: 'w' } }, { duration: 600, power: { value: 95, units: '%ftp' } }] });
    state.current = viewState({ output, viewData: { sport: 'cycling', ...mixed }, canFullscreen: true });
    const html = render(PlannedWorkoutView);
    expect(html).not.toContain('aria-roledescription="chart"');
    expect(html).not.toContain('visually-hidden"><table');
    expect(html).toContain('200 W');
    expect(html).toContain('95% FTP');
  });

  it('shows the workout as text when the host drops the view data', () => {
    state.current = viewState({ output });
    const html = render(PlannedWorkoutView);
    expect(html).toContain('- Warm-up 10m 5:55-5:35/km Pace');
    expect(html).toContain('1 step has no target');
  });

  it('lists a swim by set, with its exact text to copy', () => {
    state.current = viewState({ output: { name: 'Threshold Swim', workout_doc: swimText, planned: { distance: '1200 m/yd', steps_without_target: ['100 backstroke (in "Main Set (2 rounds)")'] } } });
    const html = render(PlannedWorkoutView);
    expect(html).toContain('<dd>1,200<small>m/yd</small></dd>');
    expect(html).toContain('Main Set (2 rounds)<span>1,000</span>');
    expect(html).toContain('Copy for FORM');
    expect(html).toContain(`>${swimText}</textarea>`);
    expect(html).toContain('1 step has no effort');
  });

  it('puts every button in one row, the view\u2019s own before the link out, and no row without buttons', () => {
    const url = 'https://intervals.icu/calendar/2026-12-30';
    state.current = viewState({ output: { name: 'Swim', workout_doc: swimText, intervals_icu_url: url }, canFullscreen: true });
    const swim = render(PlannedWorkoutView);
    expect(swim.match(/class="actions"/g)).toHaveLength(1);
    expect(swim).toMatch(/Copy for FORM<\/button><button[^>]*>.*Open in Intervals\.icu<\/button><\/div>/);
    expect(swim).not.toContain('Expand');
    state.current = viewState({ output: { name: 'Run', workout_doc: '- 10m' } });
    expect(render(PlannedWorkoutView)).not.toContain('class="actions"');
  });

  it("shows the tool's own error", () => {
    state.current = viewState({ failure: 'No steps could be read.' });
    expect(render(PlannedWorkoutView)).toContain('No steps could be read.');
  });

  it('writes repeats out in time order', () => {
    const { blocks, brackets, total } = layOut(run.steps!);
    expect(blocks.map((b) => b.start)).toEqual([0, 600, 1080, 1200, 1680, 1800, 2280]);
    expect(blocks[3].repeat).toEqual({ rep: 2, of: 3 });
    expect(brackets).toEqual([{ start: 600, end: 2400, reps: 3 }]);
    expect(total).toBe(2400);
  });

  it('keeps the axis finite and labeled for one steady target and for an open end', () => {
    for (const target of [{ from: 345, to: 345, text: '' }, { from: 0, to: 345, text: '' }]) {
      const axis = run.axis!;
      const domain = yDomain([{ step: { target }, start: 0, duration: 60 }], axis);
      expect(domain[0]).toBeLessThan(domain[1]);
      const ticks = yTicks(domain, axis);
      expect(ticks.length).toBeGreaterThan(0);
      expect(ticks.length).toBeLessThanOrEqual(6);
    }
  });

  it('writes a start time only when there is one, and shortens a long list of steps', () => {
    expect(scheduledTime('Wednesday, December 30, 2026 at 6:30 AM MST')).toBe('Wednesday, December 30 at 6:30 AM');
    expect(missingTargets(['A', 'B', 'C', 'D'], 'target')).toEqual({ title: '4 steps have no target', detail: 'A; B; and 2 more' });
    expect(missingTargets([], 'target')).toBeNull();
  });
});

describe('Zwift routes view', () => {
  const route = { name: 'Big Flat 8', world: 'Watopia', distance: '29.2 km', elevation_gain: '103 m', climbing_ratio: '3.5 m/km', lead_in_distance: '2.0 km', is_loop: true };

  it('shows the laps and the climbing a planned distance takes', () => {
    state.current = viewState({ output: { plan: { distance: '60.4 km' }, total_matches: 12, routes: [route, { ...route, name: 'Tempus Fugit' }] } });
    const html = render(ZwiftRoutesView);
    expect(html).toContain('2 of 12 matches, for a planned 60.4 km');
    expect(html).toContain('<dd>2.0</dd><dt>Laps</dt>');
    expect(html).toMatch(/<dd>20[5-7]<small>m<\/small><\/dd><dt>Total climbing/);
    expect(html).toContain('aria-roledescription="chart"');
  });

  it('says so when a route has no track, and when nothing matches', () => {
    state.current = viewState({ output: { total_matches: 1, routes: [{ ...route, name: 'Not a route' }] } });
    expect(render(ZwiftRoutesView)).toContain('no map or elevation profile');
    state.current = viewState({ output: { total_matches: 0, routes: [] } });
    expect(render(ZwiftRoutesView)).toContain('No routes match');
  });

  it('labels interval positions as estimates', () => {
    const intervals = [{ label: '3 min hard', start_offset: '0:20:00', duration: '0:03:00', start_distance: '10.0 km', end_distance: '11.5 km' }];
    state.current = viewState({ displayMode: 'fullscreen', output: { plan: { distance: '30 km', expected_speed: '30.0 km/h', intervals }, total_matches: 1, routes: [route] } });
    const html = render(ZwiftRoutesView);
    expect(html).toContain('estimates, at a steady 30.0 km/h');
    expect(html).toContain('At 10 km');
  });

  it('counts laps in either unit, and never more than one of a one-way route', () => {
    expect(lapsFor({ ...route, distance: '10 mi', elevation_gain: '100 ft', lead_in_distance: '1 mi' }, '26 mi')).toBeCloseTo(2.5);
    expect(lapsFor({ ...route, is_loop: false }, '90 km')).toBe(1);
  });
});

describe('curve view', () => {
  const curve: Curve = {
    x: [5, 60, 3600],
    current: [900, 400, null],
    comparison: [880, 390, 250],
    activities: ['i1', 'i2', ''],
    unit: 'W',
    marks: [],
  };

  it('shows a dash where only the earlier period reaches, instead of crashing', () => {
    const html = render(CurveTooltip, { curve, i: 2, kind: 'power', color: 'red', currentName: 'This year', previousName: 'Last year', yFormat: (v: number) => String(Math.round(v)) });
    expect(html).toContain('This year');
    expect(html).toContain('—');
    expect(html).toContain('250 W');
  });

  it('renders a power curve from the summary alone, with a table for screen readers', () => {
    state.current = viewState({
      context: { toolInfo: { tool: { name: 'get_power_curve' } } },
      output: {
        period: { start_date: '2024-09-01', end_date: '2024-12-01' },
        sport: 'cycling',
        activity_count: 12,
        summary: { best_5s: { power: '950 W' }, best_1min: { power: '500 W' }, best_20min: { power: '280 W', power_to_weight: '4.0 W/kg' } },
      },
    });
    const html = render(CurveView);
    expect(html).toContain('Power curve');
    expect(html).toContain('Best efforts from 12 rides');
    expect(html).toContain('aria-roledescription="chart"');
    expect(html).toMatch(/visually-hidden"><div class="table-wrap"><table>/);
    expect(html).toContain('<td>20 min</td><td>280 W</td>');
  });

  it("shows the tool's own error", () => {
    state.current = viewState({ failure: 'No power data in this range.' });
    expect(render(CurveView)).toContain('No power data in this range.');
  });
});

describe('today view', () => {
  it('hides the planned workout that was done, not the last one planned', () => {
    const html = render(WorkoutList, {
      planned: [{ name: 'Pettit' }, { name: 'Easy run' }],
      completed: [{ name: 'Pettit (TrainerRoad)', duration: '1:00:00', tss: 40 }],
    });
    expect(html).toContain('Easy run');
    expect(html.match(/Pettit/g)).toHaveLength(1);
    expect(html).toContain('Done');
  });

  it('says the sport of each workout, and where a completed one took place', () => {
    const html = render(WorkoutList, { planned: [], completed: [{ name: 'Pettit', activity_type: 'Cycling', is_indoor: true, is_virtual: true, virtual_app: 'Zwift', location: 'Chili Pepper in Watopia' }, { name: 'Lunch swim', activity_type: 'Swimming' }, { name: 'Mystery' }] });
    expect(html.match(/class="day-place"/g)).toHaveLength(2);
    expect(html).toContain('Virtual Ride · Zwift · Chili Pepper in Watopia');
    expect(html).toContain('>Swimming<');
  });

  it('says so when a call was stopped, instead of loading forever', () => {
    state.current = viewState({ failure: 'This was stopped before it finished. Ask again to see it.' });
    expect(render(TodayView)).toContain('stopped before it finished');
  });

  it('renders the day from the summary', () => {
    state.current = viewState({
      output: {
        current_time: '2024-12-15T08:00:00-05:00',
        readiness: { whoop: { recovery: { recovery_score: '82%', recovery_level: 'Green' } } },
        workouts: { planned: [{ name: 'Sweet Spot', expected_duration: '1:00:00', expected_tss: 70 }], completed: [] },
      },
    });
    const html = render(TodayView);
    expect(html).toContain('Recovery');
    expect(html).toContain('Sweet Spot');
    expect(html).toContain('Planned');
  });

  it('offers to connect Whoop only when nothing else has recovery or sleep', () => {
    const show = (output: Record<string, unknown>) => {
      state.current = viewState({ output });
      return render(TodayView);
    };
    const data_status = { whoop_recovery: 'not_configured', whoop_sleep: 'not_configured' };
    expect(show({ data_status })).toContain('Connect Whoop to see recovery and sleep.');
    expect(show({ data_status, readiness: { wellness: { hrv: '60 ms', sleep_duration: '7:30:00' } } })).not.toContain('Connect Whoop');
  });

  it("says what couldn't be loaded, even without Whoop", () => {
    state.current = viewState({ output: { data_status: { whoop_recovery: 'not_configured', wellness: 'fetch_failed', weather: 'fetch_failed' } } });
    const html = render(TodayView);
    expect(html).toContain('Couldn’t load wellness and the weather just now.');
    expect(html).not.toContain('Connect Whoop');
  });
});

describe('workout view', () => {
  it('renders the header while its streams load', () => {
    state.current = viewState({
      output: { workout: { id: 'i1', name: 'Pettit', activity_type: 'Ride', start_time: '2024-12-15T08:00:00-05:00', duration: '1:00:00' } },
    });
    const html = render(WorkoutView);
    expect(html).toContain('Pettit');
    expect(html).toContain('aria-busy="true"');
  });

  it('puts when above the title, and the sport and place below', () => {
    state.current = viewState({
      output: { workout: { id: 'i1', name: 'Pettit', activity_type: 'Cycling', start_time: 'Sunday, December 15, 2024 at 8:00 AM EST', is_indoor: true, is_virtual: true, virtual_app: 'Zwift', location: 'Chili Pepper in Watopia' } },
    });
    expect(render(WorkoutView)).toMatch(/dateline">Sunday, December 15 at 8:00.AM<\/p><h1 class="title">Pettit<\/h1><p class="subtitle">Virtual Ride · Zwift · Chili Pepper in Watopia</);
    state.current = viewState({ output: { workout: { id: 'i2', name: 'Evening Run', activity_type: 'Running', location: 'Boise, Idaho' } } });
    expect(render(WorkoutView)).toContain('Running · Boise, Idaho</p>');
  });
});

describe('Zwift segments', () => {
  it('groups the passes of each segment, in the order they first came up', () => {
    const effort = (name: string, start_offset: string) => ({ name, start_offset, duration: '0:00:20', distance: '150 m', average_gradient: name === 'KOM' ? '4.2%' : undefined });
    const groups = groupSegments([effort('Sprint', '0:01:00'), effort('KOM', '0:10:00'), effort('Sprint', '0:20:00')]);
    expect(groups.map((g) => [g.name, g.detail, g.efforts.map((e) => e.start)])).toEqual([
      ['Sprint', '150 m', [60, 1200]],
      ['KOM', '150 m at 4.2%', [600]],
    ]);
  });

  it('shows a section shorter than the gap between samples', () => {
    const x = [0, 8, 16, 24, 32];
    expect(samplesBetween(x, 8, 24)).toEqual([1, 3]);
    expect(samplesBetween(x, 9, 15)).toEqual([1, 2]);
    expect(samplesBetween(x, 14, 20)).toEqual([1, 3]);
  });
});

describe('route map', () => {
  const route = buildRoute([48.86, 48.87, 48.88], [2.3, 2.31, 2.32])!;
  const props = { app: null, route, distance: '65.2 km', fullscreen: false, hover: null, onHover: () => {}, section: null };

  it('names the Zwift world and credits Zwift', () => {
    const html = render(RouteMap, { ...props, zwift: true });
    expect(html).toContain('Route map, 65.2 km in Paris on Zwift.');
    expect(html).toContain('© Zwift');
  });

  it('names the recorded route and world, over the one its positions suggest', () => {
    expect(render(RouteMap, { ...props, zwift: true, place: 'Champs-Élysées in Paris' })).toContain('Route map, 65.2 km, Champs-Élysées in Paris on Zwift.');
  });

  it('draws the same place outdoors as a plain route when there is no Mapbox token', () => {
    const html = render(RouteMap, { ...props, zwift: false });
    expect(html).toContain('data-ground="plain"');
    expect(html).not.toContain('Zwift');
    expect(render(RouteMap, { ...props, zwift: false, place: 'Boise, Idaho' })).toContain('Route map, 65.2 km, Boise, Idaho.');
  });
});

describe('weather view', () => {
  const at = (time: string) => `Tuesday, December 22, 2026 at ${time} MST`;
  const hour = (time: string, overrides: Record<string, unknown> = {}) => ({
    forecast_start: at(time),
    condition: 'Light snow',
    temperature: '11.7 °F',
    temperature_apparent: '-1.4 °F',
    precipitation_chance: '30%',
    precipitation_type: 'Snow',
    wind_speed: '6.2 mph',
    wind_gust: '18.0 mph',
    wind_direction: '209° SSW',
    uv_index: 0,
    ...overrides,
  });
  const forecast = {
    location: 'Jackson Hole, Wyoming',
    forecast_date: 'Tuesday, December 22, 2026',
    daily_summary: {
      condition: 'Light snow',
      temperature_max: '15.3 °F',
      temperature_min: '-4.9 °F',
      precipitation_chance: '45%',
      wind_gust: '41.0 mph',
      sun_events: { sunrise: at('7:53 AM'), sunset: at('4:49 PM') },
    },
    hourly_forecast: [hour('7:00 AM'), hour('8:00 AM', { precipitation_chance: '35%' }), hour('9:00 AM', { wind_gust: '24.9 mph' })],
    alerts: [],
  };

  it('renders the readouts, a chart per metric and the hours as a table', () => {
    state.current = viewState({ output: { forecasts: [forecast] } });
    const html = render(WeatherView);
    expect(html).toContain('dateline">Tuesday, December 22</p>');
    expect(html).toContain('subtitle">Light snow</p>');
    expect(html).toContain('Low −5°');
    expect(html.match(/aria-roledescription="chart"/g)).toHaveLength(3);
    expect(html).toContain('<th scope="row">7 AM</th>');
    expect(html).not.toContain('role="radiogroup"');
  });

  it('takes its peaks from the hours charted, not the daytime summary', () => {
    const items = readouts(forecast);
    expect(items.find((i) => i.label === 'Chance of snow')).toMatchObject({ value: '35', note: 'Peak at 8 AM' });
    expect(items.find((i) => i.label === 'Gusts')).toMatchObject({ value: '25', unit: 'mph', note: 'Peak at 9 AM' });
    expect(items.some((i) => i.label === 'UV index')).toBe(false);
  });

  it('offers a switcher when there are several locations', () => {
    state.current = viewState({ output: { forecasts: [forecast, { ...forecast, location: 'Moose, Wyoming' }] } });
    const html = render(WeatherView);
    expect(html).toContain('aria-label="Location"');
    expect(html).toContain('Moose</button>');
  });

  it('shows an alert with its end, on another day', () => {
    const alerts = [{ title: 'Winter Storm Warning', severity: 'Severe', description: 'Heavy snow.', expiration_time: 'Wednesday, December 23, 2026 at 6:00 AM MST' }];
    state.current = viewState({ output: { forecasts: [{ ...forecast, alerts }] } });
    const html = render(WeatherView);
    expect(html).toContain('data-tone="critical"');
    expect(html).toContain('Until 6:00 AM, Dec 23');
    expect(html).toContain('Heavy snow.');
  });

  it('survives an empty result, a bare forecast and a day with one hour left', () => {
    state.current = viewState({ output: { forecasts: [] } });
    expect(render(WeatherView)).toContain('No forecast came back');
    state.current = viewState({ output: { forecasts: [{ current_conditions: null, hourly_forecast: [{}, {}] }] } });
    expect(render(WeatherView)).toContain('Weather forecast');
    state.current = viewState({ output: { forecasts: [{ ...forecast, hourly_forecast: [hour('11:00 PM')] }] } });
    expect(render(WeatherView)).not.toContain('aria-roledescription="chart"');
  });

  it('places the sun on the hourly axis, or nowhere when it is outside it', () => {
    expect(positionOf(at('7:53 AM'), forecast.hourly_forecast)).toBeCloseTo(53 / 60);
    expect(positionOf(at('4:49 PM'), forecast.hourly_forecast)).toBeNull();
  });

  it('names the precipitation the hours agree on', () => {
    expect(precipitationLabel([hour('7:00 AM', { precipitation_type: 'Light rain' })])).toBe('Chance of rain');
    expect(precipitationLabel([hour('7:00 AM'), hour('8:00 AM', { precipitation_type: 'Rain' })])).toBe('Chance of precipitation');
    expect(precipitationLabel([hour('7:00 AM', { precipitation_type: undefined })])).toBe('Chance of rain');
  });

  it('says when thunderstorms are possible, ignoring the 10% any unsettled hour gets', () => {
    const day = (...chances: number[]) => chances.map((c, i) => hour(`${i + 1}:00 PM`, { thunderstorm_probability: `${c}%` }));
    expect(thunderstorms(day(10, 10, 0))).toBeNull();
    expect(thunderstorms(day(10, 20, 40, 10))).toBe('2 PM to 4 PM, up to 40%');
    expect(thunderstorms(day(10, 30, 30))).toBe('From 2 PM on, up to 30%');
    expect(thunderstorms(day(30, 30))).toBe('Through the end of the day, up to 30%');
    state.current = viewState({ output: { forecasts: [{ ...forecast, hourly_forecast: day(10, 40, 10) }] } });
    const html = render(WeatherView);
    expect(html).toContain('Thunderstorms possible');
    expect(html).toContain('with the chance of thunderstorms');
    state.current = viewState({ output: { forecasts: [{ ...forecast, hourly_forecast: day(10, 10) }] } });
    expect(render(WeatherView)).not.toContain('with the chance of thunderstorms');
  });

  it('charts air quality only on a day when some hour is worse than good', () => {
    const air = (aqi: number, category: string) => ({ air_quality: { aqi, category, index_display_name: 'AQI (US)' } });
    const show = (second: ReturnType<typeof air>) => {
      const hourly_forecast = [hour('7:00 AM', air(40, 'Good air quality')), hour('8:00 AM', second)];
      state.current = viewState({ output: { forecasts: [{ ...forecast, hourly_forecast }] } });
      return render(WeatherView);
    };
    const clean = show(air(45, 'Good air quality'));
    expect(clean).not.toContain('Air quality by hour');
    expect(clean).toContain('US AQI 45 at its worst.');
    const smoky = show(air(155, 'Unhealthy air quality'));
    expect(smoky).toContain('Air quality by hour, US AQI from 40 to 155. Above 100 is unhealthy for sensitive groups.');
    expect(smoky).not.toContain('at its worst.');
    expect(smoky).toContain('155, Unhealthy air quality');
  });

  it('scales the US index to whole bands, never fewer than two', () => {
    expect([40, 62, 100, 101, 162, 240, 480, 520].map(usAqiTop)).toEqual([100, 100, 100, 150, 200, 300, 500, 600]);
  });

  it('gives the worst air quality on a future day, whichever way its scale runs', () => {
    const line = (index_display_name: string) =>
      airQualityLine({ hourly_forecast: [{ air_quality: { aqi: 40, index_display_name } }, { air_quality: { aqi: 80, index_display_name } }] });
    expect(line('AQI (US)')).toContain('80');
    expect(line('Universal AQI')).toContain('40');
  });
});

describe('error boundary', () => {
  it('shows a notice with a way to try again when a view throws', () => {
    expect(ViewErrorBoundary.getDerivedStateFromError()).toEqual({ failed: true });
    const boundary = new ViewErrorBoundary({ children: 'ok' });
    boundary.state = { failed: true };
    const html = renderToStaticMarkup(boundary.render() as never);
    expect(html).toContain('couldn’t be shown');
    expect(html).toContain('Try again');
  });
});

describe('chart', () => {
  it('is a focusable chart group that says how to read it by keyboard', () => {
    const html = render(LineChart, {
      x: [0, 1],
      series: [{ id: 'a', label: 'Power', color: 'red', values: [1, 2] }],
      height: 100,
      label: 'Power over time.',
      formatX: String,
      formatY: String,
      hover: null,
      onHover: () => {},
    });
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Power over time. Use the arrow keys to read the values."');
    expect(html).toContain('aria-live="polite"');
  });
});

describe('series path', () => {
  const path = (comparison: boolean) =>
    render(SeriesPath, {
      series: { id: 'a', label: 'Power', color: 'red', values: [1, 2], comparison },
      x: [0, 1],
      scales: { x: scaleLinear(), y: scaleLinear(), width: 1, height: 1, left: 0, top: 0 },
      animate: true,
    });

  it('keeps a comparison dashed: a path length of 1 would stretch its dashes into a solid line', () => {
    expect(path(true)).toContain('stroke-dasharray="4 4"');
    expect(path(true)).not.toContain('pathLength');
    expect(path(false)).toContain('pathLength="1"');
  });
});

describe('tool results', () => {
  it('read the JSON text when a host drops structuredContent', () => {
    const result = { content: [{ type: 'text', text: '{"workout":{"id":"i1"}}' }] } as CallToolResult;
    expect(structuredOutput(result)).toEqual({ workout: { id: 'i1' } });
    expect(structuredOutput({ content: [{ type: 'text', text: 'not json' }] } as CallToolResult)).toBeNull();
  });

  it("give the tool's own error message, from either place", () => {
    const text = { isError: true, content: [{ type: 'text', text: '{"error":{"message":"Bad date"}}' }] } as CallToolResult;
    expect(failureMessage(text)).toBe('Bad date');
    expect(failureMessage({ isError: true, content: [] } as CallToolResult)).toBe('Domestique couldn’t load this.');
  });
});
