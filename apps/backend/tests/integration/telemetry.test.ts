import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { TelemetryModel } from '../../src/modules/telemetry/model.js';
import { FakeRealtime, clearDb, startTestDb, stopTestDb, testConfig } from '../helpers.js';
import fixtures from '../fixtures/telemetry.json' with { type: 'json' };

let mongod: MongoMemoryServer;
const realtime = new FakeRealtime();
const app = createApp({ config: testConfig(), realtime });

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

describe('GET /health', () => {
  it('returns status ok', async () => {
    const res = await request(app).get('/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', env: 'test' });
    expect(typeof res.body.timestamp).toBe('string');
  });
});

describe('POST /api/telemetry', () => {
  it('persists a valid workout event (201) and emits workoutUpdate', async () => {
    const res = await request(app).post('/api/telemetry').send(fixtures.workout).expect(201);
    expect(res.body.deduplicated).toBe(false);
    expect(await TelemetryModel.countDocuments()).toBe(1);

    const doc = await TelemetryModel.findOne({ eventId: fixtures.workout.eventId }).lean();
    expect(doc?.timestamp.toISOString()).toBe(fixtures.workout.timestamp); // stored as UTC Date
    expect(doc?.receivedAt).toBeInstanceOf(Date);

    const updates = realtime.of('workoutUpdate');
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ kind: 'telemetry', telemetry: { eventId: fixtures.workout.eventId } });
  });

  it('stores confidenceScore null for normal mode', async () => {
    await request(app).post('/api/telemetry').send(fixtures.normal).expect(201);
    const doc = await TelemetryModel.findOne({ eventId: fixtures.normal.eventId }).lean();
    expect(doc?.confidenceScore).toBeNull();
    expect(doc?.exercise).toBeNull();
  });

  it('duplicate eventId -> 200 { deduplicated: true }, no second row, no second broadcast', async () => {
    await request(app).post('/api/telemetry').send(fixtures.workout).expect(201);
    const res = await request(app).post('/api/telemetry').send(fixtures.workout).expect(200);
    expect(res.body).toMatchObject({ deduplicated: true, eventId: fixtures.workout.eventId });
    expect(await TelemetryModel.countDocuments()).toBe(1);
    expect(realtime.of('workoutUpdate')).toHaveLength(1);
  });

  it('is not rate limited: rapid distinct events are all accepted', async () => {
    for (let i = 1; i <= 5; i++) {
      await request(app)
        .post('/api/telemetry')
        .send({ ...fixtures.workout, eventId: `${fixtures.workout.deviceId}-${100 + i}` })
        .expect(201);
    }
    expect(await TelemetryModel.countDocuments()).toBe(5);
  });

  it('rejects invalid payloads with 400 and details', async () => {
    const res = await request(app)
      .post('/api/telemetry')
      .send({ ...fixtures.workout, confidenceScore: 140, mode: 'sprint' })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.length).toBeGreaterThan(0);
    expect(await TelemetryModel.countDocuments()).toBe(0);
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await request(app)
      .post('/api/telemetry')
      .set('Content-Type', 'application/json')
      .send('{"deviceId":')
      .expect(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('first telemetry creates the device state (acknowledged = reported)', async () => {
    await request(app).post('/api/telemetry').send(fixtures.workout).expect(201);
    const res = await request(app).get('/api/device-status?deviceId=esp32-test-001').expect(200);
    expect(res.body).toMatchObject({ acknowledgedMode: 'workout', commandStatus: 'synced' });
  });
});

describe('GET /api/telemetry', () => {
  beforeEach(async () => {
    const mk = (n: number, over: object) => ({
      ...fixtures.workout,
      eventId: `${fixtures.workout.deviceId}-${n}`,
      timestamp: new Date(Date.UTC(2026, 11, 11, 8, 0, n)).toISOString(),
      ...over,
    });
    for (const body of [
      mk(1, {}),
      mk(2, { exercise: 'squat' }),
      mk(3, { mode: 'normal', exercise: null, confidenceScore: null }),
      mk(4, { deviceId: 'other-device', eventId: 'other-device-4' }),
    ]) {
      await request(app).post('/api/telemetry').send(body).expect(201);
    }
  });

  it('returns newest first', async () => {
    const res = await request(app).get('/api/telemetry').expect(200);
    expect(res.body).toHaveLength(4);
    const times = res.body.map((e: { timestamp: string }) => e.timestamp);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it('filters by deviceId, mode and exercise', async () => {
    const byDevice = await request(app).get('/api/telemetry?deviceId=other-device').expect(200);
    expect(byDevice.body).toHaveLength(1);

    const byMode = await request(app).get('/api/telemetry?mode=normal').expect(200);
    expect(byMode.body).toHaveLength(1);
    expect(byMode.body[0].confidenceScore).toBeNull();

    const byExercise = await request(app).get('/api/telemetry?exercise=squat').expect(200);
    expect(byExercise.body).toHaveLength(1);
  });

  it('honours limit and validates query params', async () => {
    const res = await request(app).get('/api/telemetry?limit=2').expect(200);
    expect(res.body).toHaveLength(2);
    await request(app).get('/api/telemetry?mode=sprint').expect(400);
    await request(app).get('/api/telemetry?limit=0').expect(400);
  });
});

describe('unknown routes', () => {
  it('404 JSON', async () => {
    const res = await request(app).get('/api/nope').expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
