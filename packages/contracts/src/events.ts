import type { DeviceState } from './device.js';
import type { TelemetryPayload } from './telemetry.js';
import type { WorkoutSummary } from './workout.js';

/** Socket.IO event names (backend -> PWA). Sockets are not durable: refetch over HTTP after reconnect. */
export const SOCKET_EVENTS = {
  workoutUpdate: 'workoutUpdate',
  deviceStateUpdate: 'deviceStateUpdate',
} as const;

export type WorkoutUpdateEvent =
  | {
      kind: 'telemetry';
      telemetry: TelemetryPayload;
      /** Device state right after this telemetry (live steps/calories/reps). */
      deviceState?: DeviceState;
      /** The device's active workout after this telemetry, if any. */
      activeWorkout?: WorkoutSummary | null;
      emittedAt: string;
    }
  | { kind: 'workout_started' | 'workout_stopped'; workout: WorkoutSummary; emittedAt: string };

export type DeviceStateUpdateEvent = DeviceState;
