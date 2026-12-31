import { describe, it, expect } from 'vitest';
import {
  formatDurationLabel,
  formatSleepQuality,
  formatStress,
  formatHydration,
  roundTo,
  isStepLikeActivity,
  isErgActivity,
  cadenceUnit,
  formatDuration,
  formatLargeDuration,
  formatSignedDuration,
  formatCalories,
  formatDistance,
  formatSpeed,
  formatPace,
  isSwimmingActivity,
  formatPower,
  formatHR,
  formatPercent,
  formatTemperature,
  formatWeight,
  formatHeight,
  formatStride,
  formatLength,
  formatEnergy,
  formatEnergyKJ,
  formatCadence,
  formatMass,
  formatHRV,
  formatVO2max,
  formatBP,
  withUnit,
  isYardPool,
  isMeterPool,
  formatPoolLength,
  formatStrokeLength,
  formatRpe,
  formatCoachTick,
  formatFeel,
  formatSoreness,
  formatFatigue,
  formatMood,
  formatMotivation,
  formatInjury,
} from '../../src/utils/format-units.js';
import { runWithUnitPreferences } from '../../src/utils/unit-context.js';
import type { UnitPreferences } from '../../src/types/index.js';

const IMPERIAL_PREFS: UnitPreferences = {
  system: 'imperial',
  weight: 'lb',
  temperature: 'fahrenheit',
  wind: 'mph',
  precipitation: 'inches',
  height: 'feet',
};

