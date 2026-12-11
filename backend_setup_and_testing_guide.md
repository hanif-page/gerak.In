# Gerak.In Backend Setup and Testing Guide

This guide covers the step-by-step workflow for setting up the `@gerak-in/backend` workspace, running automated tests (unit, contract, integration, and E2E), starting the live local development server, and executing HTTP REST and device simulator tests.

All commands are run from the **repository root** (`gerak.In/`).

---

## Prerequisites

* **Node.js**: `>= 20.19.0`
* **npm**: `>= 10`
* **MongoDB**: `6.0+` installed locally on your machine (no Docker, default port `27017`, no auth). Automated tests use `mongodb-memory-server` and do not require an external database.

---

## 1. Monorepo Workspace Setup

Always execute `npm install` and workspace scripts from the **monorepo root** (`gerak.In/`). Running `npm install` inside individual sub-packages breaks workspace symlinking for `@gerak-in/contracts`.

1. **Install and link all workspaces from the root:**
   ```bash
   npm install
   ```

2. **Verify workspace symlinks:**
   ```bash
   ls -la node_modules/@gerak-in/
   ```
   Confirm that `contracts`, `backend`, and `pwa` are symlinked to their respective workspace directories.

3. **Build shared contracts and verify TypeScript types:**
   ```bash
   npm run build:contracts
   npm run typecheck:backend
   ```

> **Note on `apps/backend/package.json` lifecycle scripts:**
> If you see `npm warn workspaces @gerak-in/backend in filter set, but no workspace folder present`, update `predev`, `prebuild`, `pretypecheck`, and `pretest` in `apps/backend/package.json` to invoke the root build via `--prefix ../..`:
> ```json
> "predev": "npm --prefix ../.. run build:contracts",
> "prebuild": "npm --prefix ../.. run build:contracts",
> "pretypecheck": "npm --prefix ../.. run build:contracts",
> "pretest": "npm --prefix ../.. run build:contracts"
> ```

---

## 2. Running Automated Tests

All automated test suites use `mongodb-memory-server` and run self-contained without needing a running MongoDB service.

### Run the Full Backend Test Suite

Runs all unit, contract, integration, and E2E tests (including the device simulator E2E suite):

```bash
npm run test:backend
```

### Run Specific Test Suites

* **Unit & Contract Tests only (`calorieCalc`, `validation`, `schemas`):**
  ```bash
  npm run test:unit --workspace @gerak-in/backend
  ```

* **Integration Tests only (`telemetry`, `workouts`, `devices`):**
  ```bash
  npm run test:integration --workspace @gerak-in/backend
  ```

* **E2E Tests only (`deviceSimulator`, `socketio`):**
  ```bash
  npm run test:e2e --workspace @gerak-in/backend
  ```

* **Single Test File:**
  ```bash
  npm run test:backend -- tests/unit/calorieCalc.test.ts
  ```

* **Test Coverage Report (target `> 80%`):**
  ```bash
  npm run test:coverage --workspace @gerak-in/backend
  ```

---

## 3. Starting the Live Backend Server

Unlike Jest tests, the live development server connects to a local MongoDB instance (`gerak_in`).

### Step 1: Start Local MongoDB (No Docker)

Start the local `mongod` service and verify connectivity:

```bash
# Ubuntu / Linux
sudo systemctl start mongodb
# (or: sudo systemctl start mongod)

# macOS
# brew services start mongodb-community

# Verify connection (Expected: { ok: 1 })
mongosh --eval "db.runCommand({ ping: 1 })"
```

### Step 2: Configure Environment Variables

Copy `apps/backend/.env.example` to `apps/backend/.env` and verify the values:

```env
MONGODB_URI=mongodb://localhost:27017/gerak_in
PORT=3000
DEMO_WEIGHT_KG=70
PROTOCOL_VERSION=v1
```

### Step 3: Start the Dev Server

From the repository root:

```bash
npm run dev:backend
```

Wait for confirmation that the server is listening on `http://127.0.0.1:3000` and Mongoose is connected to `gerak_in`.

