// ============== QUICK CONFIG (EDIT THESE) ==============
#define WIFI_SSID    "SSID"              // Hotspot SSID
#define WIFI_PASS    "PASS"   // If password has '\', use R"pw(your_pass)pw"
#define BACKEND_HOST "10.144.139.64"           // Friend's laptop IP on the hotspot
#define BACKEND_PORT 3000
#define DEVICE_ID    "esp32-001"
// =======================================================

#include <Arduino.h>
#include <SaveTheEarth-project-1_inferencing.h>
#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <Preferences.h>
#include <Adafruit_SSD1306.h>
#include <time.h>
#include <math.h>
#include <string.h>

// ---------------- Network & Offline Timing ----------------
const uint32_t POLL_INTERVAL_MS      = 2000;   // GET /api/device-status every 2s when server is online
const uint32_t TELEMETRY_INTERVAL_MS = 2000;   // POST /api/telemetry every 2s when server is online
const uint32_t OFFLINE_PROBE_MS      = 15000;  // Slow probe every 15s if server is down (keeps 50 Hz IMU smooth)
const uint32_t WIFI_RETRY_MS         = 20000;  // Retry hotspot every 20s when offline
const uint32_t NVS_SAVE_INTERVAL_MS  = 15000;  // Persist daily counters to flash every 15s if changed
const uint8_t  OFFLINE_FAIL_THRESH   = 2;      // Enter server-offline backoff after 2 failed calls
const uint8_t  WIFI_RESET_FAIL_COUNT = 6;      // Gently reset Wi-Fi link after repeated failed probes

// ---------------- Hardware Config ----------------
#define SDA_PIN 3
#define SCL_PIN 4
#define IMU_ADDR 0x68

#define REG_PWR_MGMT_1   0x6B
#define REG_CONFIG       0x1A
#define REG_GYRO_CONFIG  0x1B
#define REG_ACCEL_CONFIG 0x1C
#define REG_ACCEL_XOUT_H 0x3B

// Scaling: accel +-8 g (4096 LSB/g -> m/s^2), gyro +-500 dps (65.5 LSB/dps -> rad/s)
const float ACCEL_SCALE = 9.80665f / 4096.0f;
const float GYRO_SCALE  = 0.0174533f / 65.5f;

// Timing & sliding window
const uint32_t SAMPLE_US            = 20000;  // 50 Hz
const uint16_t AXES_PER_SAMPLE      = 6;      // ax, ay, az, gx, gy, gz
const uint16_t INFER_STRIDE_SAMPLES = 25;     // Run inference every 500 ms

// Classifier smoothing & anti-flip guards
const float   CONF_THRESHOLD         = 0.70f;
const uint8_t CONFIRM_WINDOWS        = 2;
const float   SWITCH_CONF_THRESHOLD  = 0.85f;
const uint8_t SWITCH_CONFIRM_WINDOWS = 4;
const float   SQUAT_MAX_GYRO         = 4.0f;

// Rep detector thresholds (filtered accel magnitude in m/s^2)
const float    SQUAT_HIGH_THRESH = 11.8f;
const float    SQUAT_LOW_THRESH  = 10.3f;
const uint32_t SQUAT_COOLDOWN_MS = 700;

const float    JJ_HIGH_THRESH    = 14.5f;
const float    JJ_LOW_THRESH     = 11.0f;
const uint32_t JJ_COOLDOWN_MS    = 450;

// Step detector thresholds (dynamic accel above gravity in m/s^2, tuned for wrist & hand-held walking/running)
const float    STEP_HIGH_THRESH    = 1.15f;   // Detects normal walking on wrist or held in hand
const float    STEP_LOW_THRESH     = 0.35f;   // Re-arm threshold between steps
const uint32_t STEP_COOLDOWN_MS    = 280;     // Fastest running cadence (~3.5 steps/s)
const uint32_t STEP_CADENCE_MAX_MS = 1500;    // Allows full stride even if one opposite-foot peak is soft
const uint32_t STEP_JITTER_MAX_MS  = 450;     // Tolerates left/right foot asymmetry while rejecting random bumps
const uint8_t  STEP_CONFIRM_COUNT  = 4;       // Require 4 rhythmic peaks (~2s) before committing

enum Exercise : uint8_t {
  EX_IDLE = 0,
  EX_JUMPING_JACK,
  EX_SQUAT
};

// Stored locally on ESP32 until end-of-day sync
static const uint8_t MAX_DAILY_SESSIONS = 10;
struct SessionRecord {
  uint8_t  exercise;
  uint32_t reps;
  uint32_t startEpoch;
  uint32_t endEpoch;
};

