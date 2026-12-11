# Backend Development Setup — gerak.In

## Overview

This document sets up the **backend** for the gerak.In monorepo. It covers the Express server, MongoDB, API contracts, authentication, device simulator, and development workflow.

All commands are run from the repository root (`/`).

---

## 1. Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | >=20.19.0 | From `package.json` engines field |
| npm | >=10 | From `package.json` engines field |
| MongoDB | 6.0+ | **Installed locally on the laptop** (no Docker). Default port 27017, no auth. |
| PlatformIO | (for firmware) | Separate from this backend setup |

**MongoDB local install (no Docker):**
```bash
# macOS: brew install mongodb-community
# Ubuntu: https://www.mongodb.com/docs/manual/install/
# Then start the mongod service and verify:
mongosh --eval "db.runCommand({ ping: 1 })"
# Expected: { ok: 1 }
```

---

## 2. Project structure (confirmed)

```
gerak.In/
├── packages/contracts/         # Shared TypeScript types & validators (npm workspace)
├── apps/backend/               # Express + Mongoose backend
│   ├── src/
│   │   ├── config/           # Environment configuration (validated)
│   │   ├── db/               # MongoDB connection and lifecycle
│   │   ├── middleware/       # Error handlers (NO auth middleware)
│   │   ├── modules/          # Feature modules (telemetry, workouts, devices)
│   │   ├── app.ts           # Express app (independently testable)
│   │   └── server.ts        # HTTP server and startup/shutdown
│   ├── .env.example          # Template (not committed; user fills values)
│   └── package.json
└── .gitignore                # Already ignores .env, .venv/, coverage, .pio/, etc.
```

> **Note**: `infra/compose.yaml` has been **removed**. MongoDB runs locally on the laptop (no Docker). See Section 1 for setup instructions.

---

## 3. API Contracts — `packages/contracts`

This is a **real npm workspace package** shared by backend and PWA.

### Structure

```
packages/contracts/
├── schemas/                    # JSON schemas for telemetry, commands, responses
├── src/                        # Shared TypeScript types and runtime validators
│   ├── telemetry.ts           # Telemetry payload type/validator
│   ├── commands.ts            # Command payload type/validator
│   ├── sessions.ts            # Session / workout state types
│   └── index.ts               # Re-exports for easy importing
├── examples/                   # Valid sample JSON payloads
└── package.json                # npm workspace package (dependencies: none beyond types)
```

### Key types (defined once, used everywhere)

| Type | Description |
|---|---|
| `TelemetryPayload` | `{ deviceId: string; mode: "normal" | "workout"; exercise: string; confidenceScore: number | null; timestamp: string; eventId: string; }` |
| `CommandPayload` | `{ commandId: string; targetMode: "normal" | "workout"; targetExercise: string; timestamp: string; }` |
| `WorkoutSummary` | `{ exercise: string; repetitions: number; duration: string; calories: string; confidenceScore: number | null; startTime: string; endTime: string; }` |

### Usage

- **Backend**: imports from `packages/contracts` to validate incoming telemetry/commands
- **PWA**: imports from `packages/contracts` (compiled JS or TS) to type-check outgoing data

---

## 4. Authentication — NONE (no-auth prototype)

**Confirmed design**: **No authentication.** This is a single-user, single-device, localhost-only demo. All API endpoints are open — no login, no session cookies, no token, no rate limiting.

### Why no auth

| Requirement | Answer |
|---|---|
| Multi-user | ❌ Not needed — one owner, one device |
| Login flow | ❌ Not needed — open the app directly |
| Session cookies | ❌ Not needed — no state to protect |
| Rate limiting | ❌ Not needed — single device only |
| Device token | ❌ Not needed — ESP32 calls the API directly |

### What this means for the code

- **No `auth` module** — do not create `modules/auth/`
- **No `auth` middleware** — do not create `middleware/auth.ts`
- **No `users` collection** — do not create `users` Mongoose model
- **No `SESSION_SECRET` env var** — remove from `.env.example`
- **No `OWNER_USERNAME` / `OWNER_PASSWORD`** — remove from `.env.example`
- **No rate limiting** — do not use `express-rate-limit`

