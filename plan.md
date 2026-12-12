# gerak.In — Upgrade Plan

## Goal
- **Normal mode (default):** ESP32 detects only `rest` and `walking` (+ step count).
- **Workout mode (set by server/frontend):** ESP32 TinyML detects `rest`, `walking`, `jumping-jack`, `squat`.
- Both modes continuously `POST /api/telemetry` (every 2 s) with cumulative steps; backend computes calories (MET, `calorie-calculation.md`).
- Frontend `/`: live ESP32 status (no "Preview sensor state"); workout screen: only **Auto-Detect (TinyML)**, with live reps/steps/calories.
- `npm run dev` (PWA) talks to the backend directly (Vite proxy + Socket.IO).

## Scope rules
No changes to unrelated code. Deleted `firmware/`, `model-training/` are not restored. No container files in the repo.

## 1. Environment (outside repo)
- MongoDB via rootless Podman on `127.0.0.1:27017` (coworkers' native MongoDB uses the same URI, so repo config is unchanged).
- `mongosh` installed in `~/.local/bin`.
- Git-ignored `apps/backend/.env`.
- PWA deps: `@gerak-in/contracts`, `socket.io-client`; `npm install` at root.

## 2. Contracts (`packages/contracts`)
- Exercises: telemetry `rest | walking | jumping-jack | squat`; workout targets `auto | jumping-jack | squat | rest`.
- Telemetry adds `steps`, `squatReps`, `jumpingJackReps`, `repetitions`. Normal mode only allows `rest|walking`, `confidenceScore: null`.
- `DeviceState` gains `dailySteps`, `dailyCalories`, `confidenceScore`, `squatReps`, `jumpingJackReps`.
- `WorkoutSummary` gains `squatReps`, `jumpingJackReps`; stop payload accepts rep fields.
- Socket `workoutUpdate` telemetry event carries `deviceState` + `activeWorkout`.
- Update JSON schemas/examples.

## 3. Backend (`apps/backend`)
- Interval MET calories (unrounded per tick, rounded on display); Asia/Jakarta daily rollover.
- Device state stores live steps/calories/reps/confidence; `auto` target is acknowledged by any workout telemetry.
- Workout sessions accumulate live calories and reps; stop finalizes from them.
- `CORS_ORIGINS=*` support.
- Update tests/fixtures.

## 4. PWA (`apps/pwa`)
- Vite proxy `/api`, `/socket.io`, `/health` → `127.0.0.1:3000`.
- `lib/api.ts`, `lib/useTrackerState.ts` (HTTP + Socket.IO).
- Remove preview sensor toggle, push-up/jumping-jack cards, fixtures; live Normal/Active/Summary screens.
- Update tests.

## 5. Firmware + docs
- Generate standalone `main.cpp` (user moves it into PlatformIO): two continuous telemetry states, steps tracked in both, obsolete daily-log/sync removed.
- Update `integration.md`.

## 6. Verification
Contracts build → backend typecheck/build/unit/integration/socket tests → PWA typecheck/test/build → live smoke test against Podman MongoDB.
