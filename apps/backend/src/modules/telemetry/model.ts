import { EXERCISES, MODES } from '@gerak-in/contracts';
import { Schema, model } from 'mongoose';

const telemetrySchema = new Schema(
  {
    deviceId: { type: String, required: true },
    mode: { type: String, enum: ['normal', 'workout'], required: true },
    exercise: { type: String, enum: ['push-up', 'jumping-jack', 'squat', 'rest', null], default: null },
    confidenceScore: { type: Number, min: 0, max: 100, default: null },
    repetitions: { type: Number, min: 0, default: null }, // <-- ADD THIS
    timestamp: { type: Date, required: true },
    eventId: { type: String, required: true, unique: true },
    receivedAt: { type: Date, default: Date.now },
  },
  { collection: 'telemetry', versionKey: false },
);

telemetrySchema.index({ eventId: 1 }, { unique: true });
telemetrySchema.index({ deviceId: 1, timestamp: -1 });
telemetrySchema.index({ timestamp: -1, mode: 1 });

export const TelemetryModel = model('Telemetry', telemetrySchema);
