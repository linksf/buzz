#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <esp_timer.h>
#include "secrets.h"
#include "relay_guard.h"

// ---------- Hardware configuration ----------
// GPIO wired to the relay module's IN pin.
static const int RELAY_PIN = 10;
// Most cheap blue relay modules energize when IN is pulled LOW.
// Set to false if your module energizes on HIGH.
static const bool RELAY_ACTIVE_LOW = false;

// ---------- Behavior configuration ----------
// User-selected maximum: 2 seconds, followed by 3 seconds off.
// Solenoid manufacturer duty rating remains unverified.
static const uint32_t MAX_ON_MS = 2000;
static const uint32_t PERIOD_MS = 5000;
static const uint32_t POLL_INTERVAL_MS = 1000;
static const uint32_t WIFI_TIMEOUT_MS = 20000;

static WiFiClientSecure secureClient;
static RelayGuard guard({MAX_ON_MS, PERIOD_MS});
static esp_timer_handle_t pulseOffTimer = nullptr;
static uint32_t lastPoll = 0;
static RelayPhase lastPublishedPhase = RelayPhase::Idle;
static bool lastPublishedEnergized = true; // force first publish

static int inactiveLevel() { return RELAY_ACTIVE_LOW ? HIGH : LOW; }
static int activeLevel() { return RELAY_ACTIVE_LOW ? LOW : HIGH; }

static void applyRelay(bool on) {
  digitalWrite(RELAY_PIN, on ? activeLevel() : inactiveLevel());
}

static void onPulseTimeout(void *) { applyRelay(false); }

static void startPulseHardware() {
  // Fail closed if the independent timer cannot be armed.
  if (!pulseOffTimer) return;
  esp_timer_stop(pulseOffTimer);
  if (esp_timer_start_once(pulseOffTimer, (uint64_t)guard.pulseMs() * 1000ULL) != ESP_OK) return;
  applyRelay(true);
}

static void serviceRelay() {
  const uint32_t now = millis();
  const bool wasOn = guard.energized();
  guard.tick(now);
  if (wasOn && !guard.energized()) {
    applyRelay(false);
  }
}

static bool ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) {
    return true;
  }
  Serial.printf("Connecting to WiFi '%s'", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < WIFI_TIMEOUT_MS) {
    serviceRelay();
    delay(50);
    Serial.print(".");
  }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("WiFi connected, IP: ");
    Serial.println(WiFi.localIP());
    return true;
  }
  Serial.println("WiFi connect failed; will retry");
  return false;
}

static void publishStatus() {
  const uint32_t now = millis();
  const RelayStatus st = guard.status(now);
  HTTPClient https;
  String url = String("https://") + RTDB_HOST + "/relay.json";
  if (!https.begin(secureClient, url)) {
    return;
  }
  https.setTimeout(4000);
  https.addHeader("Content-Type", "application/json");
  String body = "{\"seen_at\":{\".sv\":\"timestamp\"},\"energized\":";
  body += st.energized ? "true" : "false";
  body += ",\"phase\":\"";
  body += guard.phaseName();
  body += "\",\"remaining_ms\":";
  body += st.remainingMs;
  body += ",\"max_on_ms\":";
  body += MAX_ON_MS;
  body += ",\"period_ms\":";
  body += PERIOD_MS;
  body += "}";
  int code = https.sendRequest("PATCH", body);
  https.end();
  if (code > 0) {
    lastPublishedPhase = st.phase;
    lastPublishedEnergized = st.energized;
  } else {
    Serial.printf("Status patch failed: %d\n", code);
  }
}

static void maybePublishStatusChange() {
  const RelayStatus st = guard.status(millis());
  if (st.phase != lastPublishedPhase || st.energized != lastPublishedEnergized) {
    publishStatus();
  }
}

static void poll() {
  HTTPClient https;
  String url = String("https://") + RTDB_HOST + "/relay.json";
  if (!https.begin(secureClient, url)) {
    Serial.println("https.begin() failed");
    return;
  }
  https.setTimeout(4000);
  int code = https.GET();
  if (code != HTTP_CODE_OK) {
    Serial.printf("GET -> %d\n", code);
    https.end();
    return;
  }
  String payload = https.getString();
  https.end();

  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, payload);
  if (err) {
    Serial.printf("JSON parse error: %s\n", err.c_str());
    return;
  }

  // Legacy indefinite "on" is ignored. Only bounded pulses are allowed.
  if (!doc["on"].isNull() && doc["on"].as<bool>()) {
    Serial.println("Ignoring indefinite on command");
  }

  long long trigger = doc["trigger"] | (long long)0;
  const uint32_t now = millis();
  uint32_t pulseMs = doc["pulse_ms"] | (uint32_t)400;
  if (pulseMs == 0) return;
  if (guard.onTrigger((uint64_t)trigger, now, pulseMs)) {
    Serial.printf("Buzz pulse %u ms\n", guard.pulseMs());
    startPulseHardware();
  }
}

void setup() {
  Serial.begin(115200);
  delay(300);

  // Drive the verified inactive level before and after enabling the pin so
  // active-low modules do not glitch on at boot/restart.
  digitalWrite(RELAY_PIN, inactiveLevel());
  pinMode(RELAY_PIN, OUTPUT);
  digitalWrite(RELAY_PIN, inactiveLevel());
  applyRelay(false);
  guard.reset(millis());

  const esp_timer_create_args_t timerArgs = {
      .callback = &onPulseTimeout,
      .arg = nullptr,
      .dispatch_method = ESP_TIMER_TASK,
      .name = "pulse_off",
      .skip_unhandled_events = true,
  };
  if (esp_timer_create(&timerArgs, &pulseOffTimer) != ESP_OK) {
    Serial.println("WARNING: pulse-off timer not created");
    pulseOffTimer = nullptr;
  }

  secureClient.setInsecure();  // prototype: skip TLS certificate validation
  Serial.println("\nBuzz Relay firmware starting (up to 2000ms, 3000ms cooldown)");
  ensureWifi();
}

void loop() {
  serviceRelay();
  maybePublishStatusChange();

  if (millis() - lastPoll >= POLL_INTERVAL_MS) {
    lastPoll = millis();
    if (ensureWifi()) {
      // Do not start a blocking GET while the solenoid is energized; the
      // oneshot timer still forces off if a GET already in flight hangs.
      if (!guard.energized()) {
        poll();
        serviceRelay();
      }
      publishStatus();
    }
  }
}