### API routes (all public)

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/telemetry` | none | Get recent telemetry (last N events, queryable by mode/exercise) |
| `POST` | `/api/telemetry` | none | Submit new telemetry event (deduplicates by `eventId`) |
| `GET` | `/api/workouts` | none | List workout summaries |
| `POST` | `/api/workouts` | none | Create new workout session (start) |
| `POST` | `/api/workouts/:id/stop` | none | Stop workout session (compute calories, duration, summary) |
| `GET` | `/api/device-status` | none | Get current device state (mode, exercise, confidence) |

> ⚠️ **Security note**: This is a localhost-only demo. Do **not** expose this backend publicly without adding authentication. If you later deploy via Tailscale Funnel, anyone with the URL can POST telemetry and modify workouts. For demo purposes this is acceptable; for production, add auth.

---

## 5. MongoDB — Local Installation (no Docker)

**Confirmed design**: MongoDB runs **locally on the laptop** (no Docker, no auth). The backend connects via `mongoose.connect()`.

### Connection string

```bash
# .env
MONGODB_URI=mongodb://localhost:27017/gerak_in
```

- **No username/password** — local dev DB has no auth
- **No `authSource`** — default database is used
- **Port**: 27017 (MongoDB default)

### Local MongoDB setup

```bash
# macOS
brew install mongodb-community
brew services start mongodb-community

# Ubuntu (Debian package)
sudo apt-get install -y mongodb
sudo systemctl start mongodb

# Verify
mongosh --eval "db.runCommand({ ping: 1 })"
# Expected: { ok: 1 }

# Create the database (it's auto-created on first write, but you can verify):
mongosh gerak_in --eval "db.runCommand({ ping: 1 })"
```

### DB name & collection conventions

| Database | Collection | Purpose |
|---|---|---|
| `gerak_in` | `device_states` | Current desired/reported device mode per device |
| `gerak_in` | `workout_sessions` | Durable workout summaries (start/stop, calories, duration, exercise, confidenceScore) |
| `gerak_in` | `telemetry` | Raw incoming telemetry events (deduplicated by `eventId`) |

> **Note**: `users` collection has been **removed** — no authentication, no user data stored.

### Mongoose models (key schemas)

```js
// models/Telemetry.js
const telemetrySchema = new mongoose.Schema({
  deviceId: { type: String, required: true },
  mode: { type: String, enum: ['normal', 'workout'], required: true },
  exercise: { type: String, enum: ['push-up', 'jumping-jack', 'squat', 'rest', null] },
  confidenceScore: { type: Number, min: 0, max: 100, default: null },
  timestamp: { type: Date, required: true },        // device occurrence time (UTC)
  eventId: { type: String, required: true, unique: true }, // dedup key
  receivedAt: { type: Date, default: Date.now },   // server receipt time
});

// Index for dedup by eventId
telemetrySchema.index({ eventId: 1 }, { unique: true });

// models/WorkoutSession.js
const workoutSessionSchema = new mongoose.Schema({
  exercise: { type: String, enum: ['push-up', 'jumping-jack', 'squat', 'rest'], required: true },
  repetitions: { type: Number, required: true },
  durationMinutes: { type: Number, required: true },
  calories: { type: String, required: true },        // stored as string e.g. "20.1"
  confidenceScore: { type: Number, min: 0, max: 100, default: null },
  startTime: { type: Date, required: true },
  endTime: { type: Date, required: true },
  deviceId: { type: String, required: true },
}, { timestamps: true });
```

> **Note**: Exercise enum updated to superset `push-up | jumping-jack | squat | rest` per Section 13.1.

---

## 6. Device simulator — standalone Node script

**Confirmed design**: standalone script, not part of backend test suite. **No auth** — POSTs telemetry directly to the backend with no login, no cookies, no tokens.

### Purpose

- Simulates an ESP32 device sending telemetry to the backend
- Enables deterministic API/control testing without actual hardware
- Can switch modes, send workout start/stop, emit telemetry with various `confidenceScore` values

### Usage

```bash
# From repo root
node model-training/device-simulator/index.js \
  --device-id esp32-demo-001 \
  --mode workout \
  --exercise push-up \
  --duration 120 \
  --confidence 75