Adafruit_SSD1306 oled(128, 64, &Wire, -1);
WebServer        localServer(80);
Preferences      prefs;

static float features[EI_CLASSIFIER_DSP_INPUT_FRAME_SIZE];
static uint16_t samplesCollected  = 0;
static uint16_t samplesSinceInfer = 0;
static uint32_t nextSample        = 0;

static float    smoothScores[EI_CLASSIFIER_LABEL_COUNT] = { 0.0f };
static Exercise activeEx        = EX_IDLE;
static Exercise candidateEx     = EX_IDLE;
static uint8_t  candidateStreak = 0;
static float    lastConf        = 0.0f;

static float    amagFilt    = 9.81f;
static float    gmagFilt    = 0.0f;
static float    peakMag     = 0.0f;
static float    peakGyro    = 0.0f;
static bool     repArmed    = false;
static uint32_t lastRepMs   = 0;
static uint32_t squatReps   = 0;
static uint32_t jjReps      = 0;
static bool     oledDirty   = true;

// Step counter state (used in default REST / NORMAL mode)
static float    gravEst             = 9.81f;
static float    stepDynFilt         = 0.0f;
static float    stepCyclePeak       = 0.0f;
static bool     stepArmed           = true;
static uint32_t lastStepMs          = 0;
static uint32_t prevStepDt          = 0;
static uint8_t  stepCandidateStreak = 0;

// Persistent daily activity log (saved in NVS flash)
static uint32_t      dailySteps        = 0;
static uint32_t      dailySquatReps    = 0;
static uint32_t      dailyJjReps       = 0;
static uint8_t       sessionCount      = 0;
static SessionRecord dailySessions[MAX_DAILY_SESSIONS];
static uint32_t      workoutStartEpoch = 0;
static bool          nvsDirty          = false;
static uint32_t      lastNvsSaveMs     = 0;
static uint32_t      syncBannerUntilMs = 0;
static bool          lastSyncOk        = false;

// Backend & network state
static bool     workoutMode          = false;
static char     desiredExStr[24]     = "";
static uint64_t eventCounter         = 0;
static bool     ntpConfigured        = false;
static bool     wasWifiConnected     = false;
static bool     backendOnline        = false;
static uint32_t lastPollMs           = 0;
static uint32_t lastTelemetryMs      = 0;
static uint32_t lastWifiRetryMs      = 0;
static uint8_t  consecutiveHttpFails = 0;
static bool     syncRequestedFlag    = false;

// Static JSON buffer for end-of-day sync (kept off stack)
static char syncPayload[1600];

static void startWifiConnect(bool blockingReset);
static bool syncDailyLogToServer(bool clearOnSuccess);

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
  writeReg(REG_CONFIG, 0x04);        // ~21 Hz LPF
  writeReg(REG_GYRO_CONFIG, 0x08);   // +-500 dps
  writeReg(REG_ACCEL_CONFIG, 0x10);  // +-8 g
  return true;
}

static Exercise labelToExercise(const char* label) {
  if (strcmp(label, "jumping_jack") == 0) return EX_JUMPING_JACK;
  if (strcmp(label, "squat") == 0)        return EX_SQUAT;
  return EX_IDLE;
}

// Wire names required by packages/contracts/src/telemetry.ts
static const char* exerciseWireName(Exercise ex) {
  switch (ex) {
    case EX_JUMPING_JACK: return "jumping-jack";
    case EX_SQUAT:        return "squat";
    default:              return "rest";
  }
}

static const char* exerciseTitle(Exercise ex) {
  switch (ex) {
    case EX_JUMPING_JACK: return "JUMP JACK";
    case EX_SQUAT:        return "SQUAT";
    default:              return "REST";
  }
}

static void formatIsoUtcFromEpoch(time_t epoch, char* buf, size_t len) {
  struct tm utc;
  gmtime_r(&epoch, &utc);
  snprintf(buf, len, "%04d-%02d-%02dT%02d:%02d:%02dZ",
           utc.tm_year + 1900, utc.tm_mon + 1, utc.tm_mday,
           utc.tm_hour, utc.tm_min, utc.tm_sec);
}

static void formatIsoUtc(char* buf, size_t len) {
  formatIsoUtcFromEpoch(time(nullptr), buf, len);
}

