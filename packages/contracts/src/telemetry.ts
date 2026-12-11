/**
 * Telemetry contract (protocol v1).
 *
 * Canonical wire names: `exercise` + `confidenceScore`.
 * - Normal Mode  -> exercise: null, confidenceScore: null
 * - Workout Mode -> exercise: one of EXERCISES, confidenceScore: 0-100 (or null if unavailable)
 */

// packages/contracts/src/telemetry.ts

export const PROTOCOL_VERSION = 'v1' as const;

export const MODES = ['normal', 'workout'] as const;
export type Mode = (typeof MODES)[number];

/** Superset per backend-dev-setup.md section 13.1. */
export const EXERCISES = ['push-up', 'jumping-jack', 'squat', 'rest'] as const;
export type Exercise = (typeof EXERCISES)[number];

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

export interface TelemetryPayload {
  deviceId: string;
  mode: Mode;
  exercise: Exercise | null;
  confidenceScore: number | null;
  repetitions?: number | null;
  timestamp: string;
  eventId: string;
  protocolVersion?: string;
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
export function isExercise(v: unknown): v is Exercise {
  return typeof v === 'string' && (EXERCISES as readonly string[]).includes(v);
}
export function isIsoTimestamp(v: unknown): v is string {
  return typeof v === 'string' && ISO_TIMESTAMP.test(v) && !Number.isNaN(Date.parse(v));
}

export function validateTelemetry(input: unknown): ValidationResult<TelemetryPayload> {
  if (!isRecord(input)) return { ok: false, errors: ['body must be a JSON object'] };

  const errors: string[] = [];
  const { deviceId, mode, timestamp, eventId, protocolVersion } = input;

  if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) {
    errors.push('deviceId must be 1-64 chars of [A-Za-z0-9_.:-]');
  }
  if (!isMode(mode)) errors.push(`mode must be one of: ${MODES.join(', ')}`);

  const exercise = input.exercise === undefined ? null : input.exercise;
  if (exercise !== null && !isExercise(exercise)) {
    errors.push(`exercise must be null or one of: ${EXERCISES.join(', ')}`);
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

  // Cross-field rules (confidence-score-elaboration.md)
  if (isMode(mode)) {
    if (mode === 'normal') {
      if (exercise !== null) errors.push('exercise must be null in normal mode');
      if (confidenceScore !== null) errors.push('confidenceScore must be null in normal mode');
    } else if (exercise === null) {
      errors.push('exercise is required in workout mode');
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      deviceId: deviceId as string,
      mode: mode as Mode,
      exercise: exercise as Exercise | null,
      confidenceScore: confidenceScore as number | null,
      timestamp: timestamp as string,
      eventId: eventId as string,
      protocolVersion: PROTOCOL_VERSION,
    },
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
