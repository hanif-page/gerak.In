import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../src/app.js';
import { DeviceStateModel } from '../../src/modules/devices/model.js';
import { TelemetryModel } from '../../src/modules/telemetry/model.js';
import { WorkoutSessionModel } from '../../src/modules/workouts/model.js';
import { startTestDb, stopTestDb, testConfig } from '../helpers.js';

// Jest runs with cwd = apps/backend
const simulator = resolve(process.cwd(), '../../model-training/device-simulator/index.js');

let mongod: MongoMemoryServer;
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  mongod = await startTestDb();
  server = createServer(createApp({ config: testConfig() }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await stopTestDb(mongod);
});

const run = (args: string[]) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((res) => {
    execFile('node', [simulator, '--base-url', baseUrl, '--interval', '200', ...args], (err, stdout, stderr) =>
      res({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
    );
  });

describe('device simulator -> backend -> MongoDB', () => {
  it('workout mode: start -> telemetry -> stop, with a finalized summary', async () => {
    const out = await run([
      '--device-id', 'sim-workout',
      '--mode', 'workout',
      '--exercise', 'jumping-jack',
      '--duration', '0.05', // 3 seconds
      '--confidence', '80',
    ]);
    
    // TEST CODE (and then run "npx --workspace=@gerak-in/backend jest tests/e2e/deviceSimulator.test.ts")
    if (out.code !== 0) console.error('SIMULATOR STDERR:', out.stderr, 'STDOUT:', out.stdout);
    
    expect(out.code).toBe(0);

    const telemetry = await TelemetryModel.find({ deviceId: 'sim-workout', mode: 'workout' }).lean();
    expect(telemetry.length).toBeGreaterThan(3);
    expect(telemetry.every((t) => t.mode === 'workout' && t.exercise === 'jumping-jack')).toBe(true);
    expect(telemetry.every((t) => (t.confidenceScore ?? -1) >= 75 && (t.confidenceScore ?? 101) <= 85)).toBe(true);
    expect(new Set(telemetry.map((t) => t.eventId)).size).toBe(telemetry.length);

    const session = await WorkoutSessionModel.findOne({ deviceId: 'sim-workout' }).lean();
    expect(session?.status).toBe('completed');
    expect(session?.calories).toMatch(/^\d+\.\d$/);
    expect(session?.confidenceScore).toBeGreaterThanOrEqual(75);

    // After stop the simulator reports normal mode, acknowledging the return command.
    const device = await DeviceStateModel.findOne({ deviceId: 'sim-workout' }).lean();
    expect(device?.desiredMode).toBe('normal');
    expect(device?.acknowledgedMode).toBe('normal');
  });

  it('normal mode: telemetry carries exercise null and confidenceScore null', async () => {
    const out = await run(['--device-id', 'sim-normal', '--mode', 'normal', '--duration', '0.03']);
    expect(out.code).toBe(0);
    const telemetry = await TelemetryModel.find({ deviceId: 'sim-normal' }).lean();
    expect(telemetry.length).toBeGreaterThan(0);
    expect(telemetry.every((t) => t.mode === 'normal' && t.confidenceScore === null && t.exercise === null)).toBe(true);
    expect(await WorkoutSessionModel.countDocuments({ deviceId: 'sim-normal' })).toBe(0);
  });

  it('exits non-zero on invalid arguments', async () => {
    const out = await run(['--mode', 'sprint']);
    expect(out.code).not.toBe(0);
  });
});