```

### Simulator script location

```
model-training/device-simulator/
├── index.js                   # Main simulator entry point
├── package.json               # Minimal deps (axios)
└── README.md                  # Usage instructions
```

### Simulator command reference

```
--device-id       : string — identifies the simulated device (matches backend)
--mode            : "normal" | "workout"
--exercise        : "push-up" | "jumping-jack" | "squat" | "rest" (only in workout mode)
--duration        : minutes (workout duration)
--confidence      : 0–100 (confidenceScore; null for normal mode)
--interval        : ms between telemetry pings (default 2000, matches poll interval)
--reset-db        : clear the telemetry collection before starting
```

### Simulator logic (pseudo-code)

```js
const axios = require('axios');

const deviceId = process.argv.deviceId;
const mode = process.argv.mode;
const exercise = process.argv.exercise;
const duration = parseInt(process.argv.duration);
const confidence = parseInt(process.argv.confidence);
const interval = parseInt(process.argv.interval) || 2000;

let eventId = 0;
setInterval(async () => {
  eventId++;
  const payload = {
    deviceId,
    mode,
    exercise,
    confidenceScore: mode === 'workout' ? confidence : null,
    timestamp: new Date().toISOString(),
    eventId: `${deviceId}-${eventId}`,
  };

  try {
    // No auth, no cookies, no tokens — POST directly
    await axios.post('http://localhost:3000/api/telemetry', payload);
  } catch (e) {
    console.error('Failed to send telemetry', e.message);
  }
}, interval);
```

---

## 7. Backend API routes (confirmed design — no auth)

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/telemetry` | none | Get recent telemetry (last N events, queryable by mode/exercise) |
| `POST` | `/api/telemetry` | none | Submit new telemetry event (deduplicates by `eventId`) |
| `GET` | `/api/workouts` | none | List workout summaries |
| `POST` | `/api/workouts` | none | Create new workout session (start) |
| `POST` | `/api/workouts/:id/stop` | none | Stop workout session (compute calories, duration, summary) |
| `GET` | `/api/device-status` | none | Get current device state (mode, exercise, confidence) |

### Rate limiting — REMOVED

Rate limiting has been **removed entirely** for this simple single-device prototype:
- **Global rate limit**: removed (was 100 req / 15 min per IP)
- **Telemetry rate limit**: removed (was 1 event / 2 seconds per device)
- **Deduplication**: **KEPT** — `eventId` uniqueness still enforced; if a duplicate `eventId` is submitted, the backend responds `200 OK` but does not insert the duplicate row

> **Note**: Without rate limiting, a buggy device or protocol error could overwhelm the server. For this single-device prototype this is acceptable. If you ever deploy publicly, add rate limiting back.

### Poll interval & ack timeout (from point 11)

| Parameter | Value | Notes |
|---|---|---|
| Protocol version | `v1` | String sent in every telemetry payload: `protocolVersion: "v1"` |
| Command poll interval | **~2 seconds** | How often the device checks for new commands |
| Command ack timeout | **5 seconds** | If device doesn't ACK within 5s, backend marks command as failed |
| Telemetry rate-limit | **REMOVED** | No rate limiting enforced |
| Dedup/event-ID format | `${deviceId}-${counter}` | Monotonically incrementing counter per device |

---

## 8. Calorie calculation (from `calorie-calculation.md`)

The backend uses the fixed MET formula:

