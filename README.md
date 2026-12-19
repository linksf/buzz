# Buzz Relay — ESP32-S3 internet-controlled relay

Trigger a relay from a website, from anywhere. The web page writes a command to
Firebase Realtime Database; the ESP32-S3 (on your home WiFi) polls that value
over HTTPS and drives the relay. Because the device only makes **outbound**
HTTPS requests, there is no port forwarding, static IP, or firewall change.

```
You (any network) ──> Website (Firebase Hosting) ──> Auth / PIN
                              │
                              ├─ approved users ──> Realtime Database /relay
                              └─ PIN pad ──> Cloud Function ──> /relay
                                                          ^
                                ESP32-S3 polls /relay.json │  (every ~1s)
                                                          │
                                                  drives relay GPIO ──> load
```

- Firebase project: `buzz-relay`
- Database URL: `https://buzz-relay-default-rtdb.firebaseio.com`
- Hosting: `https://buzz-relay.web.app`
- Admin console: `https://buzz-relay.web.app/admin.html`
- Web config: [`public/firebase-config.js`](public/firebase-config.js)

## Access control

Strangers with the link **cannot** trigger the relay. There are two ways in:

### 1. Approved account

1. Sign up with email/password or Google on the home page.
2. New accounts start as **pending**.
3. Admin (`shanepalan@gmail.com`) opens `/admin.html` and **Grant**s or **Deny**s.
4. Approved users get the full controls (Buzz, On, Off, duration).
5. Pending/denied users see a waiting message and can still use a PIN.

### 2. One-time PIN

1. Admin creates a 4–6 digit PIN in `/admin.html` (default TTL **24 hours**, overridable).
2. PIN plaintext is shown **once**; only a hash is stored in Firestore.
3. Anyone can open **Enter PIN**, type digits, and tap **Buzz**.
4. A matching unexpired PIN triggers the relay and is **deleted**.
5. Wrong/expired PIN silently clears the pad (same as **Restart**).

## Data model (Realtime Database)

```json
{
  "relay": {
    "on": false,
    "trigger": 0,
    "pulse_ms": 2000,
    "seen_at": 0
  }
}
```

`/relay` is **publicly readable** so the ESP32 can poll without Auth. Writes to
`on` / `trigger` / `pulse_ms` / `trigger_at` require an approved Auth token.
`seen_at` remains writable without Auth (device heartbeat). PIN buzzes are
written by Cloud Functions via the Admin SDK.

Firestore holds `users/{uid}` (admin approval UI), `pins/{id}` (hashed
one-time codes; no client access), and `buzzLogs/{id}` (admin-only audit of
each buzz: time, account or PIN, pulse duration).

Approved **Buzz** and PIN redeem both go through Cloud Functions so every
pulse is logged. On/Off still write Realtime Database directly (no log row).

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
[`firmware/src/main.cpp`](firmware/src/main.cpp).

> WARNING: If you switch mains voltage (120/230V AC), that is dangerous. Use a
> properly rated and enclosed relay, and only do so if you are qualified. For
> testing, switch a low-voltage load (LED, buzzer, 5–12V DC) instead.

## Firmware setup (PlatformIO)

1. Install PlatformIO (`pip`/venv or the VS Code extension).
2. Copy [`firmware/include/secrets.example.h`](firmware/include/secrets.example.h)
   to `firmware/src/secrets.h` (or `firmware/include/secrets.h`) and set WiFi
   credentials. `RTDB_HOST` is already set for this project.
3. Build and flash:

   ```bash
   cd firmware
   python3 -m venv .venv && .venv/bin/pip install platformio
   .venv/bin/pio device list
   .venv/bin/pio run --target upload --upload-port /dev/cu.usbmodemXXXX
   .venv/bin/pio device monitor --port /dev/cu.usbmodemXXXX
   ```

   First build downloads the ESP32 toolchain and may take a few minutes.
   On macOS the serial port name can change when you replug USB — always check
   `pio device list` first.

## Website & backend deploy

Requires the Firebase **Blaze** (pay-as-you-go) plan for Cloud Functions.

```bash
# from the repo root
cd functions && npm install && cd ..
npx -y firebase-tools@latest login
npx -y firebase-tools@latest deploy
```

That deploys Hosting, Realtime Database rules, Firestore rules/indexes, Auth
provider config, and Cloud Functions.

If `deploy --only auth` fails on OAuth redirect duplicates, enable providers in the
console instead:

1. [Authentication → Sign-in method](https://console.firebase.google.com/project/buzz-relay/authentication/providers)
2. Enable **Email/Password** and **Google**
3. Under Authorized domains, ensure `buzz-relay.web.app` and `localhost` are listed

Upgrade to Blaze (needed once for Functions):

https://console.firebase.google.com/project/buzz-relay/usage/details

Then: `npx -y firebase-tools@latest deploy --only functions`

After Functions + Auth are live:

1. Sign in once as `shanepalan@gmail.com` so `ensureUserProfile` grants admin + approved claims.
2. Open `https://buzz-relay.web.app/admin.html` to approve users and create PINs.

Local hosting preview (no Functions unless you start emulators):

```bash
npx -y firebase-tools@latest emulators:start --only hosting
```

## End-to-end test

1. Flash the ESP32 and confirm WiFi + `GET -> 200` in the serial monitor.
2. Unauthenticated: confirm Buzz/On/Off are not available; a random PIN does not
   change `/relay`.
3. Sign up a test user → pending screen → admin Grants → refresh status → full
   controls work.
4. Admin creates a PIN → Enter PIN → Buzz → relay clicks; same PIN fails next time.
5. Page should show "Device online" from `seen_at` heartbeats.

## Project layout

```
.
├── firebase.json
├── .firebaserc
├── database.rules.json
├── firestore.rules
├── firestore.indexes.json
├── functions/               # Callable Cloud Functions
├── docs/superpowers/specs/  # Design notes
├── public/                  # Website (Firebase Hosting)
│   ├── index.html
│   ├── admin.html
│   ├── app.js
│   ├── admin.js
│   ├── firebase-config.js
│   └── styles.css
└── firmware/                # ESP32-S3 (PlatformIO)
    ├── platformio.ini
    ├── include/secrets.example.h
    └── src/main.cpp
```

## Charge-to-buzz control

Drag the handle to the endpoint, hold there to power up, then release to request
one pulse matching the endpoint hold time (1–2000 ms). Leaving the endpoint
clears the charge. Pointer cancellation, focus loss, and hiding the page cancel
the gesture. With the slider focused, hold the Right Arrow until it reaches the
end. Then hold Enter or Space and release to buzz. Escape cancels.
The firmware clamps requests to 2000 ms and enforces 3000 ms off after every
pulse. These are user-selected limits; the manufacturer duty rating is unknown.
The PIN path retains its fixed 400 ms pulse.

Deploying the website does not update the controller. Install the matching
firmware separately before relying on variable duration. The ESP timer can turn
off the relay while network calls block, but a firmware/CPU freeze that stops
the timer task could leave the relay energized. The door/Hall interlock does
not replace an independent hardware timeout. No solenoid activation is needed
for the local gesture and relay guard tests.
