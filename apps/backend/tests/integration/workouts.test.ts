import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { TelemetryModel } from '../../src/modules/telemetry/model.js';
import { WorkoutSessionModel } from '../../src/modules/workouts/model.js';
import { FakeRealtime, clearDb, startTestDb, stopTestDb, testConfig } from '../helpers.js';
import fixtures from '../fixtures/workouts.json' with { type: 'json' };

let mongod: MongoMemoryServer;
const realtime = new FakeRealtime();
const app = createApp({ config: testConfig({ DEMO_WEIGHT_KG: '70' }), realtime });
const deviceId = fixtures.start.deviceId;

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

const startWorkout = () => request(app).post('/api/workouts').send(fixtures.start);

describe('POST /api/workouts (start)', () => {
  it('creates an active session and returns its id', async () => {
    const res = await startWorkout().expect(201);
    expect(res.body).toMatchObject({
      deviceId,
      exercise: 'auto',
      status: 'active',
      calories: null,
      endTime: null,
      repetitions: 0,
      squatReps: 0,
      jumpingJackReps: 0,
    });
    expect(res.body.id).toMatch(/^[a-f\d]{24}$/i);
  });

  it('sets the device desired state to workout (pending until the device reports)', async () => {
    await startWorkout().expect(201);
    const res = await request(app).get(`/api/device-status?deviceId=${deviceId}`).expect(200);
    expect(res.body).toMatchObject({
      desiredMode: 'workout',
      desiredExercise: 'auto',
      commandStatus: 'pending',
      command: { targetMode: 'workout', targetExercise: 'auto' },
    });
  });

  it('emits workoutUpdate(workout_started) and deviceStateUpdate', async () => {
    await startWorkout().expect(201);
    expect(realtime.of('workoutUpdate')[0]).toMatchObject({ kind: 'workout_started' });
    expect(realtime.of('deviceStateUpdate')).toHaveLength(1);
  });

  it('409 if the device already has an active workout', async () => {
    await startWorkout().expect(201);
    const res = await startWorkout().expect(409);
    expect(res.body.error.code).toBe('WORKOUT_ALREADY_ACTIVE');
  });

  it('400 on invalid payload', async () => {
    await request(app).post('/api/workouts').send({ deviceId, exercise: 'burpee' }).expect(400);
    await request(app).post('/api/workouts').send({}).expect(400);
  });
});

