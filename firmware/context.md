# GerakIn — Project Context and Current State

> **Ground truth:** `src/main.cpp` and `platformio.ini` describe the implementation that currently exists. This document separates verified behavior from the original project goals. Do not assume the planned model, workout features, networking, or backend have been implemented.

## 1. Project purpose

GerakIn is an ESP32-based exercise/motion-recognition project intended to use an MPU6050 inertial sensor to collect motion data, then eventually support exercise recognition and repetition counting. The immediate task is to resume **IMU data collection**. The checked-in firmware is a serial data streamer for collecting samples on a computer; it does not currently run an ML model or recognize/count exercises.

## 2. Repository and verified implementation

The active application is currently just `src/main.cpp`. The repository also has the PlatformIO configuration and the standard empty `include/`, `lib/`, and `test/` scaffolding. There is no checked-in host-side data-collection program, backend, mobile app, Edge Impulse export, or test suite evident in the project tree.

### Target and dependencies

From `platformio.ini`:

- PlatformIO environment: `airm2m_core_esp32c3`
- Framework: Arduino on Espressif32
- Serial monitor baud: `115200`
- Upload speed: `921600`
- USB CDC build flags enabled
- Declared libraries: Adafruit MPU6050, Adafruit SSD1306, Adafruit GFX, and PubSubClient

The firmware in `src/main.cpp` reads MPU6050 registers directly over `Wire`; it does **not** use the Adafruit MPU6050 API. PubSubClient is also not used by the current firmware. The OLED is driven using Adafruit SSD1306.

### Hardware settings encoded in firmware

- Board target: Airm2M Core ESP32-C3 (`airm2m_core_esp32c3`)
- I²C SDA: GPIO 3
- I²C SCL: GPIO 4
- I²C clock: 400 kHz
- MPU6050 address: `0x68`
- OLED address: `0x3C`
- OLED: 128 × 64 SSD1306

These are firmware settings, not confirmation of the exact physical wiring or sensor module variant. The source expects the sensor and OLED to share the I²C bus.

### MPU6050 setup and sample output

During initialization, the firmware:

- Wakes the MPU6050 by writing `0x00` to `PWR_MGMT_1`.
- Sets `CONFIG` to `0x04` (commented as an approximately 21 Hz low-pass filter).
- Sets `GYRO_CONFIG` to `0x08` (±500 degrees/second).
- Sets `ACCEL_CONFIG` to `0x10` (±8 g).
- Does not check the `WHO_AM_I` register; the `REG_WHO_AM_I` constant is defined but unused.

The nominal sampling interval is 20,000 µs (50 Hz). The loop reads the 14-byte accelerometer/temperature/gyroscope register block beginning at `0x3B`. Temperature is ignored. It converts and prints these six values:

1. `ax` — acceleration X in m/s²
2. `ay` — acceleration Y in m/s²
3. `az` — acceleration Z in m/s²
4. `gx` — angular rate X in rad/s
5. `gy` — angular rate Y in rad/s
6. `gz` — angular rate Z in rad/s

Each successful sample is emitted as one comma-separated line, with three decimal places and **no header, timestamp, label, or other serial text during normal sampling**. Example shape:

```text
0.123,-0.456,9.812,0.010,0.020,-0.030
```

The displayed example is illustrative, not a measured sample. Serial output is at `115200` baud. A failed register read skips that sample. The OLED displays `Recording...` / `50 Hz` once before sampling starts so display I²C operations do not recur in the sampling loop.

**Timing note:** 50 Hz is the configured nominal schedule, not a guarantee of precisely uniform logged timestamps. The firmware does not print timestamps or measure/report sample jitter; serial transmission and sensor reads take time, and the loop advances its deadline by one interval per emitted attempt. Consumers should not infer exact elapsed time from line count without validating the stream.

### Startup/failure behavior

