// Edit these for your hotspot and laptop IP.
#define WIFI_SSID "SSID"
#define WIFI_PASS "PASS" 
#define BACKEND_HOST "10.178.59.107"
#define BACKEND_PORT 3000
#define DEVICE_ID "esp32-001"

#include <Arduino.h>
#include <SaveTheEarth-project-1_inferencing.h>
#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <Adafruit_SSD1306.h>
#include <time.h>
#include <math.h>
#include <string.h>

const uint32_t POLL_INTERVAL_MS = 2000;
const uint32_t TELEMETRY_INTERVAL_MS = 2000;
const uint32_t OFFLINE_PROBE_MS = 15000;
const uint32_t WIFI_RETRY_MS = 20000;
const uint32_t NVS_SAVE_INTERVAL_MS = 15000;
const uint8_t OFFLINE_FAIL_THRESH = 2;
const uint8_t WIFI_RESET_FAIL_COUNT = 6;

#define SDA_PIN 3
#define SCL_PIN 4
#define IMU_ADDR 0x68

#define REG_PWR_MGMT_1 0x6B
#define REG_CONFIG 0x1A
#define REG_GYRO_CONFIG 0x1B
#define REG_ACCEL_CONFIG 0x1C
#define REG_ACCEL_XOUT_H 0x3B

// MPU-6050 +-8 g (4096 LSB/g -> m/s^2) and +-500 dps (65.5 LSB/dps -> rad/s)
const float ACCEL_SCALE = 9.80665f / 4096.0f;
const float GYRO_SCALE = 0.0174533f / 65.5f;

const uint32_t SAMPLE_US = 20000; // 50 Hz
const uint16_t AXES_PER_SAMPLE = 6;
const uint16_t INFER_STRIDE_SAMPLES = 25; // 500 ms

const float CONF_THRESHOLD = 0.65f;
const uint8_t CONFIRM_WINDOWS = 2;
const float SWITCH_CONF_THRESHOLD = 0.85f;
const uint8_t SWITCH_CONFIRM_WINDOWS = 4;
const float SQUAT_CLASS_MAX_GYRO = 5.5f;

// Rep thresholds are relative to the calibrated gravity baseline (gravEst)
const float SQUAT_TROUGH_DYN = -0.65f;
const float SQUAT_PEAK_DYN = 0.85f;
const uint32_t SQUAT_COOLDOWN_MS = 1000;
const float SQUAT_REP_MAX_GYRO = 6.5f;

const float JJ_HIGH_DYN = 2.60f;
const float JJ_LOW_DYN = 0.20f;
const uint32_t JJ_COOLDOWN_MS = 420;

const float STEP_HIGH_THRESH = 1.85f;
const float STEP_LOW_THRESH = -0.30f; // Must dip below gravity so one step doesn't double-count
const uint32_t STEP_COOLDOWN_MS = 400;
const uint32_t STEP_CADENCE_MAX_MS = 1400;
const uint32_t STEP_JITTER_MAX_MS = 350;
const uint8_t STEP_CONFIRM_COUNT = 3;
const uint32_t WALKING_HOLD_MS = 2500;

// Reset daily steps at midnight Asia/Jakarta (UTC+7) to match the backend
const int32_t DAY_UTC_OFFSET_S = 7 * 3600;
const time_t MIN_VALID_EPOCH = 1700000000;

enum Exercise : uint8_t {
  EX_IDLE = 0,
  EX_JUMPING_JACK,
  EX_SQUAT,
  EX_WALKING
};

Adafruit_SSD1306 oled(128, 64, &Wire, -1);
Preferences prefs;

static float features[EI_CLASSIFIER_DSP_INPUT_FRAME_SIZE];
static uint16_t samplesCollected = 0;
static uint16_t samplesSinceInfer = 0;
static uint32_t nextSample = 0;

static float smoothScores[EI_CLASSIFIER_LABEL_COUNT] = { 0.0f };
static Exercise activeEx = EX_IDLE;
static Exercise candidateEx = EX_IDLE;
static uint8_t candidateStreak = 0;
static float lastConf = 0.0f;

static float amagFilt = 9.81f;
static float gmagFilt = 0.0f;
static float dynMin = 0.0f;
static float dynMax = 0.0f;
static float peakGyro = 0.0f;
static bool repArmed = false;
static uint32_t lastRepMs = 0;
static uint32_t lastSquatTroughMs = 0;
static uint32_t squatReps = 0;
static uint32_t jjReps = 0;
static bool oledDirty = true;

static float gravEst = 9.81f;
static float stepDynFilt = 0.0f;
static float stepCyclePeak = 0.0f;
static bool stepArmed = true;
static uint32_t lastStepMs = 0;
static uint32_t prevStepDt = 0;
static uint8_t stepCandidateStreak = 0;
static bool wasWalking = false;