// ---------------- NVS Persistent Daily Storage ----------------
static void loadDailyLogFromNvs() {
  prefs.begin("gerakin", true);
  dailySteps     = prefs.getUInt("steps", 0);
  dailySquatReps = prefs.getUInt("sqTotal", 0);
  dailyJjReps    = prefs.getUInt("jjTotal", 0);
  sessionCount   = prefs.getUChar("sessCnt", 0);
  if (sessionCount > MAX_DAILY_SESSIONS) sessionCount = MAX_DAILY_SESSIONS;
  if (sessionCount > 0) {
    size_t expected = sessionCount * sizeof(SessionRecord);
    if (prefs.getBytes("sessions", dailySessions, expected) != expected) {
      sessionCount = 0;
    }
  }
  prefs.end();

  Serial.printf("NVS loaded: steps=%lu, squats=%lu, jj=%lu, sessions=%u\n",
                (unsigned long)dailySteps, (unsigned long)dailySquatReps,
                (unsigned long)dailyJjReps, sessionCount);
}

static void saveDailyLogToNvs() {
  prefs.begin("gerakin", false);
  prefs.putUInt("steps", dailySteps);
  prefs.putUInt("sqTotal", dailySquatReps);
  prefs.putUInt("jjTotal", dailyJjReps);
  prefs.putUChar("sessCnt", sessionCount);
  if (sessionCount > 0) {
    prefs.putBytes("sessions", dailySessions, sessionCount * sizeof(SessionRecord));
  }
  prefs.end();
  nvsDirty      = false;
  lastNvsSaveMs = millis();
}

static void clearDailyLog() {
  dailySteps          = 0;
  dailySquatReps      = 0;
  dailyJjReps         = 0;
  sessionCount        = 0;
  stepCandidateStreak = 0;
  prevStepDt          = 0;
  lastStepMs          = 0;
  saveDailyLogToNvs();
  oledDirty = true;
}

static void appendSessionRecord(Exercise ex, uint32_t reps, uint32_t startEp, uint32_t endEp) {
  if (reps == 0) return;
  if (sessionCount >= MAX_DAILY_SESSIONS) {
    memmove(&dailySessions[0], &dailySessions[1], (MAX_DAILY_SESSIONS - 1) * sizeof(SessionRecord));
    sessionCount = MAX_DAILY_SESSIONS - 1;
  }
  dailySessions[sessionCount++] = { (uint8_t)ex, reps, startEp, endEp };
  nvsDirty = true;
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
  oled.clearDisplay();

  if (workoutMode) {
    oled.setTextSize(1);
    oled.setCursor(0, 0);
    oled.printf("WORKOUT %s %3d%%", WiFi.status() == WL_CONNECTED ? "W" : "!", (int)(lastConf * 100.0f));

    oled.setTextSize(2);
    oled.setCursor(0, 14);
    oled.print(exerciseTitle(activeEx));

    oled.setTextSize(1);
    oled.setCursor(0, 38);
    oled.printf("Squat reps : %lu", (unsigned long)squatReps);
    oled.setCursor(0, 50);
    oled.printf("JJack reps : %lu", (unsigned long)jjReps);
  } else {
    // Default REST / NORMAL mode: works fully offline
    oled.setTextSize(1);
    oled.setCursor(0, 0);
    oled.printf("REST    %s", WiFi.status() == WL_CONNECTED ? "WiFi OK" : "Offline");

    oled.setTextSize(2);
    oled.setCursor(0, 14);
    oled.printf("%lu", (unsigned long)dailySteps);
    oled.setTextSize(1);
    oled.print(" steps");

    oled.setCursor(0, 38);
    oled.printf("Day Sq:%lu JJ:%lu", (unsigned long)dailySquatReps, (unsigned long)dailyJjReps);

    oled.setCursor(0, 52);
    if (millis() < syncBannerUntilMs) {
      oled.print(lastSyncOk ? "Synced to server!" : "Sync failed!");
    } else if (WiFi.status() != WL_CONNECTED) {
      oled.print("Saved locally (NVS)");
    } else if (!backendOnline) {
      oled.print("Server offline (NVS)");
    } else {
      oled.printf("IP:%s", WiFi.localIP().toString().c_str());
    }
  }

  oled.display();
  oledDirty = false;
}

// Lightweight JSON extractors (avoids external JSON dependency)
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

static bool extractJsonBool(const String& json, const char* key, bool* out) {
  String pattern = String("\"") + key + "\"";
  int idx = json.indexOf(pattern);
  if (idx < 0) return false;
  int colon = json.indexOf(':', idx + pattern.length());
  if (colon < 0) return false;

  int pos = colon + 1;
  while (pos < (int)json.length() && (json[pos] == ' ' || json[pos] == '\t')) pos++;
  if (json.startsWith("true", pos)) {
    *out = true;
    return true;
  }
  if (json.startsWith("false", pos)) {
    *out = false;
    return true;
  }
  return false;
}

