/**
 * Telemetry contract (protocol v1).
 *
 * Canonical wire names: `exercise` + `confidenceScore`.
 * - Normal Mode  -> exercise: "rest" | "walking", confidenceScore: null
 * - Workout Mode -> exercise: "rest" | "walking" | "jumping-jack" | "squat", confidenceScore: 0-100 (or null on the mode-switch ACK)
 * Both modes carry cumulative daily `steps`; workout mode also carries the live session reps.
 */

// packages/contracts/src/telemetry.ts

export const PROTOCOL_VERSION = 'v1' as const;

export const MODES = ['normal', 'workout'] as const;
export type Mode = (typeof MODES)[number];

/** Activities the ESP32 can report in Normal Mode. */
export const NORMAL_EXERCISES = ['rest', 'walking'] as const;
export type NormalExercise = (typeof NORMAL_EXERCISES)[number];

/** Activities the ESP32 can report in Workout Mode (TinyML). */
export const EXERCISES = ['rest', 'walking', 'jumping-jack', 'squat'] as const;
export type Exercise = (typeof EXERCISES)[number];

/** Workout target requested from the frontend; `auto` = TinyML auto-detect. */
export const WORKOUT_TARGET_EXERCISES = ['auto', 'jumping-jack', 'squat', 'rest'] as const;
export type WorkoutTargetExercise = (typeof WORKOUT_TARGET_EXERCISES)[number];

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

export interface TelemetryPayload {
  deviceId: string;
  mode: Mode;
  exercise: Exercise;
  confidenceScore: number | null;
  /** Cumulative steps for the current day, tracked in both modes. */
  steps: number;
  squatReps: number;
  jumpingJackReps: number;
  repetitions: number | null;
  timestamp: string;
  eventId: string;
  protocolVersion: string;
}

export const DEVICE_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const ISO_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
export function isMode(v: unknown): v is Mode {
  return typeof v === 'string' && (MODES as readonly string[]).includes(v);
}
export function isNormalExercise(v: unknown): v is NormalExercise {
  return typeof v === 'string' && (NORMAL_EXERCISES as readonly string[]).includes(v);
}
export function isExercise(v: unknown): v is Exercise {
  return typeof v === 'string' && (EXERCISES as readonly string[]).includes(v);
}
export function isWorkoutTargetExercise(v: unknown): v is WorkoutTargetExercise {
  return typeof v === 'string' && (WORKOUT_TARGET_EXERCISES as readonly string[]).includes(v);
}
export function isIsoTimestamp(v: unknown): v is string {
  return typeof v === 'string' && ISO_TIMESTAMP.test(v) && !Number.isNaN(Date.parse(v));
}

/** Reads an optional non-negative integer counter; pushes an error when invalid. */
function readCounter(
  input: Record<string, unknown>,
  key: string,
  max: number,
  errors: string[],
): number | undefined {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max) {
    errors.push(`${key} must be an integer between 0 and ${max}`);
    return undefined;
  }
  return v;
}

export function validateTelemetry(input: unknown): ValidationResult<TelemetryPayload> {
  if (!isRecord(input)) return { ok: false, errors: ['body must be a JSON object'] };

  const errors: string[] = [];
  const { deviceId, mode, timestamp, eventId, protocolVersion } = input;

  if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) {
    errors.push('deviceId must be 1-64 chars of [A-Za-z0-9_.:-]');
  }
  if (!isMode(mode)) errors.push(`mode must be one of: ${MODES.join(', ')}`);

  const rawExercise = input.exercise === undefined ? null : input.exercise;
  let exercise: Exercise = 'rest';
  if (isMode(mode)) {
    if (mode === 'normal') {
      if (rawExercise === null) exercise = 'rest';
      else if (isNormalExercise(rawExercise)) exercise = rawExercise;
      else errors.push(`exercise must be one of: ${NORMAL_EXERCISES.join(', ')} in normal mode`);
    } else if (isExercise(rawExercise)) {
      exercise = rawExercise;
    } else {
      errors.push(`exercise is required in workout mode and must be one of: ${EXERCISES.join(', ')}`);
    }
  }

  const confidenceScore = input.confidenceScore === undefined ? null : input.confidenceScore;
  if (
    confidenceScore !== null &&
    (typeof confidenceScore !== 'number' ||
      !Number.isFinite(confidenceScore) ||
      confidenceScore < 0 ||
      confidenceScore > 100)
  ) {
    errors.push('confidenceScore must be null or a number between 0 and 100');
  }
  if (mode === 'normal' && confidenceScore !== null) {
    errors.push('confidenceScore must be null in normal mode');
  }

  if (!isIsoTimestamp(timestamp)) {
    errors.push('timestamp must be an ISO-8601 string with timezone, e.g. 2026-12-11T08:00:00Z');
  }

  if (typeof eventId !== 'string' || eventId.length === 0 || eventId.length > 128) {
    errors.push('eventId must be a non-empty string (max 128 chars)');
  } else if (typeof deviceId === 'string' && !new RegExp(`^${escapeRegExp(deviceId)}-\\d+$`).test(eventId)) {
    errors.push('eventId must have the form `${deviceId}-${counter}`');
  }

  if (protocolVersion !== PROTOCOL_VERSION) {
    errors.push(`protocolVersion must be "${PROTOCOL_VERSION}"`);
  }

  const steps = readCounter(input, 'steps', 1_000_000, errors) ?? 0;
  const squatReps = readCounter(input, 'squatReps', 100_000, errors) ?? 0;
  const jumpingJackReps = readCounter(input, 'jumpingJackReps', 100_000, errors) ?? 0;
  const repetitionsInput = readCounter(input, 'repetitions', 200_000, errors);

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      deviceId: deviceId as string,
      mode: mode as Mode,
      exercise,
      confidenceScore: confidenceScore as number | null,
      steps,
      squatReps,
      jumpingJackReps,
      repetitions: repetitionsInput ?? (mode === 'workout' ? squatReps + jumpingJackReps : null),
      timestamp: timestamp as string,
      eventId: eventId as string,
      protocolVersion: PROTOCOL_VERSION,
    },
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
