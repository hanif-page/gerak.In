import cors from 'cors';
import express, { type Express } from 'express';
import type { AppConfig } from './config/index.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { createDevicesRouter } from './modules/devices/routes.js';
import { createDevicesService } from './modules/devices/service.js';
import { createTelemetryRouter } from './modules/telemetry/routes.js';
import { createTelemetryService } from './modules/telemetry/service.js';
import { createWorkoutsRouter } from './modules/workouts/routes.js';
import { createWorkoutsService } from './modules/workouts/service.js';
import { createNoopRealtime, type Realtime } from './realtime/socket.js';

export interface AppDeps {
  config: AppConfig;
  /** Defaults to a no-op so the app is testable without Socket.IO. */
  realtime?: Realtime;
}

/** Express app, independently testable (no listen, no DB connect). */
export function createApp({ config, realtime = createNoopRealtime() }: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: config.CORS_ORIGINS.includes('*') ? true : config.CORS_ORIGINS }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString(), env: config.NODE_ENV });
  });

  const devices = createDevicesService({ realtime });
  const workouts = createWorkoutsService({ config, devices, realtime });
  const telemetry = createTelemetryService({ config, devices, workouts, realtime });

  app.use('/api/telemetry', createTelemetryRouter(telemetry));
  app.use('/api/workouts', createWorkoutsRouter(workouts));
  app.use('/api/device-status', createDevicesRouter(devices));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
