/**
 * Fixed-MET calorie estimate (calorie-calculation.md): no pace scaling.
 *   calories = MET x weightKg x durationMinutes / 200
 * Estimates only - not medical measurements.
 */
export const MET_VALUES: Record<string, number> = {
  rest: 1.0,
  walking: 3.5,
  squat: 5.0,
  'jumping-jack': 5.0,
};

/** Unrounded estimate, so many short telemetry intervals can be summed without rounding drift. */
export function calculateIntervalCalories(
  exercise: string,
  durationMinutes: number,
  weightKg: number,
): number {
  const met = MET_VALUES[exercise] ?? MET_VALUES.rest!;
  return (met * weightKg * durationMinutes) / 200;
}

export function calculateCalories(
  exercise: string,
  durationMinutes: number,
  weightKg: number,
): number {
  return Math.round(calculateIntervalCalories(exercise, durationMinutes, weightKg) * 10) / 10;
}

/** One-decimal string as stored/returned, e.g. "13.3". */
export function formatCalories(calories: number): string {
  return calories.toFixed(1);
}

/** Minutes -> "MM:SS" (e.g. 2 -> "02:00"). */
export function formatDuration(durationMinutes: number): string {
  const totalSeconds = Math.max(0, Math.round(durationMinutes * 60));
  const mm = Math.floor(totalSeconds / 60);
  const ss = totalSeconds % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export function minutesBetween(start: Date, end: Date): number {
  return Math.max(0, (end.getTime() - start.getTime()) / 60000);
}

/** Calendar day (YYYY-MM-DD) in Asia/Jakarta, used for daily totals. */
export function jakartaDayKey(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(date);
}