static uint32_t dailySteps = 0;
static uint32_t dayIndex = 0;
static bool nvsDirty = false;
static uint32_t lastNvsSaveMs = 0;
static uint32_t lastDayCheckMs = 0;

static bool workoutMode = false;

static portMUX_TYPE stateMux = portMUX_INITIALIZER_UNLOCKED;
struct NetSnapshot {
  bool workoutMode;
  Exercise activeEx;
  bool walkingNow;
  float lastConf;
  uint32_t dailySteps;
  uint32_t squatReps;
  uint32_t jjReps;
  bool ackPending;
  bool cmdPending;
  bool cmdWantWorkout;
};
static NetSnapshot netSnap = { false, EX_IDLE, false, 0.0f, 0, 0, 0, false, false, false };

static uint64_t eventCounter = 0;
static bool ntpConfigured = false;
static bool wasWifiConnected = false;
static volatile bool backendOnline = false;
static volatile bool wifiOnlineFlag = false;
static uint32_t lastPollMs = 0;
static uint32_t lastTelemetryMs = 0;
static uint32_t lastWifiRetryMs = 0;
static uint8_t consecutiveHttpFails = 0;

static void startWifiConnect(bool blockingReset);

static int16_t readBe16(const uint8_t* p) {
  return (int16_t)((p[0] << 8) | p[1]);
}

static bool writeReg(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(IMU_ADDR);
  Wire.write(reg);
  Wire.write(val);
  return Wire.endTransmission() == 0;
}

static bool readRegs(uint8_t reg, uint8_t* buf, uint8_t len) {
  Wire.beginTransmission(IMU_ADDR);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((uint8_t)IMU_ADDR, len) != len) return false;
  for (uint8_t i = 0; i < len; i++) buf[i] = Wire.read();
  return true;
}

static bool initImu() {
  if (!writeReg(REG_PWR_MGMT_1, 0x00)) return false;
  delay(100);
  writeReg(REG_CONFIG, 0x04);       // ~21 Hz LPF
  writeReg(REG_GYRO_CONFIG, 0x08);  // +-500 dps
  writeReg(REG_ACCEL_CONFIG, 0x10); // +-8 g
  return true;
}

static void calibrateGravity() {
  float sum = 0.0f;
  int count = 0;
  for (int i = 0; i < 25; i++) {
    uint8_t b[6];
    if (readRegs(REG_ACCEL_XOUT_H, b, 6)) {
      float ax = readBe16(b) * ACCEL_SCALE;
      float ay = readBe16(b + 2) * ACCEL_SCALE;
      float az = readBe16(b + 4) * ACCEL_SCALE;
      sum += sqrtf(ax * ax + ay * ay + az * az);
      count++;
    }
    delay(5);
  }
  if (count > 0) {
    gravEst = constrain(sum / (float)count, 9.0f, 10.6f);
    amagFilt = gravEst;
  }
  Serial.printf("Calibrated gravity baseline: %.3f m/s^2 (%d samples)\n", gravEst, count);
}

static Exercise labelToExercise(const char* label) {
  if (strcmp(label, "jumping_jack") == 0) return EX_JUMPING_JACK;
  if (strcmp(label, "squat") == 0) return EX_SQUAT;
  if (strcmp(label, "walking") == 0 || strcmp(label, "walk") == 0) return EX_WALKING;
  return EX_IDLE;
}

static bool isWalkingNow() {
  return stepCandidateStreak >= STEP_CONFIRM_COUNT &&
         lastStepMs != 0 &&
         (millis() - lastStepMs) <= WALKING_HOLD_MS;
}

static const char* exerciseWireName(bool inWorkout, Exercise ex, bool walkingNow) {
  if (inWorkout) {
    if (ex == EX_SQUAT) return "squat";
    if (ex == EX_JUMPING_JACK) return "jumping-jack";
    if (ex == EX_WALKING) return "walking";
  }
  return walkingNow ? "walking" : "rest";
}

static const char* currentExerciseTitle() {
  if (workoutMode) {
    if (activeEx == EX_SQUAT) return "SQUAT";
    if (activeEx == EX_JUMPING_JACK) return "JUMP JACK";
    if (activeEx == EX_WALKING) return "WALKING";
  }
  return isWalkingNow() ? "WALKING" : "REST";
}

static void formatIsoUtc(char* buf, size_t len) {
  time_t epoch = time(nullptr);
  struct tm utc;
  gmtime_r(&epoch, &utc);
  snprintf(buf, len, "%04d-%02d-%02dT%02d:%02d:%02dZ",
           utc.tm_year + 1900, utc.tm_mon + 1, utc.tm_mday,
           utc.tm_hour, utc.tm_min, utc.tm_sec);
}

static void syncNetSnapshot(bool walkingNow, bool setAck = false) {
  portENTER_CRITICAL(&stateMux);
  netSnap.workoutMode = workoutMode;
  netSnap.activeEx = activeEx;
  netSnap.walkingNow = walkingNow;
  netSnap.lastConf = lastConf;
  netSnap.dailySteps = dailySteps;
  netSnap.squatReps = squatReps;
  netSnap.jjReps = jjReps;
  if (setAck) netSnap.ackPending = true;
  portEXIT_CRITICAL(&stateMux);
}

