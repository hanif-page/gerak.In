import { EXERCISES, MODES } from '@gerak-in/contracts';
import { Schema, model } from 'mongoose';

const deviceStateSchema = new Schema(
  {
    deviceId: { type: String, required: true },
    desiredMode: { type: String, enum: [...MODES], default: 'normal' },
    desiredExercise: { type: String, enum: [...EXERCISES, null], default: null },
    /** Incremented on every changed desired state; forms the commandId. */
    desiredRevision: { type: Number, default: 0 },
    desiredUpdatedAt: { type: Date, default: Date.now },
    acknowledgedMode: { type: String, enum: [...MODES, null], default: null },
    acknowledgedExercise: { type: String, enum: [...EXERCISES, null], default: null },
    acknowledgedAt: { type: Date, default: null },
    lastSeenAt: { type: Date, default: null },
  },
  { collection: 'device_states', timestamps: true, versionKey: false },
);

deviceStateSchema.index({ deviceId: 1 }, { unique: true });

export const DeviceStateModel = model('DeviceState', deviceStateSchema);
