#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include "secrets.h"

// ---------- Hardware configuration ----------
// GPIO wired to the relay module's IN pin.
static const int RELAY_PIN = 10;
// Most cheap blue relay modules energize when IN is pulled LOW.
// Set to false if your module energizes on HIGH.
static const bool RELAY_ACTIVE_LOW = false;

// ---------- Behavior configuration ----------
static const uint32_t POLL_INTERVAL_MS = 1000;
static const uint32_t DEFAULT_PULSE_MS = 500;
static const uint32_t WIFI_TIMEOUT_MS = 20000;

static WiFiClientSecure secureClient;
static bool relayOn = false;
static long long lastTrigger = 0;
static bool triggerInitialized = false;
static uint32_t lastPoll = 0;

static void applyRelay(bool on) {
  relayOn = on;
  int level;
  if (RELAY_ACTIVE_LOW) {
    level = on ? LOW : HIGH;
  } else {
    level = on ? HIGH : LOW;
  }
  digitalWrite(RELAY_PIN, level);
}

static void pulseRelay(uint32_t ms) {
  bool prev = relayOn;
  applyRelay(true);
  delay(ms);
  applyRelay(prev);
}

static bool ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) {
    return true;
  }
  Serial.printf("Connecting to WiFi '%s'", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin("HayesHouse", "yellowsubmarine");
  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < WIFI_TIMEOUT_MS) {
    delay(300);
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

// Writes a server-resolved timestamp so the website can show the device online.
static void sendHeartbeat() {
  HTTPClient https;
  String url = String("https://") + RTDB_HOST + "/relay.json";
  if (!https.begin(secureClient, url)) {
    return;
  }
  https.addHeader("Content-Type", "application/json");
  int code =
      https.sendRequest("PATCH", String("{\"seen_at\":{\".sv\":\"timestamp\"}}"));
  https.end();
  if (code <= 0) {
    Serial.printf("Heartbeat failed: %d\n", code);
  }
}

static void poll() {
  HTTPClient https;
  String url = String("https://") + RTDB_HOST + "/relay.json";
  if (!https.begin(secureClient, url)) {
    Serial.println("https.begin() failed");
    return;
  }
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

  // payload is the literal "null" when /relay does not exist yet.
  bool on = doc["on"] | false;
  long long trigger = doc["trigger"] | (long long)0;
  uint32_t pulseMs = doc["pulse_ms"] | DEFAULT_PULSE_MS;

  if (on != relayOn) {
    Serial.printf("Relay -> %s\n", on ? "ON" : "OFF");
    applyRelay(on);
  }

  if (!triggerInitialized) {
    // Don't fire a buzz for a trigger that happened before we booted.
    lastTrigger = trigger;
    triggerInitialized = true;
  } else if (trigger != lastTrigger) {
    lastTrigger = trigger;
    Serial.printf("Buzz pulse %u ms\n", pulseMs);
    pulseRelay(pulseMs);
  }
}

void setup() {
  Serial.begin(115200);
  delay(300);
  pinMode(RELAY_PIN, OUTPUT);
  applyRelay(false);
  secureClient.setInsecure();  // prototype: skip TLS certificate validation
  Serial.println("\nBuzz Relay firmware starting");
  ensureWifi();
}

void loop() {
  if (millis() - lastPoll >= POLL_INTERVAL_MS) {
    lastPoll = millis();
    if (ensureWifi()) {
      poll();
      sendHeartbeat();
    }
  }
}