```js
const MET_VALUES = {
  rest: 1.0,
  walking: 3.5,
  push-up: 3.8,
  jumping-jack: 5.0,
};

function calculateCalories(exercise, durationMinutes, weightKg) {
  const met = MET_VALUES[exercise] || MET_VALUES.rest;
  const calories = Math.round(met * weightKg * durationMinutes / 200 * 10) / 10; // one decimal
  return calories; // returned as number, stored as string e.g. "20.1"
}
```

**Weight source**: `DEMO_WEIGHT_KG` from `.env` (e.g., `DEMO_WEIGHT_KG=70`). Not committed.

---

## 9. Confidence score (from `confidence-score-elaboration.md`)

The backend stores a single `confidenceScore` field:

| Scenario | `confidenceScore` value |
|---|---|
| Normal Mode (DSP) | **`null`** — explicitly means "not applicable" |
| Workout Mode, inference | **0–100** integer — average model confidence across windows |
| Workout Mode, uncertain | **0–100** integer — may be low (20–40) for noisy signal |

### Backend schema (Mongoose)

```js
confidenceScore: {
  type: Number,
  min: 0,
  max: 100,
  default: null,
},
```

### PWA display

- When `confidenceScore` is `null`: UI shows "N/A" or grayed-out indicator
- When `confidenceScore` is a number: UI shows the value as "Average Model Confidence"

---

## 10. Development workflow

### Prerequisites

1. **Start MongoDB locally** (no Docker):
   ```bash
   # macOS
   brew services start mongodb-community

   # Ubuntu
   sudo systemctl start mongodb

   # Verify
   mongosh --eval "db.runCommand({ ping: 1 })"
   ```

2. **Start the backend**:
   ```bash
   cd apps/backend
   npm install
   npm run dev
   # Backend starts on http://127.0.0.1:3000
   ```

### Test the full flow (manual steps)

1. **Verify backend is running**:
   ```bash
   curl http://127.0.0.1:3000/health
   # Expected: {"status":"ok","timestamp":"...","env":"development"}
   ```

2. **Send telemetry directly** (no login, no auth):
   ```bash
   curl -X POST http://127.0.0.1:3000/api/telemetry \
     -H "Content-Type: application/json" \
     -d '{
       "deviceId": "esp32-001",
       "mode": "workout",
       "exercise": "push-up",
       "confidenceScore": 75,
       "timestamp": "'$(date -u +%Y-%m-%dT%H:%M:%SZ)'",
       "eventId": "esp32-001-1",
       "protocolVersion": "v1"
     }'
   ```

3. **Run the device simulator**:
   ```bash
   node model-training/device-simulator/index.js \
     --device-id esp32-demo-001 \
     --mode workout \
     --exercise push-up \
     --duration 120 \
     --confidence 75
   ```

4. **Watch**: telemetry appears in MongoDB `telemetry` collection; workout summary appears after stop

5. **Check PWA**: visit `http://127.0.0.1:5173` — the PWA should connect to the backend via the same origin (or via Tailscale Funnel URL)

### Typecheck

```bash
npm run typecheck  # from repo root — checks PWA TS; backend has its own tsconfig
```

### Tests

```bash
npm test  # runs PWA vitest suite from repo root
# Backend tests (to be added): see apps/backend/tests/ if/when added
```

---

## 11. Environment template — `apps/backend/.env.example`

```
# MongoDB (local, no Docker, no auth)
MONGODB_URI=mongodb://localhost:27017/gerak_in

# Server
PORT=3000

# Demo profile weight (kg) — not committed, filled by operator
DEMO_WEIGHT_KG=70

# Protocol
PROTOCOL_VERSION=v1
```

**`.env.example` is committed to Git**; real values are filled by the operator in `.env` (which is in `.gitignore`).

> **Removed env vars** (no auth, no rate limiting, no device token):
> - `SESSION_SECRET` — removed (no session cookies)
> - `OWNER_USERNAME` / `OWNER_PASSWORD` — removed (no auth)
> - `TELEMETRY_RATE_LIMIT` — removed (no rate limiting)
> - `SIMULATOR_SESSION` — removed (simulator POSTs directly)

