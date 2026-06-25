# Buzz Relay — ESP32-S3 internet-controlled relay

Trigger a relay from a website, from anywhere. The web page writes a command to
Firebase Realtime Database; the ESP32-S3 (on your home WiFi) polls that value
over HTTPS and drives the relay. Because the device only makes **outbound**
HTTPS requests, there is no port forwarding, static IP, or firewall change.

```
You (any network) ──> Website (Firebase Hosting) ──> Realtime Database
                                                          ^
                                ESP32-S3 polls /relay.json │  (every ~1s)
                                                          │
                                                  drives relay GPIO ──> load
```

- Firebase project: `buzz-relay`
- Database URL: `https://buzz-relay-default-rtdb.firebaseio.com`
- Web config: [`public/firebase-config.js`](public/firebase-config.js)

> Security note: this prototype uses open database rules
> ([`database.rules.json`](database.rules.json)), so anyone who knows the
> database URL can flip the relay. Fine for testing. See "Hardening" below
> before using it for anything that matters.

## Data model (Realtime Database)

```json
{
  "relay": {
    "on": false,        // persistent ON/OFF state
    "trigger": 0,       // changes (ms timestamp) -> momentary "buzz" pulse
    "pulse_ms": 500,    // pulse duration used by the next buzz
    "seen_at": 0        // device heartbeat (server timestamp), written by firmware
  }
}
```

- **On / Off** buttons set `relay/on`.
- **Buzz** sets `relay/trigger` to `Date.now()` and `pulse_ms`; the device pulses
  the relay once for `pulse_ms`, then returns to the previous on/off state.
- The firmware writes `relay/seen_at` every poll so the page can show
  "Device online".

## Hardware

- ESP32-S3 dev board (default config targets `esp32-s3-devkitc-1`).
- A relay module (e.g. a 1-channel 5V relay board with an opto-isolated input).
- USB-C cable.

### Wiring

| Relay module | ESP32-S3            |
| ------------ | ------------------- |
| `VCC`        | `5V` (VBUS / VIN)   |
| `GND`        | `GND`               |
| `IN`         | `GPIO10`            |

Connect the device you want to switch to the relay's output terminals:

- `COM` (common) + `NO` (normally open) → circuit is closed only when the relay
  is energized.

The relay GPIO and polarity are configured at the top of
[`firmware/src/main.cpp`](firmware/src/main.cpp):

```cpp
static const int RELAY_PIN = 10;
static const bool RELAY_ACTIVE_LOW = true; // set false if your module is active-high
```

> WARNING: If you switch mains voltage (120/230V AC), that is dangerous. Use a
> properly rated and enclosed relay, and only do so if you are qualified. For
> testing, switch a low-voltage load (LED, buzzer, 5–12V DC) instead.

## Firmware setup (PlatformIO)

1. Install PlatformIO:
   - VS Code: install the "PlatformIO IDE" extension, or
   - CLI: `pip install platformio` (then use `pio`).
2. Configure WiFi: edit [`firmware/include/secrets.h`](firmware/include/secrets.h)
   (gitignored) and set `WIFI_SSID` and `WIFI_PASSWORD`. `RTDB_HOST` is already
   set to this project's database.
3. Build and flash (board connected over USB):

   ```bash
   cd firmware
   pio run --target upload
   pio device monitor      # 115200 baud, watch it connect + poll
   ```

   First build downloads the ESP32 toolchain and may take a few minutes.

### Arduino IDE alternative

- Board: install "esp32 by Espressif Systems", select your ESP32-S3 board.
- Library: install "ArduinoJson" (v7) via Library Manager.
- Put `main.cpp`'s contents into a `.ino` sketch and place `secrets.h` next to it.

## Website setup & deploy

The site is static and lives in [`public/`](public/). Firebase config is
already filled in.

```bash
# from the repo root
npx -y firebase-tools@latest deploy --only hosting,database
```

- Hosting URL: `https://buzz-relay.web.app`
- This also publishes the database rules from `database.rules.json`.

Local preview:

```bash
npx -y firebase-tools@latest emulators:start --only hosting
# served at http://localhost:5000
```

## End-to-end test

1. Flash the ESP32 and confirm in the serial monitor that it connects to WiFi
   and prints `GET -> 200` each second.
2. Open the hosted URL on your phone (try cellular / a different network).
3. Tap **Buzz** — the relay should click within ~1–2 seconds. Toggle **On/Off**
   to hold the relay state. The page should show "Device online".

## Hardening (recommended before real use)

The open rules let anyone flip the relay. To lock it down later:

- Enable Firebase Authentication (Anonymous or Email/Password) and require auth
  in `database.rules.json`:

  ```json
  { "rules": { "relay": { ".read": "auth != null", ".write": "auth != null" } } }
  ```

- Add the matching sign-in to the web app, and use authenticated requests from
  the device (e.g. a service account / custom token, or the Firebase device
  libraries).

## Project layout

```
.
├── firebase.json            # Hosting + database rules config
├── .firebaserc              # Default project: buzz-relay
├── database.rules.json      # RTDB security rules (open, prototype)
├── public/                  # Website (Firebase Hosting)
│   ├── index.html
│   ├── app.js               # RTDB reads/writes + UI logic
│   ├── firebase-config.js   # Public web SDK config
│   └── styles.css
└── firmware/                # ESP32-S3 (PlatformIO)
    ├── platformio.ini
    ├── include/
    │   ├── secrets.h         # WiFi creds (gitignored)
    │   └── secrets.example.h
    └── src/main.cpp
```
