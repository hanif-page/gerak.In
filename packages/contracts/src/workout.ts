import {
  DEVICE_ID_PATTERN,
  EXERCISES,
  isExercise,
  isRecord,
  type Exercise,
  type ValidationResult,
} from './telemetry.js';

export type WorkoutStatus = 'active' | 'completed';

export interface StartWorkoutPayload {
  deviceId: string;
  exercise: Exercise;
}

/** Optional body for POST /api/workouts/:id/stop. Duration and weight are computed server-side. */
export interface StopWorkoutPayload {
  repetitions?: number;
}

/**
 * Workout summary as exposed over HTTP / Socket.IO.
 * `duration` is "MM:SS"; `calories` is a one-decimal string such as "13.3"
 * (null until the session is stopped).
 */
export interface WorkoutSummary {
  id: string;
  deviceId: string;
  exercise: Exercise;
  repetitions: number;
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
  if (!isExercise(input.exercise)) {
    errors.push(`exercise must be one of: ${EXERCISES.join(', ')}`);
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { deviceId: input.deviceId as string, exercise: input.exercise as Exercise },
  };
}

export function validateStopWorkout(input: unknown): ValidationResult<StopWorkoutPayload> {
  if (input === undefined || input === null) return { ok: true, value: {} };
  if (!isRecord(input)) return { ok: false, errors: ['body must be a JSON object'] };
  if (input.repetitions === undefined) return { ok: true, value: {} };
  const r = input.repetitions;
  if (typeof r !== 'number' || !Number.isInteger(r) || r < 0 || r > 100000) {
    return { ok: false, errors: ['repetitions must be a non-negative integer'] };
  }
  return { ok: true, value: { repetitions: r } };
}