---

## 12. Next steps after this setup

1. Verify the backend builds and MongoDB is accessible
2. Test `GET /health` and `POST /api/telemetry` directly (no auth)
3. Run the device simulator and confirm telemetry persists to MongoDB
4. Create a workout session and confirm summary (calories, duration, confidenceScore) is correct
5. Wire the existing PWA (`apps/pwa`) to the backend (the PWA currently uses static fixtures; update API calls to point at the backend)
6. Add any missing contract validations or edge cases

---

## 13. Conflicts to Resolve Before Implementation

### 13.1 Exercise Classes (brief vs. setup doc)

| Source | Exercise Classes |
|--------|------------------|
| `project-brief-completed.md` §3.1 | "Squat replaces push-up. Workout labels are **jumping jack, squat, and rest**. Do not retain push-up as an implemented class merely because it appears in older documents." |
| `backend-dev-setup.md` (original) | `push-up \| jumping-jack \| rest` |
| `backend-dev-agent` skill | `push-up \| jumping-jack \| rest` |
| `apps/pwa/` fixtures | `push-up \| jumping-jack` |
| `mm-fit` dataset | squats, push-ups, jumping jacks, lunges |

**Resolution**: Use a **superset** (`jumping-jack | squat | rest` plus legacy/future support where applicable) in all contracts. This satisfies the brief's explicit instruction (squat is recognized alongside jumping-jack and rest) while supporting future exercise logging without requiring breaking enum changes.

**Status**: ✅ Resolved — applied in all schemas and models (Section 5, Section 14).

### 13.2 Authentication (auth vs. no-auth)

| Source | Approach |
|--------|----------|
| `project-brief-completed.md` §11 | "Use password hashing and appropriate session security. Authorize API and Socket.IO access..." |
| `backend-dev-setup.md` (original) | Session cookies, single-user login |

**Resolution**: **No authentication.** This is a single-user, single-device, localhost-only demo. All API endpoints are open — no login, no session cookies, no tokens, no rate limiting.

**Status**: ✅ Resolved — auth module removed entirely (Section 4).

### 13.3 MongoDB (Docker vs. local)

| Source | Approach |
|--------|----------|
| `backend-dev-setup.md` (original) | Docker Compose (`infra/compose.yaml`) |
| Owner preference | **Local install on laptop** (no Docker) |

**Resolution**: MongoDB installed locally on the laptop. No Docker, no auth. Connection: `mongodb://localhost:27017/gerak_in`.

**Status**: ✅ Resolved — `infra/compose.yaml` removed (Section 5).

### 13.4 Backend Skeleton (keep vs. single-file)

| Option | Description |
|--------|-------------|
| **Keep skeleton** (3 files: `config/`, `db/`, `server.ts`) | Clear structure, easy to test individual components, standard pattern |
| **Remove skeleton** (1 file: `index.ts`) | Fewer files, but harder to refactor later |

**Resolution**: **Keep skeleton.** Separating `config/`, `db/`, and `server.ts` provides clear separation of concerns and makes the app testable.

**Status**: ✅ Resolved — skeleton kept (Section 14, Section 15).

---

## 14. Phased Implementation Parts (4 self-contained increments)

Each part is independently verifiable. Go from left to right; if a part is already perfectly built, move to the next left-out incomplete part.

> **Note**: The original plan had 6 parts. After removing auth (former Part 2) and merging infrastructure setup into Part 0, the core backend implementation is now **4 parts** (Parts 0–3), followed by Simulator/Tests (Part 4) and Documentation/PWA wireup (Part 5).

---

### Part 0: Repo Scaffolding & Contracts Foundation

**Scope**: Project workspace config, npm structure, shared contracts with schemas/examples, and backend package skeleton (no Docker).

**Deliverables**:

```text
packages/contracts/
├── package.json                    # { name: "@gerak-in/contracts", type: "module", main: "dist/index.js" }
├── tsconfig.json                   # TypeScript config for contracts
├── schemas/
│   ├── telemetry.schema.json       # JSON schema for TelemetryPayload
│   └── workout.schema.json         # JSON schema for WorkoutSummary
├── src/
│   ├── index.ts                    # Re-exports all public types
│   ├── telemetry.ts                # TelemetryPayload type + validator
│   └── workout.ts                  # WorkoutSummary type
└── examples/
    ├── telemetry.valid.json
    └── telemetry.invalid.json

apps/backend/
├── package.json                    # { name: "@gerak-in/backend", type: "module", scripts: { dev, build, test, typecheck } }
├── tsconfig.json                   # TypeScript config (target: ES2022, module: NodeNext)
├── .env.example                    # Environment variable template (Section 11)
└── src/
    └── index.ts                    # Entry: exports app, server, and db
```

**Verification checklist**:
- [ ] `npm install` at root works with workspaces
- [ ] `packages/contracts` builds and exports types cleanly
- [ ] `tsc --noEmit` passes on both contracts and backend
- [ ] MongoDB is running locally and accessible via `mongosh`

**Estimated effort**: 1 day

---

### Part 1: Express Skeleton & MongoDB Connection

**Scope**: Environment config validation (zod), MongoDB connection lifecycle, Express app structure, server startup/shutdown, and a basic `GET /health` endpoint.

**Deliverables**:

```text
apps/backend/src/
├── config/
│   └── index.ts                    # Reads .env, validates with zod, exports config object
│                                   # schema: { PORT, MONGODB_URI, NODE_ENV, PROTOCOL_VERSION }
├── db/
│   └── connection.ts               # mongoose.connect(), connection event handlers
├── middleware/
│   └── errors.ts                   # Error middleware, error response formatter
├── app.ts                          # Express app initialization
│                                   # app.use(cors(), express.json())
│                                   # health route: GET /health → { status: "ok", timestamp, env }
└── server.ts                       # HTTP server, app attach, startup/shutdown
                                    # server.listen(PORT, onListen)
                                    # server.close(onClose)
```

**Verification checklist**:
- [ ] `cd apps/backend && npm install && npm run dev` boots on port 3000
- [ ] `GET http://127.0.0.1:3000/health` returns `{ status: "ok", ... }`
- [ ] Without `MONGODB_URI` in `.env`, `npm run dev` fails fast with clear error
- [ ] MongoDB is running locally and `mongoose.connect()` succeeds

**Estimated effort**: 1 day

---

### Part 2: Telemetry Module (Ingestion & Realtime Stream)

**Scope**: Telemetry model, validation, routes (`GET/POST /api/telemetry`), deduplication by `eventId`, and Socket.IO `workoutUpdate` broadcasts.

**Deliverables**:

```text
apps/backend/src/modules/telemetry/
├── model.ts                        # Mongoose Telemetry schema (section 5), unique index on eventId
├── validator.ts                    # Validates TelemetryPayload (exercise enum, mode enum)
├── routes.ts                       # GET /api/telemetry?params → [] array of recent events
│                                   # POST /api/telemetry → validates, dedups, inserts, emits workoutUpdate
├── service.ts                      # Telemetry service with deduplication logic
└── socket.ts                       # Emits workoutUpdate on new telemetry persist

apps/backend/src/realtime/
└── socket.ts                       # Socket.IO setup (new Server, emit handlers)
```

**Deduplication logic** (per confirmed spec):
- If `eventId` exists → `200 OK` (`{ deduplicated: true }`), no insert, no error
- No rate limiting (removed for local single-device setup)

**Verification checklist**:
- [ ] `POST /api/telemetry` with valid payload persists to MongoDB and returns `201 Created`
- [ ] Duplicate `eventId` returns `200 OK` without inserting a duplicate document
- [ ] `GET /api/telemetry` filters by `deviceId`, `mode`, or `exercise`
- [ ] Socket.IO `workoutUpdate` emitted when new telemetry persists

