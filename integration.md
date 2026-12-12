# gerak.In — ESP32-C3 Integration & API Contract

> **Purpose:** Defines the HTTP endpoints, JSON schemas, polling cadences, and two-state firmware behavior implemented in [`main.cpp`](main.cpp), [`packages/contracts`](packages/contracts), [`apps/backend`](apps/backend), and [`apps/pwa`](apps/pwa).

---

## 1. System Topology & Network Assumptions

- **Topology:** Local Wi-Fi / Mobile Hotspot LAN (no authentication, no TLS/HTTPS, no MQTT, no WebSockets on the ESP32).
- **Device Identifier:** `deviceId = "esp32-001"`
- **Protocol Version:** `protocolVersion = "v1"`
- **Backend Base URL:** Configured via `BACKEND_HOST` and `BACKEND_PORT` (default `3000`) in `main.cpp`.
- **Offline Behavior:**
  - If the backend is unreachable, the ESP32 switches polling to a `15s` probe interval (instead of `2s`), pauses telemetry `POST`s, and continues counting steps locally in NVS flash.
  - Once `GET /api/device-status` returns `200 OK`, it resumes `2s` polling and continuous telemetry streaming.

---

## 2. Firmware Modes & Two-State Machine

The ESP32 operates in two mutually exclusive states controlled by `desiredMode` from the backend:

| State (`mode`) | Triggered By | On-Device Processing | Activities Reported (`exercise`) | Step & Rep Tracking |
| :--- | :--- | :--- | :--- | :--- |
| **State 1: `"normal"`** (Default) | Initial boot, or `desiredMode: "normal"` | **DSP Pedometer** (4-step rhythmic cadence gate + `2500 ms` walking hold). TinyML is paused. | `"rest"` or `"walking"` | `dailySteps` tracked continuously (persisted to NVS every 15s, resets at midnight `Asia/Jakarta`). |
| **State 2: `"workout"`** | `desiredMode: "workout"` (started from PWA **Auto-Detect (TinyML)**) | **Edge Impulse TinyML** (500 ms stride) + **Peak Rep Counter** + **DSP Pedometer** (when idle/walking). | `"rest"`, `"walking"`, `"jumping-jack"`, or `"squat"` | `dailySteps` continues tracking while idle/walking; `squatReps`, `jumpingJackReps`, and `repetitions` track live session reps. |

### Important Contract Notes

1. **Continuous Telemetry:** Both states stream `POST /api/telemetry` every `2000 ms` (staggered `1000 ms` from `GET /api/device-status`).
2. **Command Acknowledgement:** When `GET /api/device-status` changes `desiredMode`, the ESP32 immediately sends `POST /api/telemetry` with `confidenceScore: null` to acknowledge the transition. In `"workout"` mode with `desiredExercise: "auto"`, any workout-mode telemetry transitions `commandStatus` to `"synced"`.
3. **Calories:** Estimated server-side on every telemetry interval using fixed MET values (`rest: 1.0`, `walking: 3.5`, `squat: 5.0`, `jumping-jack: 5.0`) and `DEMO_WEIGHT_KG`: `MET × weightKg × intervalMinutes / 200`. Daily calories roll over at midnight `Asia/Jakarta`.
4. **Event ID Uniqueness:** On boot, `eventCounter` initializes from NTP UTC epoch (`epochSeconds * 1000`, or `esp_random()` if offline) and increments monotonically (`"esp32-001-<counter>"`) so retries and reboots never collide with MongoDB's unique `eventId` index.

---

## 3. Backend Endpoints Consumed by ESP32

### A. Health Check (Boot & Reconnect)
- **Request:** `GET /health`
- **Expected Response:** `200 OK`

### B. Device Control Polling (Every `2000 ms` online / `15000 ms` offline)
- **Request:** `GET /api/device-status?deviceId=esp32-001`
- **Response:**
  ```json
  {
    "deviceId": "esp32-001",
    "desiredMode": "normal",
    "desiredExercise": null,
    "acknowledgedMode": "normal",
    "acknowledgedExercise": "walking",
    "acknowledgedAt": "2026-12-12T13:30:00.000Z",
    "lastSeenAt": "2026-12-12T13:30:00.000Z",
    "commandStatus": "synced",
    "command": null,
    "updatedAt": "2026-12-12T13:30:00.000Z",
    "dailySteps": 420,
    "dailyCalories": "12.4",
    "confidenceScore": null,
    "squatReps": 0,
    "jumpingJackReps": 0
  }
  ```
  - `desiredMode`: `"normal" | "workout"`
  - `desiredExercise`: `"auto" | "jumping-jack" | "squat" | "rest" | null`

### C. Live Telemetry Stream (Every `2000 ms` when online)
- **Request:** `POST /api/telemetry` (`Content-Type: application/json`)
- **State 1 Payload (`"normal"` mode):**
  ```json
  {
    "deviceId": "esp32-001",
    "mode": "normal",
    "exercise": "walking",
    "confidenceScore": null,
    "steps": 420,
    "timestamp": "2026-12-12T13:30:00Z",
    "eventId": "esp32-001-1765546200001",
    "protocolVersion": "v1"
  }
  ```
- **State 2 Payload (`"workout"` mode):**
  ```json
  {
    "deviceId": "esp32-001",
    "mode": "workout",
    "exercise": "squat",
    "confidenceScore": 92,
    "steps": 425,
    "squatReps": 5,
    "jumpingJackReps": 3,
    "repetitions": 8,
    "timestamp": "2026-12-12T13:30:02Z",
    "eventId": "esp32-001-1765546200002",
    "protocolVersion": "v1"
  }
  ```
  - `confidenceScore`: integer `0`–`100` in `"workout"` mode (or `null` on mode-switch ACK), always `null` in `"normal"` mode.

---

## 4. PWA & Real-Time Integration

- **Dev Proxy:** `apps/pwa/vite.config.ts` proxies `/api`, `/health`, and `/socket.io` (WebSocket) to `http://127.0.0.1:3000`.
- **Workout Controls:**
  - `POST /api/workouts` with `{ "deviceId": "esp32-001", "exercise": "auto" }` starts a workout session and sets `desiredMode: "workout"`, `desiredExercise: "auto"`.
  - `POST /api/workouts/:id/stop` finalizes the session with live reps, MET calories, and average model confidence, and returns `desiredMode` to `"normal"`.
- **Socket.IO Events (Backend → PWA):**
  - `workoutUpdate` (`kind: "telemetry"`): delivers `telemetry`, updated `deviceState` (`dailySteps`, `dailyCalories`, `acknowledgedExercise`, `confidenceScore`, `squatReps`, `jumpingJackReps`), and `activeWorkout` (`repetitions`, `squatReps`, `jumpingJackReps`, `calories`).
  - `workoutUpdate` (`kind: "workout_started" | "workout_stopped"`): delivers `workout` summary.
  - `deviceStateUpdate`: delivers `DeviceState` on mode/activity transitions.
