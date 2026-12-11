# gerak.In device simulator

Standalone Node script that plays the role of the ESP32 (protocol `v1`) so the backend can be
tested without hardware. It is **not** part of the backend test suite and has **no auth**: it
POSTs directly to the backend. Synthetic events are never a production inference fallback.

## Run

From the repository root (after `npm install`, with the backend running):

```bash
node model-training/device-simulator/index.js \
  --device-id esp32-demo-001 \
  --mode workout \
  --exercise push-up \
  --duration 2 \
  --confidence 75
```

| Option | Meaning | Default |
|---|---|---|
| `--device-id` | simulated device id | `esp32-demo-001` |
| `--mode` | `normal` or `workout` | `normal` |
| `--exercise` | `push-up`, `jumping-jack`, `squat`, `rest` (workout only) | `push-up` in workout mode |
| `--duration` | **minutes**, real time (fractions allowed, e.g. `0.5`) | `1` |
| `--confidence` | base `confidenceScore` 0-100 (+/-5 jitter); ignored in normal mode | `75` |
| `--interval` | ms between telemetry events | `2000` |
| `--reset-db` | delete all documents in the `telemetry` collection first (talks to MongoDB directly) | off |
| `--base-url` | backend URL (or env `BACKEND_URL`) | `http://127.0.0.1:3000` |
| `--mongodb-uri` | only for `--reset-db` (or env `MONGODB_URI`) | `mongodb://localhost:27017/gerak_in` |

## Behaviour

- **Normal mode:** sends telemetry with `exercise: null` and `confidenceScore: null`.
- **Workout mode:** `POST /api/workouts` (start) -> telemetry every `--interval` ms ->
  `POST /api/workouts/:id/stop`, then prints the finalized summary (duration, calories, average confidence).
- `eventId` is `${deviceId}-${counter}`; the counter is seeded from the clock so separate runs never
  collide (a reused `eventId` would be deduplicated by the backend and silently dropped).
- After stopping, it sends one `normal` event (like the device returning to Normal Mode), which acknowledges the stop.
- Ctrl+C stops the loop and still stops the workout cleanly.
- Telemetry doubles as the device's acknowledgement, so `GET /api/device-status?deviceId=...`
  flips from `pending` to `synced` once the first event arrives.
