// apps/backend/src/modules/devices/service.ts

import {
  COMMAND_ACK_TIMEOUT_MS,
  type CommandPayload,
  type CommandStatus,
  type DeviceState,
  type Exercise,
  type Mode,
  type SetDesiredStatePayload,
  type WorkoutTargetExercise,
} from '@gerak-in/contracts';
import type { Realtime } from '../../realtime/socket.js';
import { formatCalories, jakartaDayKey } from '../workouts/calculator.js';
import { DeviceStateModel } from './model.js';
import { publishDeviceStateUpdate } from './socket.js';

export interface DeviceReport {
  deviceId: string;
  mode: Mode;
  exercise: Exercise;
  confidenceScore: number | null;
  steps: number;
  squatReps: number;
  jumpingJackReps: number;
  /** Calories estimated for the interval this telemetry covers (unrounded). */
  intervalCalories: number;
  /** Device occurrence time of the telemetry. */
  telemetryAt: Date;
  /** Server receipt time. */
  at: Date;
}

export interface DevicesService {
  get(deviceId: string): Promise<DeviceState>;
  list(): Promise<DeviceState[]>;
  /** PWA/backend sets the state the device should move to (idempotent). */
  setDesired(payload: SetDesiredStatePayload): Promise<DeviceState>;
  /** Telemetry carries the device's actual mode: that is the acknowledgement. */
  recordReport(report: DeviceReport): Promise<DeviceState>;
  /** Device time of the previous telemetry, used to size the next calorie interval. */
  getLastTelemetryAt(deviceId: string): Promise<Date | null>;
}

interface Deps {
  realtime: Realtime;
}