static void loadStepsFromNvs() {
  prefs.begin("gerakin", true);
  dailySteps = prefs.getUInt("steps", 0);
  dayIndex = prefs.getUInt("dayIdx", 0);
  prefs.end();
  Serial.printf("NVS loaded: steps=%lu, dayIdx=%lu\n", (unsigned long)dailySteps, (unsigned long)dayIndex);
}

static void saveStepsToNvs() {
  prefs.begin("gerakin", false);
  prefs.putUInt("steps", dailySteps);
  prefs.putUInt("dayIdx", dayIndex);
  prefs.end();
  nvsDirty = false;
  lastNvsSaveMs = millis();
}

static void resetStepTracking() {
  dailySteps = 0;
  stepCandidateStreak = 0;
  prevStepDt = 0;
  lastStepMs = 0;
  wasWalking = false;
}

static void clearSteps() {
  resetStepTracking();
  saveStepsToNvs();
  oledDirty = true;
}

static void checkDayRollover() {
  time_t now = time(nullptr);
  if (now < MIN_VALID_EPOCH) return;

  uint32_t today = (uint32_t)((now + DAY_UTC_OFFSET_S) / 86400);
  if (dayIndex == today) return;

  if (dayIndex != 0) {
    Serial.printf("[DAY] Midnight Asia/Jakarta (%lu -> %lu): resetting steps\n",
                  (unsigned long)dayIndex, (unsigned long)today);
    resetStepTracking();
  }
  dayIndex = today;
  saveStepsToNvs();
  oledDirty = true;
}

static void showStatus(const char* l1, const char* l2 = "") {
  oled.clearDisplay();
  oled.setTextSize(1);
  oled.setCursor(0, 0);
  oled.println(l1);
  oled.println(l2);
  oled.display();
}

static void renderOled() {
  bool wifiOk = wifiOnlineFlag;
  bool serverOk = backendOnline;

  oled.clearDisplay();

  if (workoutMode) {
    oled.setTextSize(1);
    oled.setCursor(0, 0);
    oled.printf("WORKOUT %s %3d%%", wifiOk ? "W" : "!", (int)(lastConf * 100.0f));

    oled.setTextSize(2);
    oled.setCursor(0, 14);
    oled.print(currentExerciseTitle());

    oled.setTextSize(1);
    oled.setCursor(0, 38);
    oled.printf("Squat:%lu JJack:%lu", (unsigned long)squatReps, (unsigned long)jjReps);
    oled.setCursor(0, 50);
    oled.printf("Steps: %lu", (unsigned long)dailySteps);
  } else {
    oled.setTextSize(1);
    oled.setCursor(0, 0);
    oled.printf("%-7s %s", isWalkingNow() ? "WALKING" : "REST", wifiOk ? "WiFi OK" : "Offline");

    oled.setTextSize(2);
    oled.setCursor(0, 14);
    oled.printf("%lu", (unsigned long)dailySteps);
    oled.setTextSize(1);
    oled.print(" steps");

    oled.setCursor(0, 38);
    oled.print("Normal mode");

    oled.setCursor(0, 52);
    if (!wifiOk) {
      oled.print("Saved locally (NVS)");
    } else if (!serverOk) {
      oled.print("Server offline (NVS)");
    } else {
      oled.printf("IP:%s", WiFi.localIP().toString().c_str());
    }
  }

  oled.display();
  oledDirty = false;
}

static bool extractJsonString(const String& json, const char* key, char* out, size_t outSize) {
  String pattern = String("\"") + key + "\"";
  int idx = json.indexOf(pattern);
  if (idx < 0) return false;
  int colon = json.indexOf(':', idx + pattern.length());
  if (colon < 0) return false;

  int pos = colon + 1;
  while (pos < (int)json.length() && (json[pos] == ' ' || json[pos] == '\t')) pos++;
  if (pos >= (int)json.length() || json[pos] != '"') return false;

  int end = json.indexOf('"', pos + 1);
  if (end < 0) return false;

  String val = json.substring(pos + 1, end);
  strncpy(out, val.c_str(), outSize - 1);
  out[outSize - 1] = '\0';
  return true;
}

static bool openHttp(WiFiClient& client, HTTPClient& http, const char* url, uint16_t timeoutMs) {
  http.setReuse(false);
  http.setConnectTimeout(timeoutMs);
  http.setTimeout(timeoutMs);
  if (!http.begin(client, url)) return false;
  http.addHeader("Connection", "close");
  return true;
}

