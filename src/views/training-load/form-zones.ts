import type { Tone } from '../shared/ui.js';

/**
 * Intervals.icu's form zones, as a share of fitness (form ÷ fitness):
 * high risk below −30%, optimal −30% to −10%, grey zone −10% to +5%, fresh
 * +5% to +20%, transition above +20%. Only the two zones that call for
 * attention get a tint; every zone has a word.
 */
export interface FormZone {
  label: string;
  min: number;
  max: number;
  tone: Tone;
  fill?: string;
}

export const FORM_ZONES: FormZone[] = [
  { label: 'High risk', min: -Infinity, max: -0.3, tone: 'critical', fill: 'light-dark(rgb(196 43 44 / 0.08), rgb(239 111 111 / 0.12))' },
  { label: 'Optimal', min: -0.3, max: -0.1, tone: 'good', fill: 'light-dark(rgb(10 125 29 / 0.08), rgb(83 197 86 / 0.1))' },
  { label: 'Grey zone', min: -0.1, max: 0.05, tone: 'neutral' },
  { label: 'Fresh', min: 0.05, max: 0.2, tone: 'neutral' },
  { label: 'Transition', min: 0.2, max: Infinity, tone: 'caution' },
];

export function formZone(form: number, fitness: number): FormZone {
  if (fitness <= 0) return FORM_ZONES[2];
  const share = form / fitness;
  return FORM_ZONES.find((z) => share >= z.min && share < z.max) ?? FORM_ZONES[2];
}