describe('POST /api/workouts/:id/stop', () => {
  async function startTenMinutesAgo() {
    const { body } = await startWorkout().expect(201);
    await WorkoutSessionModel.updateOne(
      { _id: body.id },
      { startTime: new Date(Date.now() - 10 * 60_000) },
    );
    return body.id as string;
  }

  it('without device telemetry, falls back to rest MET (70 kg x 10 min = 3.5)', async () => {
    const id = await startTenMinutesAgo();
    const res = await request(app).post(`/api/workouts/${id}/stop`).send({}).expect(200);
    expect(res.body).toMatchObject({
      id,
      status: 'completed',
      duration: '10:00',
      calories: '3.5',
    });
    expect(res.body.endTime).not.toBeNull();

    const doc = await WorkoutSessionModel.findById(id).lean();
    expect(doc?.calories).toBe('3.5'); // stored as a string
    expect(doc?.weightKg).toBe(70); // profile assumption persisted with the session
  });

  it('averages workout-mode confidence from telemetry in the session window', async () => {
    const id = await startTenMinutesAgo();
    const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
    const rows = [
      { n: 1, conf: 60, ts: at(5) },
      { n: 2, conf: 80, ts: at(4) },
      { n: 3, conf: 90, ts: at(20) }, // before the session: excluded
    ];
    for (const r of rows) {
      await request(app)
        .post('/api/telemetry')
        .send({
          deviceId,
          mode: 'workout',
          exercise: 'squat',
          confidenceScore: r.conf,
          timestamp: r.ts,
          eventId: `${deviceId}-${r.n}`,
          protocolVersion: 'v1',
        })
        .expect(201);
    }
    const res = await request(app).post(`/api/workouts/${id}/stop`).send({}).expect(200);
    expect(res.body.confidenceScore).toBe(70);
  });

  it('confidenceScore stays null when there is no workout telemetry', async () => {
    const id = await startTenMinutesAgo();
    const res = await request(app).post(`/api/workouts/${id}/stop`).send({}).expect(200);
    expect(res.body.confidenceScore).toBeNull();
  });

  it('accumulates live reps and per-activity MET calories from telemetry, then finalizes them on stop', async () => {
    const id = await startTenMinutesAgo();
    const base = Date.now() - 20_000;
    const rows = [
      { n: 1, exercise: 'walking', sq: 0, jj: 0 },
      { n: 2, exercise: 'squat', sq: 1, jj: 0 },
      { n: 3, exercise: 'squat', sq: 2, jj: 0 },
    ];
    for (const r of rows) {
      const res = await request(app)
        .post('/api/telemetry')
        .send({
          deviceId,
          mode: 'workout',
          exercise: r.exercise,
          confidenceScore: 88,
          steps: 10 + r.n,
          squatReps: r.sq,
          jumpingJackReps: r.jj,
          timestamp: new Date(base + r.n * 2000).toISOString(),
          eventId: `${deviceId}-${r.n}`,
          protocolVersion: 'v1',
        })
        .expect(201);
      if (r.n === 3) {
        expect(res.body.telemetry.repetitions).toBe(2);
      }
    }
    const telemetryEvents = realtime.of('workoutUpdate').filter((e) => e.kind === 'telemetry');
    const last = telemetryEvents[telemetryEvents.length - 1];
    expect(last.activeWorkout).toMatchObject({ id, squatReps: 2, repetitions: 2 });
    expect(last.deviceState).toMatchObject({ dailySteps: 13, squatReps: 2 });

    const res = await request(app).post(`/api/workouts/${id}/stop`).send({}).expect(200);
    // walking 2 s (nominal) + squat 2 s + squat 2 s at 70 kg
    const expected = (3.5 + 5 + 5) * 70 * (2 / 60) / 200;
    expect(res.body).toMatchObject({ squatReps: 2, jumpingJackReps: 0, repetitions: 2 });
    expect(res.body.calories).toBe(expected.toFixed(1));
  });

  it('accepts an optional repetitions count', async () => {
    const id = await startTenMinutesAgo();
    const res = await request(app).post(`/api/workouts/${id}/stop`).send({ repetitions: 25 }).expect(200);
    expect(res.body.repetitions).toBe(25);
  });

  it('is idempotent: a second stop returns the same finalized summary', async () => {
    const id = await startTenMinutesAgo();
    const first = await request(app).post(`/api/workouts/${id}/stop`).send({}).expect(200);
    const second = await request(app).post(`/api/workouts/${id}/stop`).send({}).expect(200);
    expect(second.body).toEqual(first.body);
  });

  it('returns the device to normal mode and emits workout_stopped', async () => {
    const id = await startTenMinutesAgo();
    realtime.reset();
    await request(app).post(`/api/workouts/${id}/stop`).send({}).expect(200);
    const device = await request(app).get(`/api/device-status?deviceId=${deviceId}`).expect(200);
    expect(device.body).toMatchObject({ desiredMode: 'normal', desiredExercise: null });
    expect(realtime.of('workoutUpdate')[0]).toMatchObject({ kind: 'workout_stopped' });
  });

  it('allows a new workout after the previous one is stopped', async () => {
    const id = await startTenMinutesAgo();
    await request(app).post(`/api/workouts/${id}/stop`).send({}).expect(200);
    await startWorkout().expect(201);
  });

  it('404 for an unknown id, 400 for a malformed id', async () => {
    await request(app).post('/api/workouts/65a1b2c3d4e5f60718293a4b/stop').send({}).expect(404);
    await request(app).post('/api/workouts/not-an-id/stop').send({}).expect(400);
  });
});

describe('GET /api/workouts', () => {
  it('lists summaries newest first and filters by deviceId / status', async () => {
    const a = (await startWorkout().expect(201)).body.id as string;
    await request(app).post(`/api/workouts/${a}/stop`).send({}).expect(200);
    await request(app)
      .post('/api/workouts')
      .send({ deviceId: 'other-device', exercise: 'squat' })
      .expect(201);

    const all = await request(app).get('/api/workouts').expect(200);
    expect(all.body).toHaveLength(2);

    const mine = await request(app).get(`/api/workouts?deviceId=${deviceId}`).expect(200);
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0].deviceId).toBe(deviceId);

    const active = await request(app).get('/api/workouts?status=active').expect(200);
    expect(active.body).toHaveLength(1);
    expect(active.body[0].deviceId).toBe('other-device');

    await request(app).get('/api/workouts?status=weird').expect(400);
  });

  it('keeps telemetry untouched by workout lifecycle', async () => {
    const id = (await startWorkout().expect(201)).body.id as string;
    await request(app).post(`/api/workouts/${id}/stop`).send({}).expect(200);
    expect(await TelemetryModel.countDocuments()).toBe(0);
  });
});