static void noteHttpResult(bool ok) {
  if (ok) {
    if (!backendOnline) {
      backendOnline = true;
      oledDirty = true;
      Serial.println("[NET] Backend online, resuming 2s sync.");
    }
    consecutiveHttpFails = 0;
    return;
  }

  if (consecutiveHttpFails < 255) consecutiveHttpFails++;

  if (backendOnline && consecutiveHttpFails >= OFFLINE_FAIL_THRESH) {
    backendOnline = false;
    oledDirty = true;
    Serial.println("[NET] Backend unreachable -> offline backoff (15s probe); steps keep counting.");
  }

  if (consecutiveHttpFails >= WIFI_RESET_FAIL_COUNT) {
    consecutiveHttpFails = 0;
    Serial.println("[WiFi] Resetting Wi-Fi link after repeated probe failures...");
    startWifiConnect(false);
    lastWifiRetryMs = millis();
  }
}

static void checkBackendHealth() {
  if (WiFi.status() != WL_CONNECTED) return;

  char url[128];
  snprintf(url, sizeof(url), "http://%s:%u/health", BACKEND_HOST, (unsigned)BACKEND_PORT);

  WiFiClient client;
  HTTPClient http;
  uint32_t t0 = millis();
  if (!openHttp(client, http, url, 1000)) return;

  int code = http.GET();
  uint32_t dt = millis() - t0;
  if (code == 200) {
    Serial.printf("Backend /health OK (%lums): %s\n", (unsigned long)dt, http.getString().c_str());
    noteHttpResult(true);
  } else {
    Serial.printf("WARN: Backend /health failed (%d, %lums) -> running offline\n", code, (unsigned long)dt);
    backendOnline = false;
    oledDirty = true;
  }
  http.end();
}

static bool postTelemetry(bool isAck) {
  if (WiFi.status() != WL_CONNECTED) return false;

  NetSnapshot snap;
  portENTER_CRITICAL(&stateMux);
  snap = netSnap;
  portEXIT_CRITICAL(&stateMux);

  char ts[32];
  formatIsoUtc(ts, sizeof(ts));
  eventCounter++;

  const char* exName = exerciseWireName(snap.workoutMode, snap.activeEx, snap.walkingNow);
  char payload[384];
  if (!snap.workoutMode) {
    snprintf(payload, sizeof(payload),
             "{\"deviceId\":\"%s\",\"mode\":\"normal\",\"exercise\":\"%s\","
             "\"confidenceScore\":null,\"steps\":%lu,\"timestamp\":\"%s\","
             "\"eventId\":\"%s-%llu\",\"protocolVersion\":\"v1\"}",
             DEVICE_ID, exName, (unsigned long)snap.dailySteps, ts,
             DEVICE_ID, (unsigned long long)eventCounter);
  } else {
    char conf[8];
    if (isAck) {
      snprintf(conf, sizeof(conf), "null");
    } else {
      int confPct = constrain((int)lroundf(snap.lastConf * 100.0f), 0, 100);
      snprintf(conf, sizeof(conf), "%d", confPct);
    }

    snprintf(payload, sizeof(payload),
             "{\"deviceId\":\"%s\",\"mode\":\"workout\",\"exercise\":\"%s\","
             "\"confidenceScore\":%s,\"steps\":%lu,\"squatReps\":%lu,\"jumpingJackReps\":%lu,"
             "\"repetitions\":%lu,\"timestamp\":\"%s\","
             "\"eventId\":\"%s-%llu\",\"protocolVersion\":\"v1\"}",
             DEVICE_ID, exName, conf, (unsigned long)snap.dailySteps,
             (unsigned long)snap.squatReps, (unsigned long)snap.jjReps,
             (unsigned long)(snap.squatReps + snap.jjReps),
             ts, DEVICE_ID, (unsigned long long)eventCounter);
  }

  char url[128];
  snprintf(url, sizeof(url), "http://%s:%u/api/telemetry", BACKEND_HOST, (unsigned)BACKEND_PORT);

  WiFiClient client;
  HTTPClient http;
  uint32_t t0 = millis();
  if (!openHttp(client, http, url, backendOnline ? 1500 : 500)) return false;
  http.addHeader("Content-Type", "application/json");

  int code = http.POST(payload);
  uint32_t dt = millis() - t0;
  String resp = (code > 0 && code != 201 && code != 200) ? http.getString() : "";
  http.end();

  bool ok = (code == 201 || code == 200);
  if (ok) {
    Serial.printf("POST /api/telemetry OK (%d, %lums)\n", code, (unsigned long)dt);
  } else {
    Serial.printf("POST /api/telemetry failed (%d, %lums, RSSI:%d): %s\n",
                  code, (unsigned long)dt, WiFi.RSSI(), resp.c_str());
  }
  noteHttpResult(ok);
  return ok;
}