static void noteHttpResult(bool ok) {
  if (ok) {
    if (!backendOnline) {
      backendOnline = true;
      oledDirty     = true;
      Serial.println("[NET] Backend online, resuming 2s sync.");
    }
    consecutiveHttpFails = 0;
  } else {
    if (consecutiveHttpFails < 255) consecutiveHttpFails++;

    if (backendOnline && consecutiveHttpFails >= OFFLINE_FAIL_THRESH) {
      backendOnline = false;
      oledDirty     = true;
      Serial.println("[NET] Backend unreachable -> offline backoff (15s probe); steps keep counting.");
    }

    if (consecutiveHttpFails >= WIFI_RESET_FAIL_COUNT) {
      consecutiveHttpFails = 0;
      Serial.println("[WiFi] Resetting Wi-Fi link after repeated probe failures...");
      startWifiConnect(false);
      lastWifiRetryMs = millis();
    }
  }
}

static void checkBackendHealth() {
  if (WiFi.status() != WL_CONNECTED) return;

  char url[128];
  snprintf(url, sizeof(url), "http://%s:%u/health", BACKEND_HOST, (unsigned)BACKEND_PORT);

  WiFiClient client;
  HTTPClient http;
  http.setReuse(false);
  http.setConnectTimeout(1000);
  http.setTimeout(1000);

  uint32_t t0 = millis();
  if (!http.begin(client, url)) return;
  http.addHeader("Connection", "close");

  int code = http.GET();
  uint32_t dt = millis() - t0;
  if (code == 200) {
    Serial.printf("Backend /health OK (%lums): %s\n", (unsigned long)dt, http.getString().c_str());
    noteHttpResult(true);
  } else {
    Serial.printf("WARN: Backend /health failed (%d, %lums) -> running offline\n", code, (unsigned long)dt);
    backendOnline = false;
    oledDirty     = true;
  }
  http.end();
}

