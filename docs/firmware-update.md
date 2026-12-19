# Firmware update preparation

Target: ESP32-S3-DevKitC-1, relay input GPIO 10.
Behavior: requested pulse duration, maximum 2000 ms, then 3000 ms cooldown.
These are user-selected limits; the manufacturer duty rating is unverified.

## Before installation

1. Disconnect the buzzer's 12 V supply. Leave it disconnected for installation
   and startup checks so the solenoid cannot energize.
2. Connect the controller over a USB data cable. Identify its serial port with
   `/Users/shanealan/.platformio/penv/bin/pio device list`.
3. Verify relay input polarity with the solenoid supply disconnected. The
   current `firmware/src/main.cpp` setting is `RELAY_ACTIVE_LOW = false`
   (inactive LOW, energized HIGH). If the module actually energizes on LOW,
   set this to `true` and rebuild before installing. The setting has not been
   physically verified by the agent. Check reset/power-up behavior as well;
   software cannot control the GPIO before it starts, and an external bias
   resistor may be necessary to keep the relay inactive during reset.
4. WiFi configuration is in the ignored local `firmware/src/secrets.h`.
   Firmware binaries contain those credentials: keep them private.

## Build and install

Build only (does not contact the controller):

```sh
/Users/shanealan/.platformio/penv/bin/pio run -d firmware
```

Once the controller and polarity have been identified, install with the
solenoid supply still disconnected, replacing PORT with its serial port:

```sh
/Users/shanealan/.platformio/penv/bin/pio run -d firmware -t upload --upload-port PORT
/Users/shanealan/.platformio/penv/bin/pio device monitor --port PORT --baud 115200
```

Check that startup and restart keep the relay inactive, that the site receives
device status, and that the reported maximum and period are 2000 and 5000 ms.
Any intentional relay/solenoid activation tests require the user's approval.
The old firmware will not acquire the new duration behavior from a web deploy.

## Limits

An ESP timer turns the relay off even during blocking network calls. A CPU or
firmware freeze that prevents the timer task from running can still leave it
energized. A separate hardware timeout is required to protect against that.
The proposed Hall-sensor series relay serves a separate door interlock; this
firmware does not read the Hall sensor.