static void pollDeviceStatus() {
  if (WiFi.status() != WL_CONNECTED) return;

  char url[160];
  snprintf(url, sizeof(url), "http://%s:%u/api/device-status?deviceId=%s",
           BACKEND_HOST, (unsigned)BACKEND_PORT, DEVICE_ID);

  WiFiClient client;
  HTTPClient http;
  uint32_t t0 = millis();
  if (!openHttp(client, http, url, backendOnline ? 1500 : 500)) return;

  int code = http.GET();
  uint32_t dt = millis() - t0;
  String body = (code == 200) ? http.getString() : "";
  http.end();

  if (code == 200) {
    noteHttpResult(true);

    char modeBuf[16] = "";
    if (!extractJsonString(body, "desiredMode", modeBuf, sizeof(modeBuf))) return;
    bool wantWorkout = (strcmp(modeBuf, "workout") == 0);

    portENTER_CRITICAL(&stateMux);
    if (wantWorkout != netSnap.workoutMode) {
      netSnap.cmdPending = true;
      netSnap.cmdWantWorkout = wantWorkout;
    }
    portEXIT_CRITICAL(&stateMux);
  } else {
    Serial.printf("GET /api/device-status failed (%d, %lums, IP:%s, RSSI:%d)\n",
                  code, (unsigned long)dt, WiFi.localIP().toString().c_str(), WiFi.RSSI());
    noteHttpResult(false);
  }
}

// Keep Wi-Fi and HTTP off loop() so hotspot stalls don't disturb 50 Hz IMU sampling.
static void networkTask(void*) {
  for (;;) {
    uint32_t nowMs = millis();
    bool wifiUp = (WiFi.status() == WL_CONNECTED);
    wifiOnlineFlag = wifiUp;

    if (wifiUp != wasWifiConnected) {
      wasWifiConnected = wifiUp;
      oledDirty = true;
      if (wifiUp) {
        WiFi.setTxPower(WIFI_POWER_8_5dBm);
        WiFi.setSleep(false);
        Serial.printf("WiFi connected! IP: %s | RSSI: %ddBm\n",
                      WiFi.localIP().toString().c_str(), WiFi.RSSI());
        if (!ntpConfigured) {
          configTime(0, 0, "pool.ntp.org", "time.nist.gov", "time.google.com");
          ntpConfigured = true;
        }
        checkBackendHealth();
      } else {
        backendOnline = false;
        Serial.println("WiFi disconnected -> continuing offline step tracking");
      }
    }

    if (!wifiUp && (nowMs - lastWifiRetryMs) >= WIFI_RETRY_MS) {
      lastWifiRetryMs = nowMs;
      startWifiConnect(false);
    }

    if (wifiUp) {
      bool sendAck = false;
      portENTER_CRITICAL(&stateMux);
      if (netSnap.ackPending) {
        netSnap.ackPending = false;
        sendAck = true;
      }
      portEXIT_CRITICAL(&stateMux);

      if (sendAck && backendOnline) {
        postTelemetry(true);
        lastTelemetryMs = millis();
      } else {
        uint32_t pollPeriod = backendOnline ? POLL_INTERVAL_MS : OFFLINE_PROBE_MS;
        if ((nowMs - lastPollMs) >= pollPeriod) {
          lastPollMs = nowMs;
          pollDeviceStatus();
        } else if (backendOnline && (nowMs - lastTelemetryMs) >= TELEMETRY_INTERVAL_MS) {
          lastTelemetryMs = nowMs;
          postTelemetry(false);
        }
      }
    }

    vTaskDelay(pdMS_TO_TICKS(50));
  }
}

static void updateStepCounter(float amag) {
  // Only drift the gravity baseline near rest so motion doesn't skew it.
  if (fabsf(amag - gravEst) < 1.5f) {
    gravEst = constrain(0.005f * amag + 0.995f * gravEst, 9.0f, 10.6f);
  }
  float dyn = amag - gravEst;
  stepDynFilt = 0.25f * dyn + 0.75f * stepDynFilt;

  if (stepDynFilt > stepCyclePeak) {
    stepCyclePeak = stepDynFilt;
  }

  uint32_t nowMs = millis();

  if (stepArmed && stepDynFilt >= STEP_HIGH_THRESH && (nowMs - lastStepMs) >= STEP_COOLDOWN_MS) {
    uint32_t dt = (lastStepMs == 0) ? 0 : (nowMs - lastStepMs);
    stepArmed = false;
    lastStepMs = nowMs;

    if (dt == 0 || dt > STEP_CADENCE_MAX_MS) {
      stepCandidateStreak = 1;
      prevStepDt = 0;
      Serial.printf("[STEP] cand 1/%u | peak:%.2f (gap:%lums)\n",
                    STEP_CONFIRM_COUNT, stepCyclePeak, (unsigned long)dt);
      stepCyclePeak = 0.0f;
      return;
    }

    if (prevStepDt > 0) {
      uint32_t jitter = (dt > prevStepDt) ? (dt - prevStepDt) : (prevStepDt - dt);
      if (jitter > STEP_JITTER_MAX_MS) {
        stepCandidateStreak = 1;
        prevStepDt = 0;
        Serial.printf("[STEP] reset (jitter:%lums) | peak:%.2f\n",
                      (unsigned long)jitter, stepCyclePeak);
        stepCyclePeak = 0.0f;
        return;
      }
    }

    prevStepDt = dt;
    if (stepCandidateStreak < 255) stepCandidateStreak++;

    if (stepCandidateStreak < STEP_CONFIRM_COUNT) {
      Serial.printf("[STEP] cand %u/%u | peak:%.2f dt:%lums\n",
                    stepCandidateStreak, STEP_CONFIRM_COUNT, stepCyclePeak, (unsigned long)dt);
    } else if (stepCandidateStreak == STEP_CONFIRM_COUNT) {
      dailySteps += STEP_CONFIRM_COUNT;
      nvsDirty = true;
      oledDirty = true;
      Serial.printf("[STEP] CONFIRMED! Total steps: %lu | peak:%.2f dt:%lums\n",
                    (unsigned long)dailySteps, stepCyclePeak, (unsigned long)dt);
    } else {
      dailySteps++;
      nvsDirty = true;
      oledDirty = true;
      Serial.printf("[STEP] +1 -> %lu | peak:%.2f dt:%lums\n",
                    (unsigned long)dailySteps, stepCyclePeak, (unsigned long)dt);
    }
    stepCyclePeak = 0.0f;
  } else if (!stepArmed && stepDynFilt <= STEP_LOW_THRESH) {
    stepArmed = true;
  }
}

