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
import { WorkoutView } from '../../src/views/workout/main.js';
import { ViewErrorBoundary } from '../../src/views/shared/mount.js';
import { LineChart } from '../../src/views/shared/chart.js';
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