static bool postTelemetry(bool isWorkout, const char* exerciseName, int confidencePct) {
  if (WiFi.status() != WL_CONNECTED) return false;

  char ts[32];
  formatIsoUtc(ts, sizeof(ts));
  eventCounter++;

  char payload[280];
  if (!isWorkout) {
    snprintf(payload, sizeof(payload),
             "{\"deviceId\":\"%s\",\"mode\":\"normal\",\"exercise\":null,"
             "\"confidenceScore\":null,\"timestamp\":\"%s\","
             "\"eventId\":\"%s-%llu\",\"protocolVersion\":\"v1\"}",
             DEVICE_ID, ts, DEVICE_ID, (unsigned long long)eventCounter);
  } else if (confidencePct < 0) {
    snprintf(payload, sizeof(payload),
             "{\"deviceId\":\"%s\",\"mode\":\"workout\",\"exercise\":\"%s\","
             "\"confidenceScore\":null,\"timestamp\":\"%s\","
             "\"eventId\":\"%s-%llu\",\"protocolVersion\":\"v1\"}",
             DEVICE_ID, exerciseName, ts, DEVICE_ID, (unsigned long long)eventCounter);
  } else {
    snprintf(payload, sizeof(payload),
             "{\"deviceId\":\"%s\",\"mode\":\"workout\",\"exercise\":\"%s\","
             "\"confidenceScore\":%d,\"timestamp\":\"%s\","
             "\"eventId\":\"%s-%llu\",\"protocolVersion\":\"v1\"}",
             DEVICE_ID, exerciseName, confidencePct, ts, DEVICE_ID, (unsigned long long)eventCounter);
  }

  char url[128];
  snprintf(url, sizeof(url), "http://%s:%u/api/telemetry", BACKEND_HOST, (unsigned)BACKEND_PORT);

  WiFiClient client;
  HTTPClient http;
  http.setReuse(false);
  http.setConnectTimeout(backendOnline ? 1500 : 500);
  http.setTimeout(backendOnline ? 1500 : 500);

  uint32_t t0 = millis();
  if (!http.begin(client, url)) return false;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Connection", "close");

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

static size_t buildDailyLogJson(char* buf, size_t bufSize) {
  char ts[32];
  formatIsoUtc(ts, sizeof(ts));

  int pos = snprintf(buf, bufSize,
                     "{\"deviceId\":\"%s\",\"timestamp\":\"%s\","
                     "\"totalSteps\":%lu,\"totalSquatReps\":%lu,\"totalJumpingJackReps\":%lu,"
                     "\"sessions\":[",
                     DEVICE_ID, ts,
                     (unsigned long)dailySteps,
                     (unsigned long)dailySquatReps,
                     (unsigned long)dailyJjReps);

  for (uint8_t i = 0; i < sessionCount && pos > 0 && (size_t)pos < bufSize - 120; i++) {
    char sStart[32], sEnd[32];
    formatIsoUtcFromEpoch((time_t)dailySessions[i].startEpoch, sStart, sizeof(sStart));
    formatIsoUtcFromEpoch((time_t)dailySessions[i].endEpoch, sEnd, sizeof(sEnd));

    pos += snprintf(buf + pos, bufSize - pos,
                    "%s{\"exercise\":\"%s\",\"repetitions\":%lu,\"startTime\":\"%s\",\"endTime\":\"%s\"}",
                    (i > 0) ? "," : "",
                    exerciseWireName((Exercise)dailySessions[i].exercise),
                    (unsigned long)dailySessions[i].reps,
                    sStart, sEnd);
  }

  if (pos > 0 && (size_t)pos < bufSize - 32) {
    pos += snprintf(buf + pos, bufSize - pos, "],\"protocolVersion\":\"v1\"}");
  }
  return (pos > 0) ? (size_t)pos : 0;
}

// End-of-day sync: sends all locally stored steps & workouts to laptop backend
static bool syncDailyLogToServer(bool clearOnSuccess) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("SYNC failed: Wi-Fi not connected");
    lastSyncOk        = false;
    syncBannerUntilMs = millis() + 3000;
    oledDirty         = true;
    return false;
  }

  buildDailyLogJson(syncPayload, sizeof(syncPayload));

  char url[128];
  snprintf(url, sizeof(url), "http://%s:%u/api/daily-log", BACKEND_HOST, (unsigned)BACKEND_PORT);

  WiFiClient client;
  HTTPClient http;
  http.setReuse(false);
  http.setConnectTimeout(2500);
  http.setTimeout(3000);

  if (!http.begin(client, url)) return false;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Connection", "close");

  int code = http.POST(syncPayload);
  String resp = http.getString();
  http.end();

  bool ok = (code == 200 || code == 201);
  if (ok) {
    Serial.printf("SYNC /api/daily-log OK (%d): %s\n", code, syncPayload);
    if (clearOnSuccess) {
      clearDailyLog();
    }
  } else {
    Serial.printf("SYNC /api/daily-log failed (%d): %s\n", code, resp.c_str());
  }

  lastSyncOk        = ok;
  syncBannerUntilMs = millis() + 3000;
  oledDirty         = true;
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
  http.setReuse(false);
  http.setConnectTimeout(backendOnline ? 1500 : 500);
  http.setTimeout(backendOnline ? 1500 : 500);

  uint32_t t0 = millis();
  if (!http.begin(client, url)) return;
  http.addHeader("Connection", "close");

  int code = http.GET();
  uint32_t dt = millis() - t0;
  String body = (code == 200) ? http.getString() : "";
  http.end();

  if (code == 200) {
    noteHttpResult(true);

    bool wantSync = false;
    if (extractJsonBool(body, "syncRequested", &wantSync) && wantSync) {
      syncRequestedFlag = true;
    }

    char modeBuf[16] = "";
    char exBuf[24]   = "";
    bool hasMode = extractJsonString(body, "desiredMode", modeBuf, sizeof(modeBuf));
    bool hasEx   = extractJsonString(body, "desiredExercise", exBuf, sizeof(exBuf));

    if (hasMode) {
      bool wantWorkout = (strcmp(modeBuf, "workout") == 0);
      bool exChanged   = hasEx && (strcmp(exBuf, desiredExStr) != 0);

      if (wantWorkout && (!workoutMode || exChanged)) {
        if (workoutMode && (squatReps > 0 || jjReps > 0)) {
          uint32_t endEp = (uint32_t)time(nullptr);
          dailySquatReps += squatReps;
          dailyJjReps    += jjReps;
          appendSessionRecord(EX_SQUAT, squatReps, workoutStartEpoch, endEp);
          appendSessionRecord(EX_JUMPING_JACK, jjReps, workoutStartEpoch, endEp);
          saveDailyLogToNvs();
        }

        workoutMode       = true;
        workoutStartEpoch = (uint32_t)time(nullptr);
        strncpy(desiredExStr, hasEx ? exBuf : "rest", sizeof(desiredExStr) - 1);
        desiredExStr[sizeof(desiredExStr) - 1] = '\0';

        squatReps           = 0;
        jjReps              = 0;
        activeEx            = EX_IDLE;
        candidateEx         = EX_IDLE;
        candidateStreak     = 0;
        repArmed            = false;
        stepCandidateStreak = 0;
        prevStepDt          = 0;
        oledDirty           = true;

        Serial.printf("CMD: Entering WORKOUT (%s)\n", desiredExStr);
        postTelemetry(true, desiredExStr, -1);
        lastTelemetryMs = millis();
      } else if (!wantWorkout && workoutMode) {
        uint32_t endEp = (uint32_t)time(nullptr);
        dailySquatReps += squatReps;
        dailyJjReps    += jjReps;
        appendSessionRecord(EX_SQUAT, squatReps, workoutStartEpoch, endEp);
        appendSessionRecord(EX_JUMPING_JACK, jjReps, workoutStartEpoch, endEp);
        saveDailyLogToNvs();

        workoutMode         = false;
        desiredExStr[0]     = '\0';
        activeEx            = EX_IDLE;
        repArmed            = false;
        stepArmed           = true;
        stepCandidateStreak = 0;
        prevStepDt          = 0;
        oledDirty           = true;

        Serial.printf("CMD: Returning to NORMAL (Saved day totals: steps=%lu, sq=%lu, jj=%lu)\n",
                      (unsigned long)dailySteps, (unsigned long)dailySquatReps, (unsigned long)dailyJjReps);
        postTelemetry(false, nullptr, -1);
        lastTelemetryMs = millis();
      }
    }
  } else {
    Serial.printf("GET /api/device-status failed (%d, %lums, IP:%s, RSSI:%d)\n",
                  code, (unsigned long)dt, WiFi.localIP().toString().c_str(), WiFi.RSSI());
    noteHttpResult(false);
  }
}

