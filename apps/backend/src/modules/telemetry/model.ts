import { EXERCISES, MODES } from '@gerak-in/contracts';
import { Schema, model } from 'mongoose';

const telemetrySchema = new Schema(
  {
    deviceId: { type: String, required: true },
    mode: { type: String, enum: [...MODES], required: true },
    exercise: { type: String, enum: [...EXERCISES, null], default: 'rest' },
    confidenceScore: { type: Number, min: 0, max: 100, default: null },
    steps: { type: Number, min: 0, default: 0 },
    squatReps: { type: Number, min: 0, default: 0 },
    jumpingJackReps: { type: Number, min: 0, default: 0 },
    repetitions: { type: Number, min: 0, default: null },
    /** Calories attributed to the interval this event covers (MET x weight x interval / 200). */
    estimatedCalories: { type: Number, min: 0, default: 0 },
    timestamp: { type: Date, required: true },
    eventId: { type: String, required: true },
    receivedAt: { type: Date, default: Date.now },
  },
  { collection: 'telemetry', versionKey: false },
);

telemetrySchema.index({ eventId: 1 }, { unique: true });
telemetrySchema.index({ deviceId: 1, timestamp: -1 });
telemetrySchema.index({ timestamp: -1, mode: 1 });

export const TelemetryModel = model('Telemetry', telemetrySchema);
