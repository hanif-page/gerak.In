import {
  DEVICE_ID_PATTERN,
  WORKOUT_TARGET_EXERCISES,
  isWorkoutTargetExercise,
  isRecord,
  type ValidationResult,
  type WorkoutTargetExercise,
} from './telemetry.js';

export type WorkoutStatus = 'active' | 'completed';

export interface StartWorkoutPayload {
  deviceId: string;
  exercise: WorkoutTargetExercise;
}

/** Optional body for POST /api/workouts/:id/stop. Duration and weight are computed server-side. */
export interface StopWorkoutPayload {
  repetitions?: number;
  squatReps?: number;
  jumpingJackReps?: number;
}

/**
 * Workout summary as exposed over HTTP / Socket.IO.
 * `duration` is "MM:SS"; `calories` is a one-decimal string such as "13.3"
 * (live estimate while active, final once stopped).
 */
export interface WorkoutSummary {
  id: string;
  deviceId: string;
  exercise: WorkoutTargetExercise;
  repetitions: number;
  squatReps: number;
  jumpingJackReps: number;
  duration: string;
  calories: string | null;
  confidenceScore: number | null;
  startTime: string;
  endTime: string | null;
  status: WorkoutStatus;
}

export function validateStartWorkout(input: unknown): ValidationResult<StartWorkoutPayload> {
  if (!isRecord(input)) return { ok: false, errors: ['body must be a JSON object'] };
  const errors: string[] = [];
  if (typeof input.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(input.deviceId)) {
    errors.push('deviceId must be 1-64 chars of [A-Za-z0-9_.:-]');
  }
  const exercise = input.exercise === undefined || input.exercise === null ? 'auto' : input.exercise;
  if (!isWorkoutTargetExercise(exercise)) {
    errors.push(`exercise must be one of: ${WORKOUT_TARGET_EXERCISES.join(', ')}`);
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { deviceId: input.deviceId as string, exercise: exercise as WorkoutTargetExercise },
  };
}

export function validateStopWorkout(input: unknown): ValidationResult<StopWorkoutPayload> {
  if (input === undefined || input === null) return { ok: true, value: {} };
  if (!isRecord(input)) return { ok: false, errors: ['body must be a JSON object'] };
  const value: StopWorkoutPayload = {};
  const errors: string[] = [];
  for (const key of ['repetitions', 'squatReps', 'jumpingJackReps'] as const) {
    const v = input[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100000) {
      errors.push(`${key} must be a non-negative integer`);
    } else {
      value[key] = v;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value };
}