static void updateRepCounter(float ax, float ay, float az, float gx, float gy, float gz) {
  float amag = sqrtf(ax * ax + ay * ay + az * az);
  float gmag = sqrtf(gx * gx + gy * gy + gz * gz);

  amagFilt = 0.25f * amag + 0.75f * amagFilt;
  gmagFilt = 0.25f * gmag + 0.75f * gmagFilt;

  float dynFilt = amagFilt - gravEst;
  if (dynFilt < dynMin) dynMin = dynFilt;
  if (dynFilt > dynMax) dynMax = dynFilt;
  if (gmag > peakGyro) peakGyro = gmag;

  if (!workoutMode || activeEx == EX_IDLE || activeEx == EX_WALKING) {
    updateStepCounter(amag);
  }
  if (!workoutMode) return;

  // Track descent before TinyML confirms so the first squat isn't dropped.
  uint32_t nowMs = millis();
  if (dynFilt <= SQUAT_TROUGH_DYN) {
    lastSquatTroughMs = nowMs;
  }

  if (activeEx == EX_IDLE || activeEx == EX_WALKING) return;

  if (activeEx == EX_SQUAT) {
    if (!repArmed && dynFilt <= SQUAT_TROUGH_DYN) {
      repArmed = true;
    } else if (repArmed && dynFilt >= SQUAT_PEAK_DYN && (nowMs - lastRepMs) >= SQUAT_COOLDOWN_MS) {
      if (gmagFilt > SQUAT_REP_MAX_GYRO) return;
      squatReps++;
      repArmed = false;
      lastRepMs = nowMs;
      oledDirty = true;
      Serial.printf("[REP] Squat #%lu (dyn:%.2f gyro:%.2f)\n", (unsigned long)squatReps, dynFilt, gmagFilt);
    }
  } else if (activeEx == EX_JUMPING_JACK) {
    if (repArmed && dynFilt >= JJ_HIGH_DYN && (nowMs - lastRepMs) >= JJ_COOLDOWN_MS) {
      jjReps++;
      repArmed = false;
      lastRepMs = nowMs;
      oledDirty = true;
      Serial.printf("[REP] JJack #%lu (dyn:%.2f)\n", (unsigned long)jjReps, dynFilt);
    } else if (!repArmed && dynFilt <= JJ_LOW_DYN) {
      repArmed = true;
    }
  }
}