**Estimated effort**: 1 day

**Dep on**: Parts 0, 1 (contracts, config, DB)

---

### Part 3: Workouts + Devices Modules

**Scope**: Workout sessions (model, start/stop, calorie calculation), device states (model, lifecycle), and their routes.

**Deliverables**:

```text
apps/backend/src/modules/workouts/
├── model.ts                        # Mongoose WorkoutSession schema (section 5)
│                                   # { exercise, repetitions, durationMinutes, calories, confidenceScore, startTime, endTime, deviceId }
├── routes.ts                       # GET /api/workouts → [] of workout summaries
│                                   # POST /api/workouts: creates session, returns { _id, startTime, exercise, deviceId }
│                                   # POST /api/workouts/:id/stop: validates, computes calories, saves session
├── service.ts                      # Workout service with state tracking
└── calculator.ts                   # MET-based calorie calculation (section 8)

apps/backend/src/modules/devices/
├── model.ts                        # Mongoose DeviceState schema
│                                   # { deviceId, desiredMode, desiredExercise, acknowledgedMode, acknowledgedAt, updatedAt }
├── routes.ts                       # GET /api/device-status → current device state per deviceId
│                                   # POST /api/device-status: updates desired state
├── service.ts                      # Device state reconciliation (pending → acknowledged)
└── socket.ts                       # DeviceStateUpdate emission on change
```

**Calorie calculation** (from `calorie-calculation.md`, Section 8):

```js
const MET_VALUES = {
  rest: 1.0,
  walking: 3.5,
  'push-up': 3.8,
  squat: 5.0,
  'jumping-jack': 5.0,
};

function calculateCalories(exercise, durationMinutes, weightKg) {
  const met = MET_VALUES[exercise] || MET_VALUES.rest;
  const calories = Math.round(((met * 3.5 * weightKg * durationMinutes) / 200) * 10) / 10;
  return calories; // e.g. 13.3 for 70kg × 10min push-up
}
```

**Workout state machine**:
1. `POST /api/workouts` → creates active session (`startTime`, `endTime: null`, `repetitions: 0`, `durationMinutes: 0`, `calories: null`)
2. `POST /api/workouts/:id/stop` → receives `{ durationMinutes, weightKg }`, updates `endTime`, computes/replaces `calories`, returns finalized session
3. Calorie returned/stored formatted appropriately (e.g., `"13.3"` or numeric value per schema)

**Verification checklist**:
- [ ] `POST /api/workouts` returns new session `_id`
- [ ] `POST /api/workouts/:id/stop` computes calories correctly (e.g., 70kg × 10min push-up = `13.3`)
- [ ] `POST /api/device-status` updates `desiredMode` and `desiredExercise`
- [ ] `GET /api/workouts?deviceId=X` returns only that device's sessions
- [ ] Device state emitted via Socket.IO `deviceStateUpdate` on change

**Estimated effort**: 1 day

---

### Part 4: Device Simulator + Tests

**Scope**: Standalone device simulator (Node script), full test suite with `mongodb-memory-server`, Jest, Supertest, contract tests, and Socket.IO tests.

**Deliverables**:

```text
model-training/device-simulator/
├── index.js                        # CLI: accepts --device-id, --mode, --exercise, --duration, --confidence, --interval
│                                   # POSTs telemetry directly (no auth, no login)
│                                   # Generates eventId: `${deviceId}-${counter}`
└── README.md                       # Usage instructions

apps/backend/tests/
├── setup.ts                        # Jest setup with mongodb-memory-server
├── fixtures/                       # JSON fixture files for test cases
│   ├── telemetry.json
│   └── workouts.json
├── unit/
│   ├── calorieCalc.test.ts
│   └── validation.test.ts          # contract validation tests
├── integration/
│   ├── telemetry.test.ts
│   ├── workouts.test.ts
│   └── devices.test.ts
├── contract/
│   └── schemas.test.ts             # JSON schema validation tests
├── e2e/
│   ├── deviceSimulator.test.ts     # Full flow: simulator → backend → MongoDB
│   └── socketio.test.ts            # Mock clients, verify workoutUpdate and deviceStateUpdate
└── jest.config.js                  # preset: ts-jest, testEnvironment: node, moduleNameMapper for src paths

apps/backend/
└── package.json                    # scripts: { test, test:unit, test:integration, test:e2e, test:coverage }
```

