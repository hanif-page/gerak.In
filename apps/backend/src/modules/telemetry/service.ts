import type { Exercise, Mode, TelemetryPayload } from '@gerak-in/contracts';
import type { Realtime } from '../../realtime/socket.js';
import type { DevicesService } from '../devices/service.js';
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
  devices: DevicesService;
  realtime: Realtime;
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

export function createTelemetryService({ devices, realtime }: Deps): TelemetryService {
  return {
    async ingest(payload) {
      const timestamp = new Date(payload.timestamp);
      try {
        await TelemetryModel.create({ ...payload, timestamp });
      } catch (err) {
        // Same eventId already stored: safe retry, do not insert, do not re-broadcast.
        if (isDuplicateKeyError(err)) return { deduplicated: true, eventId: payload.eventId };
        throw err;
      }

      // Telemetry is already persisted; a device-state hiccup must not fail the request
      // (the device would retry and hit the dedup path, skipping this update).
      try {
        await devices.recordReport({
          deviceId: payload.deviceId,
          mode: payload.mode,
          exercise: payload.exercise,
          at: new Date(),
        });
      } catch (err) {
        console.error('[telemetry] failed to update device state:', err);
      }

      publishWorkoutUpdate(realtime, {
        kind: 'telemetry',
        telemetry: payload,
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
        exercise: (d.exercise ?? null) as Exercise | null,
        confidenceScore: d.confidenceScore ?? null,
        timestamp: d.timestamp.toISOString(),
        eventId: d.eventId,
        protocolVersion: 'v1' as const,
        receivedAt: (d.receivedAt ?? d.timestamp).toISOString(),
      }));
    },
  };
}
