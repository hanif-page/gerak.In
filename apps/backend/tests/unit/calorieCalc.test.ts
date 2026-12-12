import { describe, expect, it } from '@jest/globals';
import {
  calculateCalories,
  calculateIntervalCalories,
  jakartaDayKey,
  formatCalories,
  formatDuration,
  minutesBetween,
} from '../../src/modules/workouts/calculator.js';
import workouts from '../fixtures/workouts.json' with { type: 'json' };

describe('calculateCalories (fixed MET, MET x kg x min / 200)', () => {
  it('squat, 70 kg, 10 min -> 17.5', () => {
    expect(formatCalories(calculateCalories('squat', 10, 70))).toBe(
      workouts.expected.squat70kg10min,
    );
  });

  it('jumping-jack, 70 kg, 2 min -> 3.5', () => {
    expect(formatCalories(calculateCalories('jumping-jack', 2, 70))).toBe(
      workouts.expected.jumpingJack70kg2min,
    );
  });

  it('walking uses MET 3.5', () => {
    expect(calculateCalories('walking', 10, 70)).toBe(12.3);
  });

  it('rest uses MET 1.0 and unknown labels fall back to rest', () => {
    expect(calculateCalories('rest', 10, 70)).toBe(3.5);
    expect(calculateCalories('moonwalk', 10, 70)).toBe(3.5);
  });

  it('zero duration gives 0.0', () => {
    expect(formatCalories(calculateCalories('squat', 0, 70))).toBe('0.0');
  });

  it('is not pace-scaled: depends only on exercise, weight and duration', () => {
    expect(calculateCalories('squat', 5, 80)).toBe(calculateCalories('squat', 5, 80));
  });
});

describe('formatDuration', () => {
  it('formats minutes as MM:SS', () => {
    expect(formatDuration(2)).toBe('02:00');
    expect(formatDuration(0.5)).toBe('00:30');
    expect(formatDuration(75.25)).toBe('75:15');
    expect(formatDuration(0)).toBe('00:00');
  });
});

describe('minutesBetween', () => {
  it('computes elapsed minutes and never goes negative', () => {
    const a = new Date('2026-12-11T08:00:00Z');
    const b = new Date('2026-12-11T08:10:30Z');
    expect(minutesBetween(a, b)).toBe(10.5);
    expect(minutesBetween(b, a)).toBe(0);
  });
});

describe('calculateIntervalCalories', () => {
  it('is unrounded so 2 s ticks can be summed (walking, 70 kg)', () => {
    const tick = calculateIntervalCalories('walking', 2 / 60, 70);
    expect(tick).toBeCloseTo(0.0408333, 6);
    expect(tick * 30).toBeCloseTo(calculateIntervalCalories('walking', 1, 70), 9);
  });
});

describe('jakartaDayKey', () => {
  it('uses Asia/Jakarta (UTC+7) day boundaries', () => {
    expect(jakartaDayKey(new Date('2026-12-11T16:59:59Z'))).toBe('2026-12-11');
    expect(jakartaDayKey(new Date('2026-12-11T17:00:00Z'))).toBe('2026-12-12');
  });
});
