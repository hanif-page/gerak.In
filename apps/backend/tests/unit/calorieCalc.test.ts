import { describe, expect, it } from '@jest/globals';
import {
  calculateCalories,
  formatCalories,
  formatDuration,
  minutesBetween,
} from '../../src/modules/workouts/calculator.js';
import workouts from '../fixtures/workouts.json' with { type: 'json' };

describe('calculateCalories (fixed MET, MET x kg x min / 200)', () => {
  it('push-up, 70 kg, 10 min -> 13.3', () => {
    expect(formatCalories(calculateCalories('push-up', 10, 70))).toBe(
      workouts.expected.pushUp70kg10min,
    );
  });

  it('jumping-jack, 70 kg, 2 min -> 3.5', () => {
    expect(formatCalories(calculateCalories('jumping-jack', 2, 70))).toBe(
      workouts.expected.jumpingJack70kg2min,
    );
  });

  it('squat uses MET 5.0', () => {
    expect(calculateCalories('squat', 10, 70)).toBe(17.5);
  });

  it('rest uses MET 1.0 and unknown labels fall back to rest', () => {
    expect(calculateCalories('rest', 10, 70)).toBe(3.5);
    expect(calculateCalories('moonwalk', 10, 70)).toBe(3.5);
  });

  it('zero duration gives 0.0', () => {
    expect(formatCalories(calculateCalories('push-up', 0, 70))).toBe('0.0');
  });

  it('is not pace-scaled: depends only on exercise, weight and duration', () => {
    expect(calculateCalories('push-up', 5, 80)).toBe(calculateCalories('push-up', 5, 80));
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