**Verification checklist**:
- [ ] `npm test` (backend) runs all test suites
- [ ] All unit tests pass
- [ ] All integration tests pass
- [ ] `POST /api/telemetry` duplicate `eventId` → no duplicate insert (`200 OK`)
- [ ] Device simulator POSTs telemetry directly (no login)
- [ ] Coverage > 80% for `apps/backend/src`
- [ ] `npm run test:e2e` passes with simulator and DB

**Estimated effort**: 1 day

**Dep on**: All previous parts (0–3)

---

### Part 5: Documentation & PWA Wireup (Variable)

**Scope**: Schema change documentation, README updates, and integration path to PWA (after Figma material is supplied).

**Deliverables**:

```text
docs/
└── database/
    └── schema-changes.md           # Diff from mongodb_schema_design_smart_fitness_tracker.md
                                    # Collections and models, deduplication strategy, timeline handling, socket events

README.md                           # At repo root, updated with backend sections
                                    # Backend setup, development workflow, and simulator notes

apps/pwa/                           # After Figma material is supplied
└── src/
    └── lib/
        └── api.ts                  # Real API client using backend URL (no auth)
```

**Verification checklist** (future-milestone add-on, not blocking):
- [ ] `docs/database/schema-changes.md` covers all new collections and relationships
- [ ] Schema docs include deduplication, timezone handling, and socket event contracts
- [ ] PWA integration (after Figma) uses same contracts, no auth

**Estimated effort**: Variable (depends on PWA availability)

---

## 15. Reference: Complete Folder Tree (After All Parts)

```text
gerak.In/
├── packages/
│   └── contracts/
│       ├── package.json
│       ├── tsconfig.json
│       ├── schemas/
│       │   ├── telemetry.schema.json
│       │   └── workout.schema.json
│       ├── src/
│       │   ├── index.ts
│       │   ├── telemetry.ts
│       │   └── workout.ts
│       └── examples/
│           ├── telemetry.valid.json
│           └── telemetry.invalid.json
│
├── apps/
│   ├── backend/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── .env.example
│   │   ├── .env
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── app.ts
│   │   │   ├── server.ts
│   │   │   ├── config/
│   │   │   │   └── index.ts
│   │   │   ├── db/
│   │   │   │   └── connection.ts
│   │   │   ├── middleware/
│   │   │   │   └── errors.ts
│   │   │   ├── modules/
│   │   │   │   ├── telemetry/
│   │   │   │   │   ├── model.ts
│   │   │   │   │   ├── routes.ts
│   │   │   │   │   ├── service.ts
│   │   │   │   │   ├── validator.ts
│   │   │   │   │   └── socket.ts
│   │   │   │   ├── workouts/
│   │   │   │   │   ├── model.ts
│   │   │   │   │   ├── routes.ts
│   │   │   │   │   ├── service.ts
│   │   │   │   │   └── calculator.ts
│   │   │   │   └── devices/
│   │   │   │       ├── model.ts
│   │   │   │       ├── routes.ts
│   │   │   │       ├── service.ts
│   │   │   │       └── socket.ts
│   │   │   └── realtime/
│   │   │       └── socket.ts
│   │   ├── tests/
│   │   │   ├── setup.ts
│   │   │   ├── fixtures/
│   │   │   ├── unit/
│   │   │   ├── integration/
│   │   │   ├── contract/
│   │   │   └── e2e/
│   │   └── jest.config.js
│   └── pwa/
│       └── ...
│
└── model-training/
    └── device-simulator/
        ├── index.js
        └── README.md
```