import {
  DEVICE_ID_PATTERN,
  EXERCISES,
  MODES,
  isExercise,
  isMode,
  isRecord,
  type Exercise,
  type Mode,
  type ValidationResult,
} from './telemetry.js';

/** Protocol v1 timing (backend-dev-setup.md section 7). */
export const COMMAND_POLL_INTERVAL_MS = 2000;
export const COMMAND_ACK_TIMEOUT_MS = 5000;

/**
 * synced    - device reported the desired state
 * pending   - desired state set, waiting for the device (< ack timeout)
 * timed_out - device did not confirm within COMMAND_ACK_TIMEOUT_MS
 */
export type CommandStatus = 'synced' | 'pending' | 'timed_out';

/** Command the device should apply; returned while commandStatus != "synced". */
export interface CommandPayload {
  commandId: string;
  targetMode: Mode;
  targetExercise: Exercise | null;
  timestamp: string;
}

export interface DeviceState {
  deviceId: string;
  desiredMode: Mode;
  desiredExercise: Exercise | null;
  acknowledgedMode: Mode | null;
  acknowledgedExercise: Exercise | null;
  acknowledgedAt: string | null;
  lastSeenAt: string | null;
  commandStatus: CommandStatus;
  command: CommandPayload | null;
  updatedAt: string | null;
}

export interface SetDesiredStatePayload {
  deviceId: string;
  desiredMode: Mode;
  desiredExercise: Exercise | null;
}

export function validateSetDesiredState(input: unknown): ValidationResult<SetDesiredStatePayload> {
  if (!isRecord(input)) return { ok: false, errors: ['body must be a JSON object'] };
  const errors: string[] = [];
  if (typeof input.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(input.deviceId)) {
    errors.push('deviceId must be 1-64 chars of [A-Za-z0-9_.:-]');
  }
  if (!isMode(input.desiredMode)) errors.push(`desiredMode must be one of: ${MODES.join(', ')}`);
  const exercise = input.desiredExercise === undefined ? null : input.desiredExercise;
  if (exercise !== null && !isExercise(exercise)) {
    errors.push(`desiredExercise must be null or one of: ${EXERCISES.join(', ')}`);
  }
  if (isMode(input.desiredMode)) {
    if (input.desiredMode === 'normal' && exercise !== null) {
      errors.push('desiredExercise must be null when desiredMode is normal');
    }
    if (input.desiredMode === 'workout' && exercise === null) {
      errors.push('desiredExercise is required when desiredMode is workout');
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      deviceId: input.deviceId as string,
      desiredMode: input.desiredMode as Mode,
      desiredExercise: exercise as Exercise | null,
    },
  };
}
