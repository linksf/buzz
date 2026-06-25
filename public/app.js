import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase,
  ref,
  onValue,
  set,
  update,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
const relayRef = ref(db, "relay");

const els = {
  on: document.getElementById("btn-on"),
  off: document.getElementById("btn-off"),
  buzz: document.getElementById("btn-buzz"),
  pulse: document.getElementById("pulse"),
  pulseVal: document.getElementById("pulse-val"),
  stateDot: document.getElementById("state-dot"),
  stateText: document.getElementById("state-text"),
  deviceText: document.getElementById("device-text"),
  log: document.getElementById("log"),
};

function logLine(msg) {
  const t = new Date().toLocaleTimeString();
  els.log.textContent = `[${t}] ${msg}\n` + els.log.textContent;
}

async function guarded(fn, label) {
  try {
    await fn();
    logLine(label + " sent");
  } catch (e) {
    logLine("ERROR: " + (e && e.message ? e.message : e));
  }
}

els.on.addEventListener("click", () =>
  guarded(() => update(relayRef, { on: true }), "ON")
);
els.off.addEventListener("click", () =>
  guarded(() => update(relayRef, { on: false }), "OFF")
);
els.buzz.addEventListener("click", () =>
  guarded(
    () =>
      update(relayRef, {
        trigger: Date.now(),
        pulse_ms: Number(els.pulse.value),
        trigger_at: serverTimestamp(),
      }),
    "BUZZ"
  )
);

els.pulse.addEventListener("input", () => {
  els.pulseVal.textContent = els.pulse.value + " ms";
});

// Live relay state from the database.
onValue(relayRef, (snap) => {
  const v = snap.val() || {};
  const on = v.on === true;
  els.stateDot.classList.toggle("is-on", on);
  els.stateText.textContent = on ? "Relay ON" : "Relay OFF";

  // Device heartbeat: firmware writes relay/seen_at on each poll.
  if (v.seen_at) {
    const ageSec = Math.round((Date.now() - v.seen_at) / 1000);
    const online = ageSec >= 0 && ageSec < 15;
    els.deviceText.textContent = online
      ? `Device online (seen ${ageSec}s ago)`
      : `Device last seen ${ageSec}s ago`;
    els.deviceText.classList.toggle("is-online", online);
  } else {
    els.deviceText.textContent = "Device not seen yet";
    els.deviceText.classList.remove("is-online");
  }

  if (typeof v.pulse_ms === "number") {
    els.pulse.value = v.pulse_ms;
    els.pulseVal.textContent = v.pulse_ms + " ms";
  }
});

// Ensure the node exists so the device always reads a defined shape.
get_or_seed();
async function get_or_seed() {
  try {
    await update(relayRef, {});
  } catch (_) {
    /* rules may block until deployed; ignored */
  }
}