- Waits up to three seconds for the serial connection.
- If OLED initialization fails, repeatedly prints `ERROR: OLED tidak ditemukan` and does not start acquisition.
- If MPU initialization fails, shows an OLED error, repeatedly prints `ERROR: IMU init gagal`, and does not start acquisition.
- Normal boot shows `Recording...` and `50 Hz` on the OLED.

## 3. Current project status

**Current phase: resume data collection.** The existing firmware is intended to provide six-axis sensor readings to a serial logger/forwarder, but the repository does not contain the host-side logger or any collected dataset. The prior collection progress, label plan, session protocol, and existing files are unknown from this codebase and should be confirmed before assuming data already exists.

### Present in code

- ESP32-C3 Arduino firmware.
- Direct MPU6050 register initialization and six-axis reads.
- Nominal 50 Hz serial CSV-like sample stream.
- OLED status display.

### Not present in the current implementation

- Edge Impulse/TensorFlow Lite Micro model or inference.
- Exercise classification, state detection, or repetition counting.
- Wi-Fi, MQTT, WebSockets, or other network communication.
- Backend server, database, dashboard, or phone UI.
- Dataset labels, session markers, timestamps, collection script, or data files.
- Battery charger/regulator implementation or a PCB/enclosure design in this repository.

Those items remain project goals or possible future work, not current behavior.

## 4. Data collection contract and practical workflow

The current firmware's serial contract is simple: at `115200` baud, treat every normal output line as six numeric comma-separated columns in the axis/order/units listed above. Do not expect a header or activity name in the stream. A host-side collection process will need to add labels and session metadata separately, or the firmware/protocol must later be extended deliberately.

Before collecting a usable dataset:

1. Confirm the physical board, sensor, wiring, and orientation match the firmware pins and addresses.
2. Build and upload the `airm2m_core_esp32c3` PlatformIO environment, then verify the OLED status and clean six-column serial output.
3. Decide the activity classes, label boundaries, participant/session metadata, and collection durations. Keep the sensor mounting/orientation consistent or document changes.
4. Capture the serial stream with a host logger and preserve the raw data. Record labels, date/session identifiers, and any pauses or sensor resets outside the unlabeled sample stream.
5. Validate row count, numeric parsing, missing/garbled lines, and actual timing before training. Do not assume the nominal 50 Hz equals an accurately timestamped 50 Hz dataset.
6. Keep sessions separated when splitting data for training/validation so adjacent samples from one recording do not create misleading evaluation results.

No collection command or logger is prescribed here because none is included in the project; choose and document one when resuming collection.

## 5. Longer-term goals (not yet implemented)

The original product direction is a wearable exercise tracker that eventually:

- Uses labeled IMU data to train an Edge Impulse model.
- Runs exercise inference and repetition counting on the ESP32.
- Sends telemetry to a local backend and presents workout information on a phone/dashboard.
- Is miniaturized and integrated with suitable battery management, enclosure, and straps.

The earlier notes mentioned a 3.7 V Li-Po, TP4056 charger, 3.3 V regulation, local MQTT/WebSocket transport, a laptop database/backend, and a mobile/PWA dashboard. These are proposals only; none are established by the current firmware/configuration. Select actual hardware and architecture based on the physical prototype and project requirements before treating those notes as specifications.

## 6. Known questions to resolve when continuing

These details cannot be recovered from the current source and should be confirmed as work resumes:

- What exact ESP32-C3 board and MPU6050 breakout are physically in use, and is the sensor at I²C address `0x68`?
- What exercises/classes (including rest/transition) are being collected, and what are the desired sample counts per class?
- What host computer/OS and serial logging method will be used? Does an earlier logger or dataset exist outside this repository?
- How is the sensor mounted, and which axis orientation convention should the eventual model use?
- Are timestamps and explicit label/session markers needed in firmware, or will the collection tool add that metadata?
- Is Edge Impulse still the intended training/inference platform?

## 7. Key files

- `src/main.cpp` — current firmware behavior and hardware settings; primary implementation reference.
- `platformio.ini` — PlatformIO target, build settings, monitor/upload speeds, and declared dependencies.
- `context.md` — this status and handoff document.