static void runInference() {
  signal_t signal;
  if (numpy::signal_from_buffer(features, EI_CLASSIFIER_DSP_INPUT_FRAME_SIZE, &signal) != 0) return;

  ei_impulse_result_t result = { 0 };
  if (run_classifier(&signal, &result, false) != EI_IMPULSE_OK) return;

  const char* bestLabel = "idle";
  float bestScore = 0.0f;
  for (size_t ix = 0; ix < EI_CLASSIFIER_LABEL_COUNT; ix++) {
    smoothScores[ix] = 0.60f * result.classification[ix].value + 0.40f * smoothScores[ix];
    if (smoothScores[ix] > bestScore) {
      bestScore = smoothScores[ix];
      bestLabel = result.classification[ix].label;
    }
  }

  Exercise predicted = labelToExercise(bestLabel);
  if (predicted == EX_SQUAT && peakGyro > SQUAT_CLASS_MAX_GYRO) {
    predicted = (activeEx == EX_JUMPING_JACK) ? EX_JUMPING_JACK : EX_IDLE;
  }

  bool directSwitch = (activeEx != EX_IDLE && predicted != EX_IDLE && predicted != activeEx);
  float reqConf = directSwitch ? SWITCH_CONF_THRESHOLD : CONF_THRESHOLD;
  uint8_t reqStreak = directSwitch ? SWITCH_CONFIRM_WINDOWS : CONFIRM_WINDOWS;

  if (bestScore >= reqConf) {
    if (predicted == candidateEx) {
      if (candidateStreak < 255) candidateStreak++;
    } else {
      candidateEx = predicted;
      candidateStreak = 1;
    }

    if (candidateStreak >= reqStreak && activeEx != candidateEx) {
      activeEx = candidateEx;
      uint32_t nowMs = millis();
      if (activeEx == EX_JUMPING_JACK) {
        repArmed = true;
      } else if (activeEx == EX_SQUAT) {
        repArmed = (lastSquatTroughMs != 0 && (nowMs - lastSquatTroughMs) <= 1500);
      } else {
        repArmed = false;
      }
      oledDirty = true;
    }
    lastConf = bestScore;
  } else {
    candidateStreak = 0;
  }

  Serial.printf("Mode:%-7s | State:%-9s | Raw:%-12s (%.2f) | Squat:%lu JJ:%lu | Steps:%lu | dyn:[%.2f..%.2f] peakGyro:%.2f\n",
                workoutMode ? "WORKOUT" : "NORMAL",
                currentExerciseTitle(), bestLabel, bestScore,
                (unsigned long)squatReps, (unsigned long)jjReps, (unsigned long)dailySteps,
                dynMin, dynMax, peakGyro);
  dynMin = 0.0f;
  dynMax = 0.0f;
  peakGyro = 0.0f;
}

static void handleSerialDebugCommands() {
  static String line;
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n' || c == '\r') {
      line.trim();
      line.toLowerCase();
      if (line == "clear") {
        clearSteps();
        Serial.println("Cleared local daily steps in NVS.");
      } else if (line == "stats") {
        Serial.printf("mode=%s exercise=%s steps=%lu squat=%lu jj=%lu grav=%.3f\n",
                      workoutMode ? "workout" : "normal",
                      exerciseWireName(workoutMode, activeEx, isWalkingNow()),
                      (unsigned long)dailySteps,
                      (unsigned long)squatReps,
                      (unsigned long)jjReps,
                      gravEst);
      }
      line = "";
    } else if (line.length() < 32) {
      line += c;
    }
  }
}

static void startWifiConnect(bool blockingReset) {
  WiFi.disconnect(blockingReset);
  if (blockingReset) delay(100);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(false);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  // AirM2M ESP32-C3 drops hotspot links unless TX power and sleep are set after begin().
  WiFi.setTxPower(WIFI_POWER_8_5dBm);
  WiFi.setSleep(false);
}

static void initWifiAndNtp() {
  WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t info) {
    Serial.printf("\n[WiFi] Disconnected, reason=%d\n", info.wifi_sta_disconnected.reason);
  }, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);

  showStatus("Connecting...", WIFI_SSID);
  Serial.printf("Connecting to hotspot: %s\n", WIFI_SSID);
  startWifiConnect(true);

  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 10000) {
    delay(300);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    wasWifiConnected = true;
    wifiOnlineFlag = true;
    WiFi.setTxPower(WIFI_POWER_8_5dBm);
    WiFi.setSleep(false);
    Serial.printf("WiFi connected! IP: %s | GW: %s | RSSI: %ddBm\n",
                  WiFi.localIP().toString().c_str(),
                  WiFi.gatewayIP().toString().c_str(),
                  WiFi.RSSI());
    showStatus("Syncing NTP...", WiFi.localIP().toString().c_str());

    configTime(0, 0, "pool.ntp.org", "time.nist.gov", "time.google.com");
    ntpConfigured = true;

    uint32_t ntpStart = millis();
    while (time(nullptr) < MIN_VALID_EPOCH && millis() - ntpStart < 4000) {
      delay(200);
    }
    time_t now = time(nullptr);
    eventCounter = (now >= MIN_VALID_EPOCH) ? ((uint64_t)now * 1000ULL) : (uint64_t)esp_random();
    Serial.printf("UTC epoch: %ld | Base eventId: %llu\n", (long)now, (unsigned long long)eventCounter);
  } else {
    eventCounter = (uint64_t)esp_random();
    Serial.println("Offline mode: counting steps locally (will retry Wi-Fi in background).");
  }
}