// ---------------- Local HTTP Endpoints for Direct Smartphone Sync ----------------
static void sendCorsHeaders() {
  localServer.sendHeader("Access-Control-Allow-Origin", "*");
  localServer.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  localServer.sendHeader("Access-Control-Allow-Headers", "Content-Type");
}

static void setupLocalSyncServer() {
  localServer.on("/sync", HTTP_OPTIONS, []() {
    sendCorsHeaders();
    localServer.send(204);
  });

  auto handleSync = []() {
    sendCorsHeaders();
    bool keep = (localServer.hasArg("keep") && localServer.arg("keep") == "1");
    buildDailyLogJson(syncPayload, sizeof(syncPayload));
    bool ok = syncDailyLogToServer(!keep);
    if (ok) {
      localServer.send(200, "application/json", syncPayload);
    } else {
      localServer.send(502, "application/json",
                       "{\"ok\":false,\"error\":\"Failed to reach laptop backend /api/daily-log\"}");
    }
  };
  localServer.on("/sync", HTTP_POST, handleSync);
  localServer.on("/sync", HTTP_GET, handleSync);

  localServer.on("/stats", HTTP_GET, []() {
    sendCorsHeaders();
    buildDailyLogJson(syncPayload, sizeof(syncPayload));
    localServer.send(200, "application/json", syncPayload);
  });

  localServer.begin();
  Serial.println("Local sync server ready: POST /sync and GET /stats on port 80");
}

