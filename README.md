# gerak.In

**gerak.In** is an ESP32 Edge AI-based smart wearable fitness tracker integrated with a Node.js backend and a Progressive Web App (PWA).

It runs on-device TinyML inference (Edge Impulse) to recognize exercises (`squat`, `jumping-jack`, `walking`, `rest`), counts daily steps and workout reps locally on an ESP32-C3, and streams live updates to the web dashboard over HTTP and Socket.IO.

---

## Key Features

- **Edge AI Exercise Recognition**: Runs a 50 Hz MPU-6050 IMU pipeline with an Edge Impulse TinyML model directly on the ESP32-C3.
- **Dual Modes**:
  - **Normal Mode**: Tracks daily steps (persisted in NVS with midnight reset for `Asia/Jakarta`), walking/rest state, and estimated daily calories—even when offline.
  - **Workout Mode**: Auto-detects squats and jumping jacks, counts repetitions, tracks model confidence, and saves completed workout summaries.
- **Real-Time Web Dashboard (PWA)**: React + TypeScript installable PWA with live Socket.IO updates and Vite dev proxy support.
- **Shared Protocol Contracts**: Strictly typed and validated `v1` schemas shared across the backend and PWA (`@gerak-in/contracts`).

---

## System Architecture

```text
┌──────────────────────────┐    HTTP (2s poll / POST)    ┌──────────────────────────┐
│   ESP32-C3 Wearable      │ ──────────────────────────► │   Backend API            │
│   MPU-6050 + SSD1306     │ ◄────────────────────────── │   Express + MongoDB      │
│   Edge Impulse TinyML    │     desiredMode status      │   + Socket.IO            │
└──────────────────────────┘                             └────────────┬─────────────┘
                                                                      │
                                                          REST + Socket.IO (live)
                                                                      │
                                                                      ▼
                                                         ┌──────────────────────────┐
                                                         │   Frontend PWA           │
                                                         │   React 19 + Vite 6      │
                                                         └──────────────────────────┘
```

---

## Project Structure

```text
gerak.In/
├── apps/
│   ├── backend/          # Express + TypeScript + MongoDB + Socket.IO server
│   └── pwa/              # React 19 + TypeScript + Vite Progressive Web App
├── packages/
│   └── contracts/        # Shared Protocol v1 TypeScript types, validators & JSON schemas
├── firmware/
│   ├── data/             # Recorded IMU CSV datasets (idle, squat, jumping_jack)
│   └── Datasets/         # Raw JSON recordings and plots
├── hardware/
│   └── wiring/           # ESP32-C3, MPU-6050, and OLED pin configuration
├── model-training/
│   └── mm-fit/           # MM-Fit dataset for model training/evaluation
├── docs/
│   └── setup/            # VS Code + PlatformIO + Wokwi simulation guide
├── main.cpp              # ESP32-C3 firmware (IMU, TinyML, OLED, NVS, Wi-Fi sync)
├── rest.http             # Quick HTTP health check request
└── package.json          # npm workspaces root scripts
```

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Firmware & Edge AI** | ESP32-C3 (Arduino / PlatformIO), MPU-6050, Adafruit SSD1306, Edge Impulse |
| **Backend** | Node.js, Express, TypeScript, MongoDB (Mongoose), Socket.IO, Zod, Jest |
| **Frontend (PWA)** | React 19, TypeScript, Vite 6, `vite-plugin-pwa`, `socket.io-client`, Vitest |
| **Contracts** | TypeScript, JSON Schema (`@gerak-in/contracts`) |

---

## Getting Started

### Prerequisites

- **Node.js** `>= 20.19.0` and **npm** `>= 10`
- **MongoDB** instance (local or Atlas)

### 1. Install Dependencies

Run all commands from the repository root:

```sh
npm ci
```

### 2. Configure Backend Environment

Create or update `apps/backend/.env` with your local settings:

```env
NODE_ENV=development
PORT=3000
HOST=127.0.0.1
MONGODB_URI=mongodb://127.0.0.1:27017/gerak-in
DEMO_WEIGHT_KG=70
PROTOCOL_VERSION=v1
CORS_ORIGINS=http://127.0.0.1:5173,http://localhost:5173
```

### 3. Run in Development

Start the backend and PWA in separate terminals from the repository root:

```sh
# Terminal 1: Backend API + Socket.IO (http://127.0.0.1:3000)
npm run dev:backend

# Terminal 2: Frontend PWA (http://127.0.0.1:5173)
npm run dev
```

In development, Vite automatically proxies `/api`, `/health`, and `/socket.io` requests to `http://127.0.0.1:3000`.

---

## Scripts

Run from the repository root:

| Command | Description |
| --- | --- |
| `npm run build:contracts` | Compile shared `@gerak-in/contracts` package |
| `npm run dev` | Build contracts and start PWA dev server (`127.0.0.1:5173`) |
| `npm run build` | Typecheck and build PWA for production |
| `npm run preview` | Preview production PWA build (`127.0.0.1:4173`) |
| `npm run typecheck` | Run TypeScript typecheck for PWA |
| `npm test` | Run PWA Vitest suite |
| `npm run dev:backend` | Build contracts and start backend with watch mode |
| `npm run build:backend` | Compile backend TypeScript to `apps/backend/dist` |
| `npm run typecheck:backend` | Run TypeScript typecheck for backend |
| `npm run test:backend` | Run backend Jest test suite (unit, contract, integration, e2e) |

---

## API & Realtime Overview

### REST Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | Service health check |
| `GET` | `/api/device-status?deviceId=<id>` | Get current/desired device state (polled by ESP32 every ~2 s) |
| `POST` | `/api/device-status` | Update desired device mode/exercise |
| `GET` | `/api/telemetry` | List recent telemetry records |
| `POST` | `/api/telemetry` | Ingest ESP32 telemetry (idempotent via `eventId`) |
| `GET` | `/api/workouts` | List active or completed workouts |
| `POST` | `/api/workouts` | Start a new workout session (`auto` / exercise target) |
| `POST` | `/api/workouts/:id/stop` | Stop workout and compute final duration & calories |

### Socket.IO Events (Backend → PWA)

- `deviceStateUpdate`: Pushes updated device state (mode, daily steps, calories, reps).
- `workoutUpdate`: Pushes live telemetry updates, `workout_started`, and `workout_stopped` events.

---

## Hardware & Firmware

### Pin Configuration (ESP32-C3 SuperMini)

Both the MPU-6050 IMU (`0x68`, `AD0` grounded) and 0.96" 128×64 OLED share a single I2C bus:

| Signal | ESP32-C3 Pin | Connected Modules |
| --- | --- | --- |
| `SDA` | `GPIO3` | MPU-6050 `SDA`, OLED `SDA` |
| `SCL` | `GPIO4` | MPU-6050 `SCL`, OLED `SCK/SCL` |
| `VCC` | `3V3` | MPU-6050 `VCC`, OLED `VCC` |
| `GND` | `GND` | MPU-6050 `GND` & `AD0`, OLED `GND` |

Before flashing `main.cpp`, update the Wi-Fi and backend constants at the top of the file (`WIFI_SSID`, `WIFI_PASS`, `BACKEND_HOST`, `BACKEND_PORT`, `DEVICE_ID`).

### Additional Documentation

- **Hardware Wiring Details**: [hardware/wiring/pin-configuration.md](hardware/wiring/pin-configuration.md)
- **Wokwi + PlatformIO Simulation Setup**: [docs/setup/wokwi-vscode.md](docs/setup/wokwi-vscode.md)
- **PWA Notes**: [apps/pwa/README.md](apps/pwa/README.md)
