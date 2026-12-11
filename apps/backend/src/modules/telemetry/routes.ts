import { Router } from 'express';
import { asyncHandler } from '../../middleware/errors.js';
import type { TelemetryService } from './service.js';
import { parseTelemetryBody, parseTelemetryQuery } from './validator.js';

export function createTelemetryRouter(service: TelemetryService): Router {
  const router = Router();

  // GET /api/telemetry?deviceId=&mode=&exercise=&limit=  -> newest first
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const query = parseTelemetryQuery(req.query);
      res.json(await service.list(query));
    }),
  );

  // POST /api/telemetry -> 201 created | 200 { deduplicated: true }
  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const payload = parseTelemetryBody(req.body);
      const result = await service.ingest(payload);
      res.status(result.deduplicated ? 200 : 201).json(result);
    }),
  );

  return router;
}
