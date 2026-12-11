// apps/backend/src/modules/devices/routes.ts

import { validateSetDesiredState } from '@gerak-in/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, badRequest } from '../../middleware/errors.js';
import type { DevicesService } from './service.js';

const querySchema = z.object({ deviceId: z.string().min(1).max(64).optional() });

export function createDevicesRouter(service: DevicesService): Router {
  const router = Router();

  // GET /api/device-status?deviceId=x -> DeviceState (the ESP32 polls this every ~2s)
  // GET /api/device-status           -> { devices: DeviceState[] }
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const parsed = querySchema.safeParse(req.query);
      if (!parsed.success) throw badRequest('Invalid query parameters');
      if (parsed.data.deviceId) {
        res.json(await service.get(parsed.data.deviceId));
        return;
      }
      res.json({ devices: await service.list() });
    }),
  );

  // POST /api/device-status -> update desired state
  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const result = validateSetDesiredState(req.body);
      if (!result.ok) throw badRequest('Invalid device state payload', result.errors);
      res.json(await service.setDesired(result.value));
    }),
  );

  return router;
}
