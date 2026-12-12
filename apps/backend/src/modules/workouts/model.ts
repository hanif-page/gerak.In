import { WORKOUT_TARGET_EXERCISES } from '@gerak-in/contracts';
import { Schema, model } from 'mongoose';

const workoutSessionSchema = new Schema(
  {
    deviceId: { type: String, required: true },
    exercise: { type: String, enum: [...WORKOUT_TARGET_EXERCISES], default: 'auto', required: true },
    status: { type: String, enum: ['active', 'completed'], default: 'active', required: true },
    repetitions: { type: Number, default: 0, min: 0 },
    squatReps: { type: Number, default: 0, min: 0 },
    jumpingJackReps: { type: Number, default: 0, min: 0 },
    /** Calories accumulated from live telemetry intervals while the session is active. */
    liveCalories: { type: Number, default: 0, min: 0 },
    telemetryCount: { type: Number, default: 0, min: 0 },
    durationMinutes: { type: Number, default: 0, min: 0 },
    calories: { type: String, default: null }, // stored as string, e.g. "13.3"
    confidenceScore: { type: Number, min: 0, max: 100, default: null },
    startTime: { type: Date, required: true },
    endTime: { type: Date, default: null },
    /** Profile weight used for the estimate, so later .env changes don't rewrite history. */
    weightKg: { type: Number, default: null },
  },
  { collection: 'workout_sessions', timestamps: true },
);

workoutSessionSchema.index({ deviceId: 1, startTime: -1 });
// At most one active session per device (also guards against double-start races).
workoutSessionSchema.index(
  { deviceId: 1 },
  { unique: true, partialFilterExpression: { status: 'active' } },
);

export const WorkoutSessionModel = model('WorkoutSession', workoutSessionSchema);