// ---------------- Pedometer (Walking & Running in Default REST Mode) ----------------
static void updateStepCounter(float amag) {
  // Clamp slow gravity estimate so rectified walking spikes cannot inflate the baseline
  gravEst     = constrain(0.01f * amag + 0.99f * gravEst, 9.4f, 10.1f);
  float dyn   = amag - gravEst;
  stepDynFilt = 0.45f * dyn + 0.55f * stepDynFilt;

  if (stepDynFilt > stepCyclePeak) {
    stepCyclePeak = stepDynFilt;
  }

  uint32_t nowMs = millis();

  if (stepArmed && stepDynFilt >= STEP_HIGH_THRESH && (nowMs - lastStepMs) >= STEP_COOLDOWN_MS) {
    uint32_t dt = (lastStepMs == 0) ? 0 : (nowMs - lastStepMs);
    stepArmed   = false;
    lastStepMs  = nowMs;

    if (dt == 0 || dt > STEP_CADENCE_MAX_MS) {
      // First movement or gap too long: start a fresh candidate sequence
      stepCandidateStreak = 1;
      prevStepDt          = 0;
      Serial.printf("[STEP] cand 1/%u | peak:%.2f (gap:%lums)\n",
                    STEP_CONFIRM_COUNT, stepCyclePeak, (unsigned long)dt);
      stepCyclePeak = 0.0f;
      return;
    }

    if (prevStepDt > 0) {
      uint32_t jitter = (dt > prevStepDt) ? (dt - prevStepDt) : (prevStepDt - dt);
      if (jitter > STEP_JITTER_MAX_MS) {
        // Irregular timing (random wrist motion): start fresh from this beat
        stepCandidateStreak = 1;
        prevStepDt          = 0;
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
      dailySteps += STEP_CONFIRM_COUNT;  // Backfill the 4 confirmed walking/running steps
      nvsDirty    = true;
      oledDirty   = true;
      Serial.printf("[STEP] CONFIRMED! Total steps: %lu | peak:%.2f dt:%lums\n",
                    (unsigned long)dailySteps, stepCyclePeak, (unsigned long)dt);
    } else {
      dailySteps++;
      nvsDirty  = true;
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

  if (amagFilt > peakMag)  peakMag  = amagFilt;
  if (gmag     > peakGyro) peakGyro = gmag;

  // In default REST/NORMAL mode, run offline-capable step counter
  if (!workoutMode) {
    updateStepCounter(amag);
    return;
  }

  if (activeEx == EX_IDLE) return;

  float    highThresh = (activeEx == EX_SQUAT) ? SQUAT_HIGH_THRESH : JJ_HIGH_THRESH;
  float    lowThresh  = (activeEx == EX_SQUAT) ? SQUAT_LOW_THRESH  : JJ_LOW_THRESH;
  uint32_t cooldownMs = (activeEx == EX_SQUAT) ? SQUAT_COOLDOWN_MS : JJ_COOLDOWN_MS;
  uint32_t nowMs      = millis();

  if (repArmed && amagFilt >= highThresh && (nowMs - lastRepMs) >= cooldownMs) {
    if (activeEx == EX_SQUAT && gmagFilt > SQUAT_MAX_GYRO) return;

    if (activeEx == EX_SQUAT) squatReps++;
    else if (activeEx == EX_JUMPING_JACK) jjReps++;

    repArmed  = false;
    lastRepMs = nowMs;
    oledDirty = true;
  } else if (!repArmed && amagFilt <= lowThresh) {
    repArmed = true;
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
    smoothScores[ix] = 0.5f * result.classification[ix].value + 0.5f * smoothScores[ix];
    if (smoothScores[ix] > bestScore) {
      bestScore = smoothScores[ix];
      bestLabel = result.classification[ix].label;
    }
  }

  Exercise predicted = labelToExercise(bestLabel);

  if (predicted == EX_SQUAT && peakGyro > SQUAT_MAX_GYRO) {
    predicted = (activeEx == EX_JUMPING_JACK) ? EX_JUMPING_JACK : EX_IDLE;
  }

  bool    directSwitch = (activeEx != EX_IDLE && predicted != EX_IDLE && predicted != activeEx);
  float   reqConf      = directSwitch ? SWITCH_CONF_THRESHOLD  : CONF_THRESHOLD;
  uint8_t reqStreak    = directSwitch ? SWITCH_CONFIRM_WINDOWS : CONFIRM_WINDOWS;

  if (bestScore >= reqConf) {
    if (predicted == candidateEx) {
      if (candidateStreak < 255) candidateStreak++;
    } else {
      candidateEx     = predicted;
      candidateStreak = 1;
    }

    if (candidateStreak >= reqStreak && activeEx != candidateEx) {
      activeEx  = candidateEx;
      repArmed  = false;
      oledDirty = true;
    }
    lastConf = bestScore;
  } else {
    candidateStreak = 0;
  }

  Serial.printf("Mode:%-7s | State:%-9s | Raw:%-12s (%.2f) | Squat:%lu JJ:%lu | peakMag:%.2f peakGyro:%.2f\n",
                workoutMode ? "WORKOUT" : "NORMAL",
                exerciseTitle(activeEx), bestLabel, bestScore,
                (unsigned long)squatReps, (unsigned long)jjReps,
                peakMag, peakGyro);
  peakMag  = 0.0f;
  peakGyro = 0.0f;
}

static void handleSerialDebugCommands() {
  static String line;
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n' || c == '\r') {
      line.trim();
      line.toLowerCase();
      if (line == "sync") {
        syncDailyLogToServer(true);
      } else if (line == "clear") {
        clearDailyLog();
        Serial.println("Cleared local daily log in NVS.");
      } else if (line == "stats") {
        buildDailyLogJson(syncPayload, sizeof(syncPayload));
        Serial.println(syncPayload);
      }
      line = "";
    } else if (line.length() < 32) {
      line += c;
    }
  }
}

static void startWifiConnect(bool blockingReset) {
  if (blockingReset) {
    WiFi.disconnect(true);
    delay(100);
  } else {
    WiFi.disconnect(false);
  }
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(false);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  // Critical for AirM2M ESP32-C3 stability on hotspots (must come after WiFi.begin)
  WiFi.setTxPower(WIFI_POWER_8_5dBm);
  WiFi.setSleep(false);
}

static void initWifiAndNtp() {
  WiFi.onEvent([](WiFiEvent_t event, WiFiEventInfo_t info) {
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
    while (time(nullptr) < 1700000000 && millis() - ntpStart < 4000) {
      delay(200);
    }
    time_t now = time(nullptr);
    eventCounter = (now >= 1700000000) ? ((uint64_t)now * 1000ULL) : (uint64_t)esp_random();
    Serial.printf("UTC epoch: %ld | Base eventId: %llu\n", (long)now, (unsigned long long)eventCounter);
  } else {
    eventCounter = (uint64_t)esp_random();
    Serial.println("Offline mode: counting steps locally (will retry Wi-Fi in background).");
  }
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

  if (EI_CLASSIFIER_RAW_SAMPLES_PER_FRAME != AXES_PER_SAMPLE) {
    showStatus("Model axis", "mismatch!");
    while (true) {
      Serial.println("ERROR: EI_CLASSIFIER_RAW_SAMPLES_PER_FRAME != 6");
      delay(1000);
    }
  }

  loadDailyLogFromNvs();
  initWifiAndNtp();
  setupLocalSyncServer();

  if (WiFi.status() == WL_CONNECTED) {
    checkBackendHealth();
    if (backendOnline) {
      postTelemetry(false, nullptr, -1);
    }
  }

  uint32_t now = millis();
  lastPollMs      = now;
  lastTelemetryMs = (now >= 1000) ? (now - 1000) : 0;
  lastNvsSaveMs   = now;

  oledDirty  = true;
  nextSample = micros();
}

void loop() {
  uint32_t nowMs = millis();
  bool wifiUp = (WiFi.status() == WL_CONNECTED);

  // Handle direct smartphone sync requests (POST http://<ESP_IP>/sync) & Serial commands
  localServer.handleClient();
  handleSerialDebugCommands();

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

  // Periodic NVS flash flush for daily step/workout totals (works fully offline)
  if (nvsDirty && (nowMs - lastNvsSaveMs) >= NVS_SAVE_INTERVAL_MS) {
    saveDailyLogToNvs();
  }

  // Execute backend-requested end-of-day sync outside the GET poll
  if (syncRequestedFlag) {
    syncRequestedFlag = false;
    syncDailyLogToServer(true);
  }

  // 1. Strict 50 Hz IMU sampling
  if ((int32_t)(micros() - nextSample) >= 0) {
    nextSample += SAMPLE_US;

    uint8_t b[14];
    if (!readRegs(REG_ACCEL_XOUT_H, b, 14)) return;

    int16_t rawAx = (int16_t)((b[0] << 8) | b[1]);
    int16_t rawAy = (int16_t)((b[2] << 8) | b[3]);
    int16_t rawAz = (int16_t)((b[4] << 8) | b[5]);
    int16_t rawGx = (int16_t)((b[8] << 8) | b[9]);
    int16_t rawGy = (int16_t)((b[10] << 8) | b[11]);
    int16_t rawGz = (int16_t)((b[12] << 8) | b[13]);

    float ax = rawAx * ACCEL_SCALE;
    float ay = rawAy * ACCEL_SCALE;
    float az = rawAz * ACCEL_SCALE;
    float gx = rawGx * GYRO_SCALE;
    float gy = rawGy * GYRO_SCALE;
    float gz = rawGz * GYRO_SCALE;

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

    // 2. Network calls: fast 2s cadence when server is online, gentle 15s probe when server is offline
    if (wifiUp) {
      uint32_t pollPeriod = backendOnline ? POLL_INTERVAL_MS : OFFLINE_PROBE_MS;
      if ((nowMs - lastPollMs) >= pollPeriod) {
        lastPollMs = nowMs;
        pollDeviceStatus();
      } else if (backendOnline && (nowMs - lastTelemetryMs) >= TELEMETRY_INTERVAL_MS) {
        lastTelemetryMs = nowMs;
        if (workoutMode) {
          int confPct = constrain((int)lroundf(lastConf * 100.0f), 0, 100);
          postTelemetry(true, exerciseWireName(activeEx), confPct);
        } else {
          postTelemetry(false, nullptr, -1);
        }
      }
    }

    if (oledDirty || (syncBannerUntilMs != 0 && nowMs >= syncBannerUntilMs)) {
      if (nowMs >= syncBannerUntilMs) syncBannerUntilMs = 0;
      renderOled();
    }

    if ((int32_t)(micros() - nextSample) > (int32_t)SAMPLE_US) {
      nextSample = micros() + SAMPLE_US;
    }
  }
}