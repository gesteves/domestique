import { describe, it, expect } from 'vitest';
import { placeName } from '../../src/utils/place-name.js';

const place = (parts: Record<string, string>) => Object.entries(parts).map(([type, long_name]) => ({ long_name, types: [type, 'political'] }));
const us = { country: 'United States' };
const [city, county, region] = ['locality', 'administrative_area_level_2', 'administrative_area_level_1'];

describe('placeName', () => {
  it.each([
    ['Boise, Idaho', { [city]: 'Boise', [region]: 'Idaho', ...us }],
    ['Ada County, Idaho', { [county]: 'Ada County', [region]: 'Idaho', ...us }],
    ['Coeur d’Alene, Idaho', { [city]: "Coeur d'Alene", [region]: 'Idaho', ...us }],
    ['Jackson Hole, Wyoming', { [city]: 'Wilson', [county]: 'Teton County', [region]: 'Wyoming', ...us }],
    ['New York City', { [city]: 'New York', [region]: 'New York', ...us }],
    ['Brooklyn, New York', { sublocality: 'Brooklyn', [region]: 'New York', ...us }],
    ['Washington, DC', { [city]: 'Washington', [region]: 'District of Columbia', ...us }],
    ['Mexico City, Mexico', { [city]: 'Ciudad de México', country: 'Mexico' }],
    ['Penticton, British Columbia', { [city]: 'Penticton', [region]: 'British Columbia', country: 'Canada' }],
    ['Box Hill, England', { [city]: 'Box Hill', [region]: 'England', country: 'United Kingdom' }],
    ['Peyrolles-en-Provence, France', { [city]: 'Peyrolles-en-Provence', [region]: "Provence-Alpes-Côte d'Azur", country: 'France' }],
    ['Spain', { administrative_area_level_4: 'Mazarete', country: 'Spain' }],
  ])('%s', (expected, parts) => {
    expect(placeName(place(parts as Record<string, string>))).toBe(expected);
  });

  it('is undefined when nothing names the place', () => {
    expect(placeName(undefined)).toBeUndefined();
    expect(placeName([{ long_name: 'Pacific Ocean' }])).toBeUndefined();
  });
});
