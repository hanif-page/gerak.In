import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { DeviceStateModel } from '../../src/modules/devices/model.js';
import { FakeRealtime, clearDb, startTestDb, stopTestDb, testConfig } from '../helpers.js';

let mongod: MongoMemoryServer;
const realtime = new FakeRealtime();
const app = createApp({ config: testConfig(), realtime });
const deviceId = 'esp32-dev-001';

beforeAll(async () => {
  mongod = await startTestDb();
});
afterAll(async () => {
  await stopTestDb(mongod);
});
beforeEach(async () => {
  await clearDb();
  realtime.reset();
});

const setDesired = (body: object) => request(app).post('/api/device-status').send(body);
const report = (n: number, mode: 'normal' | 'workout', exercise: string | null) =>
  request(app)
    .post('/api/telemetry')
    .send({
      deviceId,
      mode,
      exercise,
      confidenceScore: mode === 'workout' ? 70 : null,
      timestamp: new Date().toISOString(),
      eventId: `${deviceId}-${n}`,
      protocolVersion: 'v1',
    });

describe('/api/device-status', () => {
  it('unknown device -> default state with nothing pending', async () => {
    const res = await request(app).get(`/api/device-status?deviceId=${deviceId}`).expect(200);
    expect(res.body).toMatchObject({
      deviceId,
      desiredMode: 'normal',
      acknowledgedMode: null,
      commandStatus: 'synced',
      command: null,
    });
  });

  it('POST updates the desired state and starts as pending', async () => {
    const res = await setDesired({ deviceId, desiredMode: 'workout', desiredExercise: 'squat' }).expect(200);
    expect(res.body).toMatchObject({
      desiredMode: 'workout',
      desiredExercise: 'squat',
      commandStatus: 'pending',
    });
    expect(res.body.command.commandId).toBe(`${deviceId}-cmd-1`);
    expect(realtime.of('deviceStateUpdate')).toHaveLength(1);
  });

  it('pending -> synced once the device reports the desired state (ack via telemetry)', async () => {
    await report(1, 'normal', null).expect(201);
    await setDesired({ deviceId, desiredMode: 'workout', desiredExercise: 'jumping-jack' }).expect(200);
    realtime.reset();

    await report(2, 'workout', 'jumping-jack').expect(201);
    const res = await request(app).get(`/api/device-status?deviceId=${deviceId}`).expect(200);
    expect(res.body).toMatchObject({
      acknowledgedMode: 'workout',
      acknowledgedExercise: 'jumping-jack',
      commandStatus: 'synced',
      command: null,
    });
    expect(res.body.acknowledgedAt).not.toBeNull();
    expect(realtime.of('deviceStateUpdate')).toHaveLength(1);
  });

  it('a wrong exercise report does not acknowledge the command', async () => {
    await setDesired({ deviceId, desiredMode: 'workout', desiredExercise: 'jumping-jack' }).expect(200);
    await report(1, 'workout', 'squat').expect(201);
    const res = await request(app).get(`/api/device-status?deviceId=${deviceId}`).expect(200);
    expect(res.body.commandStatus).toBe('pending');
  });

  it('an auto-detect workout is acknowledged by any workout-mode report', async () => {
    await setDesired({ deviceId, desiredMode: 'workout', desiredExercise: 'auto' }).expect(200);
    await report(1, 'workout', 'walking').expect(201);
    const res = await request(app).get(`/api/device-status?deviceId=${deviceId}`).expect(200);
    expect(res.body).toMatchObject({ commandStatus: 'synced', acknowledgedExercise: 'walking' });
  });

  it('a workout command without an exercise defaults to auto', async () => {
    const res = await setDesired({ deviceId, desiredMode: 'workout' }).expect(200);
    expect(res.body.desiredExercise).toBe('auto');
  });

  it('times out after 5 seconds without an acknowledgement', async () => {
    await setDesired({ deviceId, desiredMode: 'workout', desiredExercise: 'squat' }).expect(200);
    await DeviceStateModel.updateOne({ deviceId }, { desiredUpdatedAt: new Date(Date.now() - 6000) });
    const res = await request(app).get(`/api/device-status?deviceId=${deviceId}`).expect(200);
    expect(res.body.commandStatus).toBe('timed_out');
    expect(res.body.command).not.toBeNull();
  });

  it('a repeated identical command is a no-op (same revision, no extra broadcast)', async () => {
    const body = { deviceId, desiredMode: 'workout', desiredExercise: 'rest' };
    const first = await setDesired(body).expect(200);
    realtime.reset();
    const second = await setDesired(body).expect(200);
    expect(second.body.command.commandId).toBe(first.body.command.commandId);
    expect(realtime.of('deviceStateUpdate')).toHaveLength(0);
  });

  it('a changed command bumps the revision', async () => {
    await setDesired({ deviceId, desiredMode: 'workout', desiredExercise: 'rest' }).expect(200);
    const res = await setDesired({ deviceId, desiredMode: 'normal' }).expect(200);
    expect(res.body.command.commandId).toBe(`${deviceId}-cmd-2`);
  });

  it('lists all devices when deviceId is omitted', async () => {
    await setDesired({ deviceId, desiredMode: 'normal' }).expect(200);
    await setDesired({ deviceId: 'esp32-dev-002', desiredMode: 'normal' }).expect(200);
    const res = await request(app).get('/api/device-status').expect(200);
    expect(res.body.devices).toHaveLength(2);
  });

  it.each([
    [{ deviceId, desiredMode: 'sprint' }],
    [{ deviceId, desiredMode: 'workout', desiredExercise: 'push-up' }],
    [{ deviceId, desiredMode: 'normal', desiredExercise: 'rest' }],
    [{ desiredMode: 'normal' }],
  ])('400 on invalid payload %j', async (body) => {
    await setDesired(body).expect(400);
  });
});
