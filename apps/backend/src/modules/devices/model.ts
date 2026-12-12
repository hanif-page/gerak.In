import { EXERCISES, MODES, WORKOUT_TARGET_EXERCISES } from '@gerak-in/contracts';
import { Schema, model } from 'mongoose';

const deviceStateSchema = new Schema(
  {
    deviceId: { type: String, required: true },
    desiredMode: { type: String, enum: [...MODES], default: 'normal' },
    desiredExercise: { type: String, enum: [...WORKOUT_TARGET_EXERCISES, null], default: null },
    /** Incremented on every changed desired state; forms the commandId. */
    desiredRevision: { type: Number, default: 0 },
    desiredUpdatedAt: { type: Date, default: Date.now },
    acknowledgedMode: { type: String, enum: [...MODES, null], default: null },
    acknowledgedExercise: { type: String, enum: [...EXERCISES, null], default: null },
    acknowledgedAt: { type: Date, default: null },
    lastSeenAt: { type: Date, default: null },
    /** Live values from the latest telemetry; calories accumulate per Asia/Jakarta day. */
    currentDayKey: { type: String, default: null },
    dailySteps: { type: Number, default: 0, min: 0 },
    dailyCalories: { type: Number, default: 0, min: 0 },
    lastTelemetryAt: { type: Date, default: null },
    confidenceScore: { type: Number, min: 0, max: 100, default: null },
    squatReps: { type: Number, default: 0, min: 0 },
    jumpingJackReps: { type: Number, default: 0, min: 0 },
  },
  { collection: 'device_states', timestamps: true, versionKey: false },
);

deviceStateSchema.index({ deviceId: 1 }, { unique: true });

export const DeviceStateModel = model('DeviceState', deviceStateSchema);