interface DeviceDoc {
  deviceId: string;
  desiredMode: Mode;
  desiredExercise: WorkoutTargetExercise | null;
  desiredRevision: number;
  desiredUpdatedAt: Date;
  acknowledgedMode: Mode | null;
  acknowledgedExercise: Exercise | null;
  acknowledgedAt: Date | null;
  lastSeenAt: Date | null;
  currentDayKey?: string | null;
  dailySteps?: number;
  dailyCalories?: number;
  lastTelemetryAt?: Date | null;
  confidenceScore?: number | null;
  squatReps?: number;
  jumpingJackReps?: number;
  updatedAt?: Date;
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

function computeStatus(doc: DeviceDoc, now: number): CommandStatus {
  const modeOk = doc.acknowledgedMode === doc.desiredMode;
  // `auto` (TinyML auto-detect) is satisfied by any workout-mode report.
  const exerciseOk =
    doc.desiredMode === 'normal' ||
    doc.desiredExercise === null ||
    doc.desiredExercise === 'auto' ||
    doc.acknowledgedExercise === doc.desiredExercise;
  if (modeOk && exerciseOk) return 'synced';
  return now - doc.desiredUpdatedAt.getTime() > COMMAND_ACK_TIMEOUT_MS ? 'timed_out' : 'pending';
}

export function toDeviceState(doc: DeviceDoc, now = Date.now()): DeviceState {
  const commandStatus = computeStatus(doc, now);
  const command: CommandPayload | null =
    commandStatus === 'synced'
      ? null
      : {
          commandId: `${doc.deviceId}-cmd-${doc.desiredRevision}`,
          targetMode: doc.desiredMode,
          targetExercise: doc.desiredExercise,
          timestamp: doc.desiredUpdatedAt.toISOString(),
        };
  // Daily totals belong to one Asia/Jakarta day; a stale day reads as zero.
  const isToday = doc.currentDayKey === jakartaDayKey(new Date(now));
  return {
    deviceId: doc.deviceId,
    desiredMode: doc.desiredMode,
    desiredExercise: doc.desiredExercise,
    acknowledgedMode: doc.acknowledgedMode,
    acknowledgedExercise: doc.acknowledgedExercise,
    acknowledgedAt: iso(doc.acknowledgedAt),
    lastSeenAt: iso(doc.lastSeenAt),
    commandStatus,
    command,
    updatedAt: iso(doc.updatedAt),
    dailySteps: isToday ? (doc.dailySteps ?? 0) : 0,
    dailyCalories: formatCalories(isToday ? (doc.dailyCalories ?? 0) : 0),
    confidenceScore: doc.confidenceScore ?? null,
    squatReps: doc.squatReps ?? 0,
    jumpingJackReps: doc.jumpingJackReps ?? 0,
  };
}

/** What a device that has never been seen looks like (nothing pending). */
function unknownDevice(deviceId: string): DeviceState {
  return {
    deviceId,
    desiredMode: 'normal',
    desiredExercise: null,
    acknowledgedMode: null,
    acknowledgedExercise: null,
    acknowledgedAt: null,
    lastSeenAt: null,
    commandStatus: 'synced',
    command: null,
    updatedAt: null,
    dailySteps: 0,
    dailyCalories: formatCalories(0),
    confidenceScore: null,
    squatReps: 0,
    jumpingJackReps: 0,
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

export function createDevicesService({ realtime }: Deps): DevicesService {
  return {
    async get(deviceId) {
      const doc = await DeviceStateModel.findOne({ deviceId }).lean<DeviceDoc>();
      return doc ? toDeviceState(doc) : unknownDevice(deviceId);
    },

    async list() {
      const docs = await DeviceStateModel.find().sort({ deviceId: 1 }).lean<DeviceDoc[]>();
      const now = Date.now();
      return docs.map((d) => toDeviceState(d, now));
    },

    async setDesired({ deviceId, desiredMode, desiredExercise }) {
      const existing = await DeviceStateModel.findOne({ deviceId }).lean<DeviceDoc>();

      // Repeated identical command: keep the revision and the ack deadline untouched.
      if (
        existing &&
        existing.desiredMode === desiredMode &&
        existing.desiredExercise === desiredExercise
      ) {
        return toDeviceState(existing);
      }

      const now = new Date();
      const updated = await DeviceStateModel.findOneAndUpdate(
        { deviceId },
        {
          $set: { desiredMode, desiredExercise, desiredUpdatedAt: now },
          $inc: { desiredRevision: 1 },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).lean<DeviceDoc>();

      const state = toDeviceState(updated!);
      publishDeviceStateUpdate(realtime, state);
      return state;
    },

    async getLastTelemetryAt(deviceId) {
      const doc = await DeviceStateModel.findOne({ deviceId })
        .select('lastTelemetryAt')
        .lean<{ lastTelemetryAt?: Date | null }>();
      return doc?.lastTelemetryAt ?? null;
    },

    async recordReport(report) {
      const { deviceId, mode, exercise, at } = report;
      const dayKey = jakartaDayKey(report.telemetryAt);
      const live = {
        dailySteps: report.steps,
        confidenceScore: report.confidenceScore,
        squatReps: report.squatReps,
        jumpingJackReps: report.jumpingJackReps,
        lastTelemetryAt: report.telemetryAt,
      };
      let existing = await DeviceStateModel.findOne({ deviceId }).lean<DeviceDoc>();

      if (!existing) {
        // First contact: adopt the reported state as both desired and acknowledged.
        try {
          const created = await DeviceStateModel.create({
            deviceId,
            desiredMode: mode,
            desiredExercise: mode === 'workout' ? 'auto' : null,
            desiredUpdatedAt: at,
            acknowledgedMode: mode,
            acknowledgedExercise: exercise,
            acknowledgedAt: at,
            lastSeenAt: at,
            currentDayKey: dayKey,
            dailyCalories: report.intervalCalories,
            ...live,
          });
          const state = toDeviceState(created.toObject() as unknown as DeviceDoc);
          publishDeviceStateUpdate(realtime, state);
          return state;
        } catch (err) {
          if (!isDuplicateKeyError(err)) throw err;
          existing = await DeviceStateModel.findOne({ deviceId }).lean<DeviceDoc>();
        }
      }

      const changed =
        existing!.acknowledgedMode !== mode || existing!.acknowledgedExercise !== exercise;
      const sameDay = existing!.currentDayKey === dayKey;

      const updated = await DeviceStateModel.findOneAndUpdate(
        { deviceId },
        {
          $set: {
            lastSeenAt: at,
            currentDayKey: dayKey,
            ...live,
            ...(sameDay ? {} : { dailyCalories: report.intervalCalories }),
            ...(changed
              ? { acknowledgedMode: mode, acknowledgedExercise: exercise, acknowledgedAt: at }
              : {}),
          },
          ...(sameDay ? { $inc: { dailyCalories: report.intervalCalories } } : {}),
        },
        { new: true },
      ).lean<DeviceDoc>();

      const state = toDeviceState(updated!);
      // Only broadcast real transitions, not every heartbeat (live values ride on workoutUpdate).
      if (changed) publishDeviceStateUpdate(realtime, state);
      return state;
    },
  };
}