---

## 4. Running HTTP REST & Live Simulator Tests

Keep the backend server running in **Terminal 1**, and open **Terminal 2** at the repository root (`gerak.In/`) to execute live HTTP requests. All endpoints are open (no authentication, cookies, tokens, or rate limits).

### A. Manual HTTP REST Tests (`curl`)

1. **Check Server Health:**
   ```bash
   curl -i http://127.0.0.1:3000/health
   # Expected: 200 OK {"status":"ok","timestamp":"...","env":"development"}
   ```

2. **Get & Set Device Status:**
   ```bash
   # Check current device state
   curl -i "http://127.0.0.1:3000/api/device-status?deviceId=esp32-001"

   # Update desired state to workout mode (squat | jumping-jack | rest)
   curl -i -X POST http://127.0.0.1:3000/api/device-status \
     -H "Content-Type: application/json" \
     -d '{
       "deviceId": "esp32-001",
       "desiredMode": "workout",
       "desiredExercise": "squat"
     }'
   ```

3. **Submit Telemetry & Test Deduplication:**
   ```bash
   # Submit new telemetry event (Expected: 201 Created)
   curl -i -X POST http://127.0.0.1:3000/api/telemetry \
     -H "Content-Type: application/json" \
     -d '{
       "deviceId": "esp32-001",
       "mode": "workout",
       "exercise": "squat",
       "confidenceScore": 85,
       "timestamp": "'"$(date -u +%Y-%m-%dT%H:%M:%SZ)"'",
       "eventId": "esp32-001-1",
       "protocolVersion": "v1"
     }'

   # Resend the exact same eventId to verify deduplication (Expected: 200 OK, no duplicate row)
   curl -i -X POST http://127.0.0.1:3000/api/telemetry \
     -H "Content-Type: application/json" \
     -d '{
       "deviceId": "esp32-001",
       "mode": "workout",
       "exercise": "squat",
       "confidenceScore": 85,
       "timestamp": "'"$(date -u +%Y-%m-%dT%H:%M:%SZ)"'",
       "eventId": "esp32-001-1",
       "protocolVersion": "v1"
     }'

   # Query recent telemetry
   curl -i "http://127.0.0.1:3000/api/telemetry?deviceId=esp32-001&mode=workout"
   ```

4. **Start & Stop a Workout Session:**
   ```bash
   # 1. Start a workout session (copy the returned "_id")
   curl -i -X POST http://127.0.0.1:3000/api/workouts \
     -H "Content-Type: application/json" \
     -d '{
       "deviceId": "esp32-001",
       "exercise": "squat"
     }'

   # 2. Stop the workout session (replace <WORKOUT_ID> with the "_id" from step 1)
   curl -i -X POST http://127.0.0.1:3000/api/workouts/<WORKOUT_ID>/stop \
     -H "Content-Type: application/json" \
     -d '{
       "durationMinutes": 10,
       "weightKg": 70,
       "repetitions": 25,
       "confidenceScore": 85
     }'

   # 3. List completed workout summaries
   curl -i "http://127.0.0.1:3000/api/workouts?deviceId=esp32-001"
   ```

### B. Live End-to-End Test with Device Simulator

Run the standalone Node simulator from the repository root to stream telemetry directly into the live backend and local MongoDB:

1. **Simulate Workout Mode:**
   ```bash
   node model-training/device-simulator/index.js \
     --device-id esp32-demo-001 \
     --mode workout \
     --exercise squat \
     --duration 1 \
     --confidence 80 \
     --interval 2000
   ```

2. **Simulate Normal Mode (`exercise: null`, `confidenceScore: null`):**
   ```bash
   node model-training/device-simulator/index.js \
     --device-id esp32-demo-001 \
     --mode normal \
     --duration 1 \
     --interval 2000
   ```

3. **Verify Persisted Records in MongoDB:**
   ```bash
   mongosh gerak_in --eval "db.telemetry.find({ deviceId: 'esp32-demo-001' }).limit(5).pretty()"
   ```