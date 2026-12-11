#!/usr/bin/env node
/**
 * gerak.In device simulator - stands in for the ESP32 (protocol v1).
 * No auth, no cookies, no tokens: it POSTs directly to the backend.
 *
 *   node model-training/device-simulator/index.js \
 *     --device-id esp32-demo-001 --mode workout --exercise push-up \
 *     --duration 2 --confidence 75
 */
import axios from 'axios';
import { parseArgs } from 'node:util';

const EXERCISES = ['push-up', 'jumping-jack', 'squat', 'rest'];
const MODES = ['normal', 'workout'];

const HELP = `Usage: node index.js [options]

  --device-id <id>      simulated device id            (default esp32-demo-001)
  --mode <mode>         normal | workout               (default normal)
  --exercise <name>     push-up | jumping-jack | squat | rest   (workout mode only)
  --duration <minutes>  how long to run, real time     (default 1; fractions allowed)
  --confidence <0-100>  base confidenceScore, workout mode only (default 75)
  --interval <ms>       ms between telemetry events    (default 2000)
  --reset-db            clear the telemetry collection before starting
  --base-url <url>      backend URL                    (default http://127.0.0.1:3000)
  --mongodb-uri <uri>   used by --reset-db only        (default mongodb://localhost:27017/gerak_in)
  -h, --help
`;

let values;
try {
  ({ values } = parseArgs({
    options: {
      'device-id': { type: 'string', default: 'esp32-demo-001' },
      mode: { type: 'string', default: 'normal' },
      exercise: { type: 'string' },
      duration: { type: 'string', default: '1' },
      confidence: { type: 'string', default: '75' },
      interval: { type: 'string', default: '2000' },
      'reset-db': { type: 'boolean', default: false },
      'base-url': { type: 'string', default: process.env.BACKEND_URL ?? 'http://127.0.0.1:3000' },
      'mongodb-uri': {
        type: 'string',
        default: process.env.MONGODB_URI ?? 'mongodb://localhost:27017/gerak_in',
      },
      help: { type: 'boolean', short: 'h', default: false },
    },
  }));
} catch (err) {
  console.error(`${err.message}\n\n${HELP}`);
  process.exit(2);
}

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const deviceId = values['device-id'];
const mode = values.mode;
const exercise = values.exercise ?? (mode === 'workout' ? 'push-up' : null);
const durationMin = Number(values.duration);
const baseConfidence = Number(values.confidence);
const intervalMs = Number(values.interval);
const baseUrl = values['base-url'].replace(/\/$/, '');

const fail = (msg) => {
  console.error(`Error: ${msg}\n\n${HELP}`);
  process.exit(2);
};
if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(deviceId)) fail('--device-id must match [A-Za-z0-9_.:-]{1,64}');
if (!MODES.includes(mode)) fail(`--mode must be one of ${MODES.join(', ')}`);
if (mode === 'workout' && !EXERCISES.includes(exercise)) {
  fail(`--exercise must be one of ${EXERCISES.join(', ')}`);
}
if (!(durationMin > 0)) fail('--duration must be > 0 (minutes)');
if (!(baseConfidence >= 0 && baseConfidence <= 100)) fail('--confidence must be 0-100');
if (!(intervalMs >= 1)) fail('--interval must be >= 1 (ms)');
if (mode === 'normal' && values.exercise) {
  console.warn('[sim] --exercise ignored in normal mode (exercise/confidenceScore are null)');
}

const http = axios.create({ baseURL: baseUrl, timeout: 5000, validateStatus: () => true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

async function resetTelemetry() {
  const { MongoClient } = await import('mongodb'); // loaded only when needed
  const client = new MongoClient(values['mongodb-uri'], { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const { deletedCount } = await client.db().collection('telemetry').deleteMany({});
    console.log(`[sim] --reset-db: removed ${deletedCount} telemetry documents`);
  } finally {
    await client.close();
  }
}

// Monotonic per-device counter. Seeded from the clock so separate runs never reuse an
// eventId (a reused eventId would be silently deduplicated by the backend).
let counter = Date.now();
let stopping = false;
process.on('SIGINT', () => {
  if (stopping) process.exit(130);
  stopping = true;
  console.log('\n[sim] SIGINT - finishing up...');
});

function buildPayload() {
  counter += 1;
  const workout = mode === 'workout';
  return {
    deviceId,
    mode,
    exercise: workout ? exercise : null,
    confidenceScore: workout ? clamp(Math.round(baseConfidence + (Math.random() * 10 - 5)), 0, 100) : null,
    timestamp: new Date().toISOString(),
    eventId: `${deviceId}-${counter}`,
    protocolVersion: 'v1',
  };
}

async function main() {
  if (values['reset-db']) await resetTelemetry();

  const health = await http.get('/health').catch((e) => ({ status: 0, error: e }));
  if (health.status !== 200) {
    console.error(`[sim] backend not reachable at ${baseUrl} (${health.error?.message ?? health.status})`);
    process.exit(1);
  }

  let workoutId = null;
  if (mode === 'workout') {
    const res = await http.post('/api/workouts', { deviceId, exercise });
    if (res.status !== 201) {
      console.error(`[sim] failed to start workout: ${res.status} ${JSON.stringify(res.data)}`);
      process.exit(1);
    }
    workoutId = res.data.id;
    console.log(`[sim] workout started: ${workoutId} (${exercise})`);
  }

  const endAt = Date.now() + durationMin * 60_000;
  let sent = 0;
  let failed = 0;
  while (!stopping && Date.now() < endAt) {
    const payload = buildPayload();
    const res = await http.post('/api/telemetry', payload).catch((e) => ({ status: 0, data: e.message }));
    if (res.status === 201 || res.status === 200) {
      sent += 1;
      console.log(
        `[sim] ${payload.eventId} ${payload.mode}/${payload.exercise ?? '-'} ` +
          `conf=${payload.confidenceScore ?? 'null'} -> ${res.status}`,
      );
    } else {
      failed += 1;
      console.error(`[sim] ${payload.eventId} failed: ${res.status} ${JSON.stringify(res.data)}`);
    }
    await sleep(Math.min(intervalMs, Math.max(0, endAt - Date.now())));
  }

  if (workoutId) {
    const res = await http.post(`/api/workouts/${workoutId}/stop`, {});
    if (res.status === 200) {
      console.log('[sim] workout stopped:', JSON.stringify(res.data));
      // Like the real device: apply the "back to normal" command and report it,
      // which acknowledges the stop (device-status flips back to "synced").
      const normal = { ...buildPayload(), mode: 'normal', exercise: null, confidenceScore: null };
      const ack = await http.post('/api/telemetry', normal).catch((e) => ({ status: 0, data: e.message }));
      console.log(`[sim] reported normal mode -> ${ack.status}`);
    } else {
      console.error(`[sim] failed to stop workout: ${res.status} ${JSON.stringify(res.data)}`);
      process.exitCode = 1;
    }
  }
  console.log(`[sim] done. sent=${sent} failed=${failed}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[sim] fatal:', err.message);
  process.exit(1);
});
