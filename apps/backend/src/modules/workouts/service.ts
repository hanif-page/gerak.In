import type {
  Exercise,
  StartWorkoutPayload,
  StopWorkoutPayload,
  WorkoutStatus,
  WorkoutSummary,
} from '@gerak-in/contracts';
import mongoose from 'mongoose';
import type { AppConfig } from '../../config/index.js';
import { HttpError } from '../../middleware/errors.js';
import type { Realtime } from '../../realtime/socket.js';
import type { DevicesService } from '../devices/service.js';
import { TelemetryModel } from '../telemetry/model.js';
import { publishWorkoutUpdate } from '../telemetry/socket.js';
import {
  calculateCalories,
  formatCalories,
  formatDuration,
  minutesBetween,
} from './calculator.js';
import { WorkoutSessionModel } from './model.js';

export interface WorkoutListQuery {
  deviceId?: string;
  status?: WorkoutStatus;
  limit: number;
}

export interface WorkoutsService {
  start(payload: StartWorkoutPayload): Promise<WorkoutSummary>;
  stop(id: string, body: StopWorkoutPayload): Promise<WorkoutSummary>;
  list(query: WorkoutListQuery): Promise<WorkoutSummary[]>;
}

interface Deps {
  config: Pick<AppConfig, 'DEMO_WEIGHT_KG'>;
  devices: DevicesService;
  realtime: Realtime;
}

interface SessionDoc {
  _id: mongoose.Types.ObjectId;
  deviceId: string;
  exercise: Exercise;
  status: WorkoutStatus;
  repetitions: number;
  durationMinutes: number;
  calories: string | null;
  confidenceScore: number | null;
  startTime: Date;
  endTime: Date | null;
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

export function toWorkoutSummary(doc: SessionDoc, now = new Date()): WorkoutSummary {
  // Active sessions show live elapsed time; completed ones show the stored duration.
  const minutes =
    doc.status === 'active' ? minutesBetween(doc.startTime, now) : doc.durationMinutes;
  return {
    id: doc._id.toString(),
    deviceId: doc.deviceId,
    exercise: doc.exercise,
    repetitions: doc.repetitions,
    duration: formatDuration(minutes),
    calories: doc.calories,
    confidenceScore: doc.confidenceScore ?? null,
    startTime: doc.startTime.toISOString(),
    endTime: doc.endTime ? doc.endTime.toISOString() : null,
    status: doc.status,
  };
}

export function createWorkoutsService({ config, devices, realtime }: Deps): WorkoutsService {
  const emit = (kind: 'workout_started' | 'workout_stopped', workout: WorkoutSummary) =>
    publishWorkoutUpdate(realtime, { kind, workout, emittedAt: new Date().toISOString() });

  /** Average model confidence over workout-mode telemetry inside the session window. */
  async function averageConfidence(deviceId: string, start: Date, end: Date) {
    const [row] = await TelemetryModel.aggregate<{ avg: number }>([
      {
        $match: {
          deviceId,
          mode: 'workout',
          confidenceScore: { $ne: null },
          timestamp: { $gte: start, $lte: end },
        },
      },
      { $group: { _id: null, avg: { $avg: '$confidenceScore' } } },
    ]);
    return row ? Math.round(row.avg) : null;
  }

  return {
    async start({ deviceId, exercise }) {
      let doc;
      try {
        doc = await WorkoutSessionModel.create({
          deviceId,
          exercise,
          status: 'active',
          startTime: new Date(),
        });
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          throw new HttpError(
            409,
            'WORKOUT_ALREADY_ACTIVE',
            `Device ${deviceId} already has an active workout`,
          );
        }
        throw err;
      }

      // The "start command": the device discovers it by polling /api/device-status.
      await devices.setDesired({ deviceId, desiredMode: 'workout', desiredExercise: exercise });

      const summary = toWorkoutSummary(doc.toObject() as unknown as SessionDoc);
      emit('workout_started', summary);
      return summary;
    },

    async stop(id, body) {
      if (!/^[a-f\d]{24}$/i.test(id)) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid workout id');
      }
      const session = await WorkoutSessionModel.findById(id).lean<SessionDoc>();
      if (!session) throw new HttpError(404, 'WORKOUT_NOT_FOUND', 'Workout not found');

      // Repeated stop is safe: return the already finalized summary.
      if (session.status === 'completed') return toWorkoutSummary(session);

      const endTime = new Date();
      // Duration comes from server-side start/stop timestamps (calorie-calculation.md).
      const durationMinutes =
        Math.round(minutesBetween(session.startTime, endTime) * 10000) / 10000;
      const weightKg = config.DEMO_WEIGHT_KG;
      const calories = formatCalories(calculateCalories(session.exercise, durationMinutes, weightKg));
      const confidenceScore = await averageConfidence(session.deviceId, session.startTime, endTime);

      const finalized = await WorkoutSessionModel.findOneAndUpdate(
        { _id: id, status: 'active' },
        {
          $set: {
            status: 'completed',
            endTime,
            durationMinutes,
            calories,
            confidenceScore,
            weightKg,
            ...(body.repetitions !== undefined ? { repetitions: body.repetitions } : {}),
          },
        },
        { new: true },
      ).lean<SessionDoc>();

      // Lost a race with another stop request: return whatever won.
      if (!finalized) {
        const current = await WorkoutSessionModel.findById(id).lean<SessionDoc>();
        return toWorkoutSummary(current!);
      }

      await devices.setDesired({
        deviceId: session.deviceId,
        desiredMode: 'normal',
        desiredExercise: null,
      });

      const summary = toWorkoutSummary(finalized);
      emit('workout_stopped', summary);
      return summary;
    },

    async list({ deviceId, status, limit }) {
      const filter: Record<string, unknown> = {};
      if (deviceId) filter.deviceId = deviceId;
      if (status) filter.status = status;
      const docs = await WorkoutSessionModel.find(filter)
        .sort({ startTime: -1 })
        .limit(limit)
        .lean<SessionDoc[]>();
      const now = new Date();
      return docs.map((d) => toWorkoutSummary(d, now));
    },
  };
}