describe('format-units', () => {
  describe('formatSignedDuration', () => {
    it('prefixes the sign and formats the magnitude as h:mm:ss', () => {
      expect(formatSignedDuration(-50)).toBe('-0:00:50');
      expect(formatSignedDuration(65)).toBe('+0:01:05');
      expect(formatSignedDuration(0)).toBe('0:00:00');
      expect(formatSignedDuration(-0.4)).toBe('0:00:00');
    });
  });

  describe('formatCalories', () => {
    it('formats kilocalories with the unit', () => {
      expect(formatCalories(2868.07)).toBe('2868 kcal');
    });
  });

  describe('seconds rounding never produces ":60"', () => {
    it('formatDuration carries a rounded-up minute', () => {
      expect(formatDuration(1799.6)).toBe('0:30:00');
      expect(formatDuration(3599.5)).toBe('1:00:00');
      expect(formatDuration(59.7)).toBe('0:01:00');
    });

    it('formatLargeDuration carries a rounded-up minute', () => {
      expect(formatLargeDuration(1799.6)).toBe('0:30:00');
      expect(formatLargeDuration(36_000 - 0.4)).toBe('10:00:00');
    });

    it('formatPace carries a rounded-up minute', () => {
      expect(formatPace(299.7, false)).toBe('5:00/km');
      expect(formatPace(1199.6, true)).toBe('2:00/100m');
    });
  });

  describe('formatDuration', () => {
    it('should always use h:mm:ss format for unambiguous durations', () => {
      // Seconds under a minute
      expect(formatDuration(45)).toBe('0:00:45');
      expect(formatDuration(0)).toBe('0:00:00');
      expect(formatDuration(59)).toBe('0:00:59');

      // Minutes without hours
      expect(formatDuration(60)).toBe('0:01:00');
      expect(formatDuration(90)).toBe('0:01:30');
      expect(formatDuration(2700)).toBe('0:45:00');
      expect(formatDuration(3599)).toBe('0:59:59');

      // Hours with minutes and seconds
      expect(formatDuration(3600)).toBe('1:00:00');
      expect(formatDuration(5400)).toBe('1:30:00');
      expect(formatDuration(7265)).toBe('2:01:05');
      expect(formatDuration(36000)).toBe('10:00:00');
    });

    it('should pad minutes and seconds with zeros', () => {
      expect(formatDuration(3605)).toBe('1:00:05');
      expect(formatDuration(3661)).toBe('1:01:01');
      expect(formatDuration(65)).toBe('0:01:05');
    });

    it('should round fractional seconds', () => {
      expect(formatDuration(90.4)).toBe('0:01:30');
      expect(formatDuration(90.6)).toBe('0:01:31');
    });
  });

  describe('formatDistance', () => {
    it('should format non-swimming distances in km', () => {
      expect(formatDistance(42.5, false)).toBe('42.5 km');
      expect(formatDistance(100, false)).toBe('100.0 km');
      expect(formatDistance(0.5, false)).toBe('0.5 km');
    });

    it('should format swimming distances in meters', () => {
      expect(formatDistance(2.5, true)).toBe('2500 m');
      expect(formatDistance(1, true)).toBe('1000 m');
      expect(formatDistance(0.4, true)).toBe('400 m');
    });

    it('should round swimming distances to whole meters', () => {
      expect(formatDistance(2.525, true)).toBe('2525 m');
      expect(formatDistance(0.025, true)).toBe('25 m');
    });

    it('should format with one decimal place for km', () => {
      expect(formatDistance(42.195, false)).toBe('42.2 km');
      // Note: 5.55 rounds to 5.5 due to floating-point precision (5.55 is actually 5.5499... in binary)
      expect(formatDistance(5.55, false)).toBe('5.5 km');
      expect(formatDistance(5.56, false)).toBe('5.6 km');
    });

    it('formats swim distances in yards when the pool is SCY (25yd ≈ 22.86 m)', () => {
      expect(formatDistance(1.8288, true, 22.86)).toBe('2000 yd'); // 80×25yd workout
      expect(formatDistance(0.0457, true, 22.86)).toBe('50 yd'); // 50yd interval
    });

    it('formats swim distances in yards when the pool is LCY (50yd ≈ 45.72 m)', () => {
      expect(formatDistance(0.0914, true, 45.72)).toBe('100 yd');
      expect(formatDistance(1.8288, true, 45.72)).toBe('2000 yd');
    });

    it('formats swim distances in meters for SCM (25 m), LCM (50 m), and open water', () => {
      expect(formatDistance(0.05, true, 25)).toBe('50 m');
      expect(formatDistance(0.1, true, 50)).toBe('100 m');
      expect(formatDistance(0.182707, true, undefined)).toBe('183 m'); // open water
    });

    it('formats non-swim distances in miles under imperial preferences', () => {
      runWithUnitPreferences(IMPERIAL_PREFS, () => {
        expect(formatDistance(42.195, false)).toBe('26.2 mi');
        expect(formatDistance(1.609344, false)).toBe('1.0 mi');
      });
    });

    it('keeps SCY/LCY swims in yards regardless of preference', () => {
      runWithUnitPreferences(IMPERIAL_PREFS, () => {
        expect(formatDistance(1.8288, true, 22.86)).toBe('2000 yd');
        expect(formatDistance(0.0914, true, 45.72)).toBe('100 yd');
      });
    });

    it('keeps SCM/LCM swims in meters regardless of preference', () => {
      runWithUnitPreferences(IMPERIAL_PREFS, () => {
        expect(formatDistance(0.05, true, 25)).toBe('50 m');
        expect(formatDistance(0.1, true, 50)).toBe('100 m');
      });
    });

    it('falls back to system preference for non-standard pools and open water', () => {
      // Open water + imperial → yards
      runWithUnitPreferences(IMPERIAL_PREFS, () => {
        expect(formatDistance(1, true, undefined)).toBe('1094 yd');
        // 33 m pool is non-standard → falls back to system (yards)
        expect(formatDistance(0.066, true, 33)).toBe('72 yd');
      });
    });
  });

  describe('formatSpeed', () => {
    it('should format speed with one decimal place', () => {
      expect(formatSpeed(32.5)).toBe('32.5 km/h');
      expect(formatSpeed(0)).toBe('0.0 km/h');
      expect(formatSpeed(55.123)).toBe('55.1 km/h');
    });

    it('should round correctly', () => {
      expect(formatSpeed(30.05)).toBe('30.1 km/h');
      expect(formatSpeed(30.04)).toBe('30.0 km/h');
    });

    it('renders mph under imperial preferences', () => {
      runWithUnitPreferences(IMPERIAL_PREFS, () => {
        expect(formatSpeed(32.5)).toBe('20.2 mph');
        expect(formatSpeed(0)).toBe('0.0 mph');
      });
    });
  });

  describe('formatPace', () => {
    describe('running pace (per km)', () => {
      it('should format standard running paces', () => {
        expect(formatPace(240, false)).toBe('4:00/km');
        expect(formatPace(270, false)).toBe('4:30/km');
        expect(formatPace(300, false)).toBe('5:00/km');
      });

      it('should pad seconds with zeros', () => {
        expect(formatPace(245, false)).toBe('4:05/km');
        expect(formatPace(301, false)).toBe('5:01/km');
      });

      it('should handle fast paces', () => {
        expect(formatPace(180, false)).toBe('3:00/km');
        expect(formatPace(165, false)).toBe('2:45/km');
      });

      it('should handle slow paces', () => {
        expect(formatPace(420, false)).toBe('7:00/km');
        expect(formatPace(600, false)).toBe('10:00/km');
      });

      it('should round fractional seconds', () => {
        expect(formatPace(270.4, false)).toBe('4:30/km');
        expect(formatPace(270.6, false)).toBe('4:31/km');
      });
    });

    describe('swimming pace (per 100m)', () => {
      it('should format standard swimming paces', () => {
        // 120 sec/km = 12 sec/100m = 0:12/100m
        expect(formatPace(100, true)).toBe('0:10/100m');
        // 200 sec/km = 20 sec/100m = 0:20/100m
        expect(formatPace(200, true)).toBe('0:20/100m');
      });

      it('should format typical pool paces', () => {
        // 90 sec/100m = 900 sec/km
        expect(formatPace(900, true)).toBe('1:30/100m');
        // 105 sec/100m = 1050 sec/km
        expect(formatPace(1050, true)).toBe('1:45/100m');
        // 120 sec/100m = 1200 sec/km
        expect(formatPace(1200, true)).toBe('2:00/100m');
      });

      it('should pad seconds with zeros', () => {
        // 65 sec/100m = 650 sec/km
        expect(formatPace(650, true)).toBe('1:05/100m');
        // 61 sec/100m = 610 sec/km
        expect(formatPace(610, true)).toBe('1:01/100m');
      });
    });

    describe('imperial pace', () => {
      it('renders run/cycle pace per mile under imperial', () => {
        runWithUnitPreferences(IMPERIAL_PREFS, () => {
          // 240 sec/km × 1.609344 ≈ 386 sec/mi → 6:26/mi
          expect(formatPace(240, false)).toBe('6:26/mi');
          // 300 sec/km × 1.609344 ≈ 483 sec/mi → 8:03/mi
          expect(formatPace(300, false)).toBe('8:03/mi');
        });
      });

      it('renders swim pace per 100yd under imperial', () => {
        runWithUnitPreferences(IMPERIAL_PREFS, () => {
          // 1050 sec/km → 105 sec/100m → 96.0 sec/100yd → 1:36/100yd
          expect(formatPace(1050, true)).toBe('1:36/100yd');
        });
      });
    });
  });

  describe('isSwimmingActivity', () => {
    it('should identify swimming activities', () => {
      expect(isSwimmingActivity('Swimming')).toBe(true);
      expect(isSwimmingActivity('Swim')).toBe(true);
      expect(isSwimmingActivity('OpenWaterSwim')).toBe(true);
      expect(isSwimmingActivity('Pool')).toBe(true);
      expect(isSwimmingActivity('PoolSwim')).toBe(true);
    });

    it('should be case-insensitive', () => {
      expect(isSwimmingActivity('swimming')).toBe(true);
      expect(isSwimmingActivity('SWIMMING')).toBe(true);
      expect(isSwimmingActivity('SwImMiNg')).toBe(true);
    });

    it('should not identify non-swimming activities', () => {
      expect(isSwimmingActivity('Cycling')).toBe(false);
      expect(isSwimmingActivity('Running')).toBe(false);
      expect(isSwimmingActivity('Ride')).toBe(false);
      expect(isSwimmingActivity('Walk')).toBe(false);
      expect(isSwimmingActivity('Strength')).toBe(false);
    });

    it('should handle edge cases', () => {
      expect(isSwimmingActivity('')).toBe(false);
      expect(isSwimmingActivity('LapSwimming')).toBe(true);
      expect(isSwimmingActivity('IndoorSwimming')).toBe(true);
    });
  });

  describe('formatPower', () => {
    it('rounds to whole watts', () => {
      expect(formatPower(220)).toBe('220 W');
      expect(formatPower(220.4)).toBe('220 W');
      expect(formatPower(220.6)).toBe('221 W');
      expect(formatPower(0)).toBe('0 W');
    });
  });

  describe('formatHR', () => {
    it('rounds to whole bpm', () => {
      expect(formatHR(165)).toBe('165 bpm');
      expect(formatHR(165.4)).toBe('165 bpm');
      expect(formatHR(165.6)).toBe('166 bpm');
    });
  });

  describe('formatPercent', () => {
    it('formats whole percentages by default', () => {
      expect(formatPercent(82)).toBe('82%');
      expect(formatPercent(82.4)).toBe('82%');
      expect(formatPercent(82.6)).toBe('83%');
    });

    it('honors decimal precision when requested', () => {
      expect(formatPercent(82.5, 1)).toBe('82.5%');
      expect(formatPercent(0.123, 2)).toBe('0.12%');
    });
  });

  describe('formatTemperature', () => {
    it('keeps one decimal of precision', () => {
      expect(formatTemperature(18)).toBe('18.0 °C');
      expect(formatTemperature(24.36)).toBe('24.4 °C');
      expect(formatTemperature(-2.5)).toBe('-2.5 °C');
    });

    it('renders Fahrenheit when the user prefers it', () => {
      runWithUnitPreferences(IMPERIAL_PREFS, () => {
        expect(formatTemperature(0)).toBe('32.0 °F');
        expect(formatTemperature(100)).toBe('212.0 °F');
        expect(formatTemperature(18)).toBe('64.4 °F');
      });
    });
  });

  describe('formatWeight', () => {
    it('keeps one decimal', () => {
      expect(formatWeight(75.9)).toBe('75.9 kg');
      expect(formatWeight(75)).toBe('75.0 kg');
      expect(formatWeight(75.95)).toBe('76.0 kg');
    });

    it('renders pounds when the user prefers it', () => {
      runWithUnitPreferences(IMPERIAL_PREFS, () => {
        expect(formatWeight(75.9)).toBe('167.3 lb');
        expect(formatWeight(0)).toBe('0.0 lb');
      });
    });
  });

  describe('formatHeight', () => {
    it('renders centimeters under metric defaults', () => {
      expect(formatHeight(1.71)).toBe('171 cm');
      expect(formatHeight(1.715)).toBe('172 cm');
    });

    it('renders feet+inches under imperial preferences', () => {
      runWithUnitPreferences(IMPERIAL_PREFS, () => {
        expect(formatHeight(1.71)).toBe(`5'7"`);
        expect(formatHeight(1.83)).toBe(`6'0"`);
      });
    });
  });

  describe('formatStride', () => {
    it('keeps two decimals in meters under metric defaults', () => {
      expect(formatStride(1.42)).toBe('1.42 m');
      expect(formatStride(1.4)).toBe('1.40 m');
    });

    it('uses feet under imperial preferences', () => {
      runWithUnitPreferences(IMPERIAL_PREFS, () => {
        expect(formatStride(1)).toBe('3.28 ft');
        expect(formatStride(0.91)).toBe('2.99 ft');
      });
    });
  });

  describe('formatLength', () => {
    it('rounds to whole meters under metric defaults', () => {
      expect(formatLength(1234)).toBe('1234 m');
      expect(formatLength(25)).toBe('25 m');
      expect(formatLength(1234.6)).toBe('1235 m');
    });

    it('renders feet under imperial preferences', () => {
      runWithUnitPreferences(IMPERIAL_PREFS, () => {
        expect(formatLength(1234)).toBe('4049 ft');
        expect(formatLength(0)).toBe('0 ft');
      });
    });
  });

  describe('formatEnergy', () => {
    it('rounds to whole joules', () => {
      expect(formatEnergy(12345)).toBe('12345 J');
      expect(formatEnergy(12345.6)).toBe('12346 J');
    });
  });

  describe('formatEnergyKJ', () => {
    it('rounds to whole kilojoules', () => {
      expect(formatEnergyKJ(1234)).toBe('1234 kJ');
      expect(formatEnergyKJ(1234.6)).toBe('1235 kJ');
    });
  });

  describe('formatCadence', () => {
    it('uses rpm for cycling', () => {
      expect(formatCadence(88, 'Cycling')).toBe('88 rpm');
      expect(formatCadence(88, 'Ride')).toBe('88 rpm');
      expect(formatCadence(88, 'VirtualRide')).toBe('88 rpm');
    });

    it('uses spm for running', () => {
      expect(formatCadence(180, 'Running')).toBe('180 spm');
      expect(formatCadence(180, 'Run')).toBe('180 spm');
      expect(formatCadence(180, 'TrailRun')).toBe('180 spm');
    });

    it('uses spm for swimming', () => {
      expect(formatCadence(60, 'Swim')).toBe('60 spm');
      expect(formatCadence(60, 'Swimming')).toBe('60 spm');
      expect(formatCadence(60, 'OpenWaterSwim')).toBe('60 spm');
    });

    it('uses spm for walking', () => {
      expect(formatCadence(120, 'Walk')).toBe('120 spm');
    });

    it('rounds to whole numbers', () => {
      expect(formatCadence(87.6, 'Cycling')).toBe('88 rpm');
      expect(formatCadence(179.4, 'Running')).toBe('179 spm');
    });

    it('defaults to rpm for unknown sports', () => {
      expect(formatCadence(80, 'Yoga')).toBe('80 rpm');
    });
  });

  describe('formatMass', () => {
    it('rounds to whole grams', () => {
      expect(formatMass(180)).toBe('180 g');
      expect(formatMass(180.6)).toBe('181 g');
    });
  });

  describe('formatHRV', () => {
    it('rounds to whole milliseconds', () => {
      expect(formatHRV(55)).toBe('55 ms');
      expect(formatHRV(54.6)).toBe('55 ms');
    });
  });

  describe('formatVO2max', () => {
    it('keeps one decimal', () => {
      expect(formatVO2max(55)).toBe('55.0 mL/kg/min');
      expect(formatVO2max(54.36)).toBe('54.4 mL/kg/min');
    });
  });

  describe('formatBP', () => {
    it('formats blood pressure as systolic/diastolic mmHg', () => {
      expect(formatBP(120, 80)).toBe('120/80 mmHg');
      expect(formatBP(119.6, 79.4)).toBe('120/79 mmHg');
    });
  });

  describe('isYardPool', () => {
    it('returns true for SCY (25yd ≈ 22.86 m) and LCY (50yd ≈ 45.72 m)', () => {
      expect(isYardPool(22.86)).toBe(true);
      expect(isYardPool(22.85)).toBe(true); // sensor noise tolerance
      expect(isYardPool(45.72)).toBe(true);
    });

    it('returns false for metric pools and unknown lengths', () => {
      expect(isYardPool(25)).toBe(false);
      expect(isYardPool(50)).toBe(false);
      expect(isYardPool(33)).toBe(false); // some odd pool
      expect(isYardPool(undefined)).toBe(false);
      expect(isYardPool(null)).toBe(false);
    });
  });

  describe('isMeterPool', () => {
    it('returns true for SCM (25 m) and LCM (50 m) within tolerance', () => {
      expect(isMeterPool(25)).toBe(true);
      expect(isMeterPool(25.05)).toBe(true);
      expect(isMeterPool(50)).toBe(true);
    });

    it('returns false for yard pools, non-standard pools, and missing values', () => {
      expect(isMeterPool(22.86)).toBe(false);
      expect(isMeterPool(45.72)).toBe(false);
      expect(isMeterPool(33)).toBe(false);
      expect(isMeterPool(undefined)).toBe(false);
      expect(isMeterPool(null)).toBe(false);
    });
  });

  describe('formatPoolLength', () => {
    it('rounds yard pools to whole yards', () => {
      expect(formatPoolLength(22.86)).toBe('25 yd');
      expect(formatPoolLength(45.72)).toBe('50 yd');
    });

    it('rounds metric pools to whole meters', () => {
      expect(formatPoolLength(25)).toBe('25 m');
      expect(formatPoolLength(50)).toBe('50 m');
      expect(formatPoolLength(33.33)).toBe('33 m');
    });
  });

  describe('formatStrokeLength', () => {
    it('keeps two decimals and follows pool unit', () => {
      expect(formatStrokeLength(1.42, undefined)).toBe('1.42 m');
      expect(formatStrokeLength(1.42, 25)).toBe('1.42 m');
      expect(formatStrokeLength(0.91, 22.86)).toBe('1.00 yd'); // 0.91 m ≈ 1 yd
      expect(formatStrokeLength(0.5, 45.72)).toBe('0.55 yd');
    });
  });

  describe('withUnit', () => {
    it('formats with default zero decimals', () => {
      expect(withUnit(95, 'mg/dL')).toBe('95 mg/dL');
      expect(withUnit(95.6, 'mg/dL')).toBe('96 mg/dL');
    });

    it('honors decimal precision', () => {
      expect(withUnit(1.234, 'mmol/L', 2)).toBe('1.23 mmol/L');
      expect(withUnit(1.236, 'mmol/L', 2)).toBe('1.24 mmol/L');
    });
  });

  describe('formatRpe', () => {
    it('maps every value 1-10 to its label', () => {
      expect(formatRpe(1)).toBe('1 - Nothing at all');
      expect(formatRpe(2)).toBe('2 - Very easy');
      expect(formatRpe(3)).toBe('3 - Easy');
      expect(formatRpe(4)).toBe('4 - Comfortable');
      expect(formatRpe(5)).toBe('5 - Slightly challenging');
      expect(formatRpe(6)).toBe('6 - Difficult');
      expect(formatRpe(7)).toBe('7 - Hard');
      expect(formatRpe(8)).toBe('8 - Very hard');
      expect(formatRpe(9)).toBe('9 - Extremely hard');
      expect(formatRpe(10)).toBe('10 - Max effort');
    });

    it('rounds fractional values to the nearest integer', () => {
      expect(formatRpe(7.4)).toBe('7 - Hard');
      expect(formatRpe(7.6)).toBe('8 - Very hard');
    });

    it('returns undefined for out-of-range values', () => {
      expect(formatRpe(0)).toBeUndefined();
      expect(formatRpe(11)).toBeUndefined();
      expect(formatRpe(-1)).toBeUndefined();
    });
  });

  describe('formatCoachTick', () => {
    it('labels 1 (worst) to 5 (best), and nothing else', () => {
      expect([1, 2, 3, 4, 5].map(formatCoachTick)).toEqual(['1 - WTF?', '2 - Poor', '3 - Seen', '4 - Good', '5 - Amazing']);
      expect(formatCoachTick(0)).toBeUndefined();
      expect(formatCoachTick(6)).toBeUndefined();
    });
  });

  describe('formatFeel', () => {
    it('maps every value 1-5 to its label', () => {
      expect(formatFeel(1)).toBe('1 - Strong');
      expect(formatFeel(2)).toBe('2 - Good');
      expect(formatFeel(3)).toBe('3 - Normal');
      expect(formatFeel(4)).toBe('4 - Poor');
      expect(formatFeel(5)).toBe('5 - Weak');
    });

    it('rounds fractional values to the nearest integer', () => {
      expect(formatFeel(2.4)).toBe('2 - Good');
      expect(formatFeel(2.6)).toBe('3 - Normal');
    });

    it('returns undefined for out-of-range values', () => {
      expect(formatFeel(0)).toBeUndefined();
      expect(formatFeel(6)).toBeUndefined();
      expect(formatFeel(-1)).toBeUndefined();
    });
  });

  describe('formatSoreness', () => {
    it('maps every value 1-4 to its label', () => {
      expect(formatSoreness(1)).toBe('1 - Low');
      expect(formatSoreness(2)).toBe('2 - Avg');
      expect(formatSoreness(3)).toBe('3 - High');
      expect(formatSoreness(4)).toBe('4 - Extreme');
    });

    it('rounds fractional values', () => {
      expect(formatSoreness(2.4)).toBe('2 - Avg');
      expect(formatSoreness(2.6)).toBe('3 - High');
    });

    it('returns undefined for out-of-range values', () => {
      expect(formatSoreness(0)).toBeUndefined();
      expect(formatSoreness(5)).toBeUndefined();
      expect(formatSoreness(-1)).toBeUndefined();
    });
  });

  describe('formatFatigue', () => {
    it('maps every value 1-4 to its label', () => {
      expect(formatFatigue(1)).toBe('1 - Low');
      expect(formatFatigue(2)).toBe('2 - Avg');
      expect(formatFatigue(3)).toBe('3 - High');
      expect(formatFatigue(4)).toBe('4 - Extreme');
    });

    it('returns undefined for out-of-range values', () => {
      expect(formatFatigue(0)).toBeUndefined();
      expect(formatFatigue(5)).toBeUndefined();
    });
  });

  describe('formatMood', () => {
    it('maps every value 1-4 to its label', () => {
      expect(formatMood(1)).toBe('1 - Great');
      expect(formatMood(2)).toBe('2 - Good');
      expect(formatMood(3)).toBe('3 - OK');
      expect(formatMood(4)).toBe('4 - Grumpy');
    });

    it('returns undefined for out-of-range values', () => {
      expect(formatMood(0)).toBeUndefined();
      expect(formatMood(5)).toBeUndefined();
    });
  });

  describe('formatMotivation', () => {
    it('maps every value 1-4 to its label (1=Extreme, 4=Low)', () => {
      expect(formatMotivation(1)).toBe('1 - Extreme');
      expect(formatMotivation(2)).toBe('2 - High');
      expect(formatMotivation(3)).toBe('3 - Avg');
      expect(formatMotivation(4)).toBe('4 - Low');
    });

    it('returns undefined for out-of-range values', () => {
      expect(formatMotivation(0)).toBeUndefined();
      expect(formatMotivation(5)).toBeUndefined();
    });
  });

  describe('formatInjury', () => {
    it('maps every value 1-4 to its label', () => {
      expect(formatInjury(1)).toBe('1 - None');
      expect(formatInjury(2)).toBe('2 - Niggle');
      expect(formatInjury(3)).toBe('3 - Poor');
      expect(formatInjury(4)).toBe('4 - Injured');
    });

    it('returns undefined for out-of-range values', () => {
      expect(formatInjury(0)).toBeUndefined();
      expect(formatInjury(5)).toBeUndefined();
    });
  });
});

