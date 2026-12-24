import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LineChart, type LineChartProps } from '../../src/views/shared/chart.js';

function render(props: Partial<LineChartProps> = {}): string {
  return renderToStaticMarkup(
    createElement(LineChart, {
      x: [0, 60, 120],
      series: [{ id: 'power', label: 'Power', color: 'red', values: [100, 200, 150] }],
      height: 100,
      label: 'Power over 2:00.',
      formatX: String,
      formatY: String,
      hover: null,
      onHover: () => {},
      ...props,
    })
  );
}

describe('LineChart', () => {
  it('says how to select a section with the keyboard, only where a section can be selected', () => {
    expect(render({ onSelect: () => {} })).toContain('To select a section, press Enter at its start and at its end.');
    expect(render()).toContain('Use the arrow keys to read the values.');
    expect(render()).not.toContain('press Enter');
  });
});
