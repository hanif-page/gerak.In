import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { io as connect, type Socket } from 'socket.io-client';
import { createApp } from '../../src/app.js';
import { createRealtime } from '../../src/realtime/socket.js';
import { startTestDb, stopTestDb, testConfig } from '../helpers.js';
import telemetry from '../fixtures/telemetry.json' with { type: 'json' };

let mongod: MongoMemoryServer;
let server: Server;
let realtime: ReturnType<typeof createRealtime>;
let baseUrl: string;
let client: Socket;

const next = <T>(socket: Socket, event: string) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), 10000);
    socket.once(event, (payload: T) => {
      clearTimeout(t);
      resolve(payload);
    });
  });

const post = (path: string, body: unknown) =>
  fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  mongod = await startTestDb();
  const config = testConfig();
  server = createServer();
  realtime = createRealtime(server, config.CORS_ORIGINS);
  server.on('request', createApp({ config, realtime }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  client = connect(baseUrl, { transports: ['websocket'] });
  await next(client, 'connect');
});

afterAll(async () => {
  client.close();
  await realtime.close();
  await stopTestDb(mongod);
});

describe('Socket.IO', () => {
  it('broadcasts workoutUpdate when telemetry is persisted', async () => {
    const pending = next<any>(client, 'workoutUpdate');
    const res = await post('/api/telemetry', telemetry.workout);
    expect(res.status).toBe(201);
    const event = await pending;
    expect(event.kind).toBe('telemetry');
    expect(event.telemetry.eventId).toBe(telemetry.workout.eventId);
  });

  it('does not broadcast duplicates', async () => {
    let count = 0;
    const onUpdate = () => (count += 1);
    client.on('workoutUpdate', onUpdate);
    const res = await post('/api/telemetry', telemetry.workout); // same eventId again
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    client.off('workoutUpdate', onUpdate);
    expect(count).toBe(0);
  });

  it('broadcasts deviceStateUpdate and workout lifecycle events', async () => {
    const device = next<any>(client, 'deviceStateUpdate');
    const started = next<any>(client, 'workoutUpdate');
    const res = await post('/api/workouts', { deviceId: 'esp32-socket-001', exercise: 'jumping-jack' });
    expect(res.status).toBe(201);
    expect((await device).desiredMode).toBe('workout');
    const s = await started;
    expect(s.kind).toBe('workout_started');

    const stopped = next<any>(client, 'workoutUpdate');
    const stop = await post(`/api/workouts/${s.workout.id}/stop`, {});
    expect(stop.status).toBe(200);
    expect((await stopped).kind).toBe('workout_stopped');
  });
});