describe('roundTo', () => {
  it('rounds to the requested decimals and strips float noise', () => {
    expect(roundTo(2.494519000000004, 1)).toBe(2.5);
    expect(roundTo(0.8142856999999999, 2)).toBe(0.81);
    expect(roundTo(194.29315)).toBe(194);
  });

  it('passes null/undefined through and never returns -0', () => {
    expect(roundTo(undefined, 1)).toBeUndefined();
    expect(roundTo(null, 1)).toBeUndefined();
    expect(Object.is(roundTo(-0.015548706, 1), 0)).toBe(true);
  });
});

describe('isStepLikeActivity', () => {
  it('is true for run/walk/hike/swim and false for rides', () => {
    expect(isStepLikeActivity('VirtualRun')).toBe(true);
    expect(isStepLikeActivity('Walk')).toBe(true);
    expect(isStepLikeActivity('Hike')).toBe(true);
    expect(isStepLikeActivity('Swim')).toBe(true);
    expect(isStepLikeActivity('VirtualRide')).toBe(false);
    expect(isStepLikeActivity('Ride')).toBe(false);
  });
});

describe('isErgActivity and cadenceUnit', () => {
  it('count strokes for rowing and SkiErg, and not for other skiing or rides', () => {
    for (const type of ['Rowing', 'VirtualRow', 'VirtualSki']) {
      expect(isErgActivity(type)).toBe(true);
      expect(cadenceUnit(type)).toBe('spm');
    }
    for (const type of ['NordicSki', 'Skiing', 'VirtualRide', 'Kayaking', '']) {
      expect(isErgActivity(type)).toBe(false);
      expect(cadenceUnit(type)).toBe('rpm');
    }
    expect(cadenceUnit('Run')).toBe('spm');
  });
});

describe('wellness scale formatters', () => {
  it('label sleep quality, stress, and hydration like the other 1-4 scales', () => {
    expect(formatSleepQuality(2)).toBe('2 - Good');
    expect(formatStress(4)).toBe('4 - Extreme');
    expect(formatHydration(1)).toBe('1 - Good');
    expect(formatHydration(9)).toBeUndefined();
  });
});

describe('formatDurationLabel', () => {
  it.each([
    [5, '5s'],
    [60, '1min'],
    [90, '1min 30s'],
    [1200, '20min'],
    [3600, '1hr'],
    [5400, '1hr 30min'],
    [7200, '2hr'],
  ])('labels %i s as %s', (secs, label) => {
    expect(formatDurationLabel(secs)).toBe(label);
  });
});
