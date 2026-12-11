// apps/backend/src/modules/telemetry/validator.ts

import {
  EXERCISES,
  MODES,
  validateTelemetry,
  type Exercise,
  type Mode,
  type TelemetryPayload,
} from '@gerak-in/contracts';
import { z } from 'zod';
import { badRequest } from '../../middleware/errors.js';

export function parseTelemetryBody(body: unknown): TelemetryPayload {
  const result = validateTelemetry(body);
  if (!result.ok) throw badRequest('Invalid telemetry payload', result.errors);
  return result.value;
}

const querySchema = z.object({
  deviceId: z.string().min(1).max(64).optional(),
  mode: z.enum(MODES).optional(),
  exercise: z.enum(EXERCISES).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

export interface TelemetryQuery {
  deviceId?: string;
  mode?: Mode;
  exercise?: Exercise;
  limit: number;
}

export function parseTelemetryQuery(query: unknown): TelemetryQuery {
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) {
    throw badRequest(
      'Invalid query parameters',
      parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    );
  }
  return parsed.data;
}
