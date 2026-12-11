import { validateStartWorkout, validateStopWorkout } from '@gerak-in/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, badRequest } from '../../middleware/errors.js';
import type { WorkoutsService } from './service.js';

const listQuery = z.object({
  deviceId: z.string().min(1).max(64).optional(),
  status: z.enum(['active', 'completed']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export function createWorkoutsRouter(service: WorkoutsService): Router {
  const router = Router();

  // GET /api/workouts?deviceId=&status=&limit=  -> newest first
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const parsed = listQuery.safeParse(req.query);
      if (!parsed.success) {
        throw badRequest(
          'Invalid query parameters',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        );
      }
      res.json(await service.list(parsed.data));
    }),
  );

  // POST /api/workouts -> start a session (201)
  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const result = validateStartWorkout(req.body);
      if (!result.ok) throw badRequest('Invalid workout payload', result.errors);
      res.status(201).json(await service.start(result.value));
    }),
  );

  // POST /api/workouts/:id/stop -> finalize (duration, calories, confidence)
  router.post(
    '/:id/stop',
    asyncHandler(async (req, res) => {
      const result = validateStopWorkout(req.body);
      if (!result.ok) throw badRequest('Invalid stop payload', result.errors);
      const id = String(req.params.id);
      res.json(await service.stop(id, result.value));
    }),
  );

  return router;
}
