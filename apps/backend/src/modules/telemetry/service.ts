import type { Exercise, Mode, TelemetryPayload } from '@gerak-in/contracts';
import type { AppConfig } from '../../config/index.js';
import type { Realtime } from '../../realtime/socket.js';
import type { DevicesService } from '../devices/service.js';
import { calculateIntervalCalories } from '../workouts/calculator.js';
import type { WorkoutsService } from '../workouts/service.js';
import { TelemetryModel } from './model.js';
import { publishWorkoutUpdate } from './socket.js';
import type { TelemetryQuery } from './validator.js';

export type TelemetryRecord = TelemetryPayload & { receivedAt: string };

export type IngestResult =
  | { deduplicated: false; telemetry: TelemetryPayload }
  | { deduplicated: true; eventId: string };

export interface TelemetryService {
  ingest(payload: TelemetryPayload): Promise<IngestResult>;
  list(query: TelemetryQuery): Promise<TelemetryRecord[]>;
}

interface Deps {
  config: Pick<AppConfig, 'DEMO_WEIGHT_KG'>;
  devices: DevicesService;
  workouts: WorkoutsService;
  realtime: Realtime;
}

/** The ESP32 posts every ~2 s; gaps longer than this are treated as one nominal interval. */
const NOMINAL_INTERVAL_MS = 2000;
const MAX_INTERVAL_MS = 10_000;

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

export function createTelemetryService({ config, devices, workouts, realtime }: Deps): TelemetryService {
  return {
    async ingest(payload) {
      const timestamp = new Date(payload.timestamp);

      // Interval covered by this event (device clock), for the MET calorie estimate.
      const previous = await devices.getLastTelemetryAt(payload.deviceId);
      const delta = previous ? timestamp.getTime() - previous.getTime() : 0;
      const intervalMs = delta > 0 && delta <= MAX_INTERVAL_MS ? delta : NOMINAL_INTERVAL_MS;
      const intervalCalories = calculateIntervalCalories(
        payload.exercise,
        intervalMs / 60_000,
        config.DEMO_WEIGHT_KG,
      );

      try {
        await TelemetryModel.create({ ...payload, timestamp, estimatedCalories: intervalCalories });
      } catch (err) {
        // Same eventId already stored: safe retry, do not insert, do not re-broadcast.
        if (isDuplicateKeyError(err)) return { deduplicated: true, eventId: payload.eventId };
        throw err;
      }

      // Telemetry is already persisted; a state hiccup must not fail the request
      // (the device would retry and hit the dedup path, skipping this update).
      let deviceState;
      let activeWorkout = null;
      try {
        deviceState = await devices.recordReport({
          deviceId: payload.deviceId,
          mode: payload.mode,
          exercise: payload.exercise,
          confidenceScore: payload.confidenceScore,
          steps: payload.steps,
          squatReps: payload.squatReps,
          jumpingJackReps: payload.jumpingJackReps,
          intervalCalories,
          telemetryAt: timestamp,
          at: new Date(),
        });
        if (payload.mode === 'workout') {
          activeWorkout = await workouts.recordLiveTelemetry({
            deviceId: payload.deviceId,
            squatReps: payload.squatReps,
            jumpingJackReps: payload.jumpingJackReps,
            repetitions: payload.repetitions ?? payload.squatReps + payload.jumpingJackReps,
            intervalCalories,
          });
        }
      } catch (err) {
        console.error('[telemetry] failed to update device/workout state:', err);
      }

      publishWorkoutUpdate(realtime, {
        kind: 'telemetry',
        telemetry: payload,
        deviceState,
        activeWorkout,
        emittedAt: new Date().toISOString(),
      });
      return { deduplicated: false, telemetry: payload };
    },

    async list(query) {
      const filter: Record<string, unknown> = {};
      if (query.deviceId) filter.deviceId = query.deviceId;
      if (query.mode) filter.mode = query.mode;
      if (query.exercise) filter.exercise = query.exercise;

      const docs = await TelemetryModel.find(filter)
        .sort({ timestamp: -1 })
        .limit(query.limit)
        .lean();

      return docs.map((d) => ({
        deviceId: d.deviceId,
        mode: d.mode as Mode,
        exercise: (d.exercise ?? 'rest') as Exercise,
        confidenceScore: d.confidenceScore ?? null,
        steps: d.steps ?? 0,
        squatReps: d.squatReps ?? 0,
        jumpingJackReps: d.jumpingJackReps ?? 0,
        repetitions: d.repetitions ?? null,
        timestamp: d.timestamp.toISOString(),
        eventId: d.eventId,
        protocolVersion: 'v1' as const,
        receivedAt: (d.receivedAt ?? d.timestamp).toISOString(),
      }));
    },
  };
}