static void applyPendingCommand() {
  bool pending = false;
  bool wantWorkout = false;

  portENTER_CRITICAL(&stateMux);
  if (netSnap.cmdPending) {
    pending = true;
    wantWorkout = netSnap.cmdWantWorkout;
    netSnap.cmdPending = false;
  }
  portEXIT_CRITICAL(&stateMux);

  if (!pending) return;

  if (wantWorkout && !workoutMode) {
    workoutMode = true;
    squatReps = 0;
    jjReps = 0;
    activeEx = EX_IDLE;
    candidateEx = EX_IDLE;
    candidateStreak = 0;
    memset(smoothScores, 0, sizeof(smoothScores));
    lastConf = 0.0f;
    repArmed = false;
    lastSquatTroughMs = 0;
    stepCandidateStreak = 0;
    prevStepDt = 0;
    wasWalking = false;
    oledDirty = true;
    Serial.println("CMD: Entering WORKOUT (TinyML auto-detect)");
  } else if (!wantWorkout && workoutMode) {
    workoutMode = false;
    activeEx = EX_IDLE;
    repArmed = false;
    stepArmed = true;
    stepCandidateStreak = 0;
    prevStepDt = 0;
    wasWalking = false;
    oledDirty = true;
    Serial.printf("CMD: Returning to NORMAL (steps=%lu)\n", (unsigned long)dailySteps);
  }

  syncNetSnapshot(isWalkingNow(), true);
}

void setup() {
  Serial.begin(115200);
  uint32_t t = millis();
  while (!Serial && millis() - t < 3000) delay(10);

  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(400000);

  if (!oled.begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
    while (true) {
      Serial.println("ERROR: OLED tidak ditemukan");
      delay(1000);
    }
  }
  oled.setTextColor(SSD1306_WHITE);

  if (!initImu()) {
    showStatus("IMU init", "failed");
    while (true) {
      Serial.println("ERROR: IMU init gagal");
      delay(1000);
    }
  }
  calibrateGravity();

  if (EI_CLASSIFIER_RAW_SAMPLES_PER_FRAME != AXES_PER_SAMPLE) {
    showStatus("Model axis", "mismatch!");
    while (true) {
      Serial.println("ERROR: EI_CLASSIFIER_RAW_SAMPLES_PER_FRAME != 6");
      delay(1000);
    }
  }

  loadStepsFromNvs();
  initWifiAndNtp();
  checkDayRollover();

  portENTER_CRITICAL(&stateMux);
  netSnap.dailySteps = dailySteps;
  portEXIT_CRITICAL(&stateMux);

  if (WiFi.status() == WL_CONNECTED) {
    checkBackendHealth();
    if (backendOnline) {
      postTelemetry(true);
    }
  }

  uint32_t now = millis();
  lastPollMs = now;
  lastTelemetryMs = (now >= 1000) ? (now - 1000) : 0;
  lastNvsSaveMs = now;
  lastDayCheckMs = now;

  xTaskCreate(networkTask, "netTask", 8192, nullptr, 1, nullptr);

  oledDirty = true;
  nextSample = micros();
}

void loop() {
  uint32_t nowMs = millis();

  handleSerialDebugCommands();
  applyPendingCommand();

  if ((nowMs - lastDayCheckMs) >= 10000) {
    lastDayCheckMs = nowMs;
    checkDayRollover();
  }

  if (nvsDirty && (nowMs - lastNvsSaveMs) >= NVS_SAVE_INTERVAL_MS) {
    saveStepsToNvs();
  }

  if ((int32_t)(micros() - nextSample) < 0) return;
  nextSample += SAMPLE_US;

  uint8_t b[14];
  if (!readRegs(REG_ACCEL_XOUT_H, b, 14)) return;

  float ax = readBe16(b) * ACCEL_SCALE;
  float ay = readBe16(b + 2) * ACCEL_SCALE;
  float az = readBe16(b + 4) * ACCEL_SCALE;
  float gx = readBe16(b + 8) * GYRO_SCALE;
  float gy = readBe16(b + 10) * GYRO_SCALE;
  float gz = readBe16(b + 12) * GYRO_SCALE;

  memmove(features,
          features + AXES_PER_SAMPLE,
          (EI_CLASSIFIER_DSP_INPUT_FRAME_SIZE - AXES_PER_SAMPLE) * sizeof(float));

  size_t base = EI_CLASSIFIER_DSP_INPUT_FRAME_SIZE - AXES_PER_SAMPLE;
  features[base + 0] = ax;
  features[base + 1] = ay;
  features[base + 2] = az;
  features[base + 3] = gx;
  features[base + 4] = gy;
  features[base + 5] = gz;

  updateRepCounter(ax, ay, az, gx, gy, gz);

  if (samplesCollected < EI_CLASSIFIER_RAW_SAMPLE_COUNT) {
    samplesCollected++;
  } else if (workoutMode) {
    samplesSinceInfer++;
    if (samplesSinceInfer >= INFER_STRIDE_SAMPLES) {
      samplesSinceInfer = 0;
      runInference();
    }
  }

  bool walkingNow = isWalkingNow();
  if (walkingNow != wasWalking) {
    wasWalking = walkingNow;
    oledDirty = true;
  }

  syncNetSnapshot(walkingNow);

  if (oledDirty) {
    renderOled();
  }

  if ((int32_t)(micros() - nextSample) > (int32_t)SAMPLE_US) {
    nextSample = micros() + SAMPLE_US;
  }
}
