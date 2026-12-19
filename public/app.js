 import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getDatabase,
  ref,
  onValue,
  update,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getFunctions,
  httpsCallable,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js";
import { firebaseConfig } from "./firebase-config.js";
import { createSlideToBuzz } from "./slide-to-buzz.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);
const functions = getFunctions(app, "us-central1");
const relayRef = ref(db, "relay");

const ensureUserProfile = httpsCallable(functions, "ensureUserProfile");
const redeemPin = httpsCallable(functions, "redeemPin");
const triggerBuzz = httpsCallable(functions, "triggerBuzz");

const googleProvider = new GoogleAuthProvider();

const els = {
  gate: document.getElementById("view-gate"),
  waiting: document.getElementById("view-waiting"),
  controls: document.getElementById("view-controls"),
  authForm: document.getElementById("auth-form"),
  authEmail: document.getElementById("auth-email"),
  authPassword: document.getElementById("auth-password"),
  authSubmit: document.getElementById("auth-submit"),
  authError: document.getElementById("auth-error"),
  btnGoogle: document.getElementById("btn-google"),
  btnEnterPin: document.getElementById("btn-enter-pin"),
  waitingTitle: document.getElementById("waiting-title"),
  waitingBody: document.getElementById("waiting-body"),
  waitingEmail: document.getElementById("waiting-email"),
  btnWaitingPin: document.getElementById("btn-waiting-pin"),
  btnRefreshStatus: document.getElementById("btn-refresh-status"),
  btnWaitingSignout: document.getElementById("btn-waiting-signout"),
  linkAdmin: document.getElementById("link-admin"),
  btnSignout: document.getElementById("btn-signout"),
  slide: document.getElementById("slide-to-buzz"),
  slideTrack: document.getElementById("slide-track"),
  slideFill: document.getElementById("slide-fill"),
  slideHandle: document.getElementById("slide-handle"),
  slideLabel: document.getElementById("slide-label"),
  buzzStatus: document.getElementById("buzz-status"),
  powerCount: document.getElementById("power-count"),
  powerAnnouncement: document.getElementById("power-announcement"),
  stateDot: document.getElementById("state-dot"),
  stateText: document.getElementById("state-text"),
  deviceText: document.getElementById("device-text"),
  log: document.getElementById("log"),
  pinOverlay: document.getElementById("pin-overlay"),
  pinDisplay: document.getElementById("pin-display"),
  pinPad: document.getElementById("pin-pad"),
  btnPinRestart: document.getElementById("btn-pin-restart"),
  btnPinBuzz: document.getElementById("btn-pin-buzz"),
  btnPinClose: document.getElementById("btn-pin-close"),
  pinError: document.getElementById("pin-error"),
};

let authMode = "signin";
let pinDigits = "";
let relayUnsub = null;
let profileStatus = "pending";
let requestPending = false;
let awaitingDevice = false;
let awaitingSince = 0;
let devicePhase = "idle";
let deviceEnergized = false;
let deviceRemainingMs = 0;
let deviceRemainingAt = 0;
let statusTimer = null;

const slide = createSlideToBuzz();
const HANDLE_SIZE = 56;
const HANDLE_PAD = 4;

function showView(name) {
  els.gate.classList.toggle("hidden", name !== "gate");
  els.waiting.classList.toggle("hidden", name !== "waiting");
  els.controls.classList.toggle("hidden", name !== "controls");
}

function setAuthError(msg) {
  if (!msg) {
    els.authError.hidden = true;
    els.authError.textContent = "";
    return;
  }
  els.authError.hidden = false;
  els.authError.textContent = msg;
}

function setPinError(msg) {
  if (!msg) {
    els.pinError.hidden = true;
    els.pinError.textContent = "";
    return;
  }
  els.pinError.hidden = false;
  els.pinError.textContent = msg;
}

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

function clearPin() {
  pinDigits = "";
  renderPinDisplay();
  setPinError("");
}

function renderPinDisplay() {
  els.pinDisplay.textContent = "*".repeat(pinDigits.length);
  const len = pinDigits.length;
  els.btnPinBuzz.disabled = len < 4 || len > 6;
}

function openPinPad() {
  clearPin();
  els.pinOverlay.classList.remove("hidden");
}

function closePinPad() {
  clearPin();
  els.pinOverlay.classList.add("hidden");
}

document.querySelectorAll("[data-auth-mode]").forEach((tab) => {
  tab.addEventListener("click", () => {
    authMode = tab.getAttribute("data-auth-mode");
    document.querySelectorAll("[data-auth-mode]").forEach((t) => {
      t.classList.toggle("is-active", t === tab);
    });
    els.authSubmit.textContent = authMode === "signup" ? "Sign up" : "Log in";
    els.authPassword.autocomplete =
      authMode === "signup" ? "new-password" : "current-password";
    setAuthError("");
  });
});

els.authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  setAuthError("");
  const email = els.authEmail.value.trim();
  const password = els.authPassword.value;
  try {
    if (authMode === "signup") {
      await createUserWithEmailAndPassword(auth, email, password);
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
  } catch (err) {
    setAuthError(err.message || String(err));
  }
});

els.btnGoogle.addEventListener("click", async () => {
  setAuthError("");
  try {
    await signInWithPopup(auth, googleProvider);
  } catch (err) {
    setAuthError(err.message || String(err));
  }
});

els.btnEnterPin.addEventListener("click", openPinPad);
els.btnWaitingPin.addEventListener("click", openPinPad);
els.btnPinClose.addEventListener("click", closePinPad);

els.btnWaitingSignout.addEventListener("click", () => signOut(auth));
els.btnSignout.addEventListener("click", () => signOut(auth));

els.btnRefreshStatus.addEventListener("click", async () => {
  if (!auth.currentUser) return;
  await auth.currentUser.getIdToken(true);
  await applyAuthUser(auth.currentUser);
});

els.pinPad.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-digit]");
  if (!btn) return;
  if (pinDigits.length >= 6) return;
  pinDigits += btn.getAttribute("data-digit");
  renderPinDisplay();
});

els.btnPinRestart.addEventListener("click", () => clearPin());

els.btnPinBuzz.addEventListener("click", async () => {
  const pin = pinDigits;
  if (pin.length < 4 || pin.length > 6) return;
  if (!canActivate()) {
    setPinError("Buzzer is busy. Wait for cooldown.");
    return;
  }
  els.btnPinBuzz.disabled = true;
  setPinError("");
  try {
    await redeemPin({ pin, pulseMs: 400 });
    // Success and miss both clear — no enumeration.
    clearPin();
  } catch (err) {
    clearPin();
    const code = err && err.code;
    if (code === "functions/resource-exhausted") {
      setPinError("Too many attempts. Try again shortly.");
    } else {
      setPinError("Could not reach the server. Try again.");
    }
  }
});

function remainingFromDevice() {
  if (devicePhase === "idle" && !deviceEnergized) return 0;
  const elapsed = Date.now() - deviceRemainingAt;
  return Math.max(0, deviceRemainingMs - elapsed);
}

function canActivate() {
  if (requestPending) return false;
  if (deviceEnergized) return false;
  if (devicePhase === "pulse" || devicePhase === "cooldown") return false;
  return true;
}

function renderSlide(progress) {
  if (!els.slideTrack) return;
  const travel = Math.max(1, els.slideTrack.clientWidth - HANDLE_SIZE - HANDLE_PAD);
  const x = HANDLE_PAD + progress * travel;
  const width = x + HANDLE_SIZE;
  els.slideFill.style.width = `${width}px`;
  els.slideHandle.style.left = `${x}px`;
  els.slide.classList.toggle("is-armed", progress >= 0.95);
  els.slide.setAttribute("aria-valuenow", String(Math.round(progress * 100)));
}

function updateBuzzLock() {
  const locked = !canActivate();
  slide.setDisabled(locked);
  if (els.slide) {
    els.slide.classList.toggle("is-disabled", locked);
    els.slide.setAttribute("aria-disabled", locked ? "true" : "false");
  }
  renderSlide(slide.progress);
  renderBuzzStatus();
}

function renderBuzzStatus() {
  if (!els.buzzStatus) return;
  const remain = remainingFromDevice();
  let text = "Slide to buzz";
  if (requestPending && devicePhase === "idle" && !deviceEnergized) {
    text = "Sending…";
  } else if (deviceEnergized || devicePhase === "pulse") {
    text = `Buzzing — ${remain} ms remaining`;
  } else if (devicePhase === "cooldown") {
    text = `Cooldown — ${remain} ms remaining`;
  }
  els.buzzStatus.textContent = text;
  if (els.slideLabel) {
    els.slideLabel.textContent = lockedLabel(text);
  }
}

function lockedLabel(statusText) {
  if (!canActivate()) return statusText.replace(" — ", " · ").toLowerCase();
  return "slide to buzz";
}

function startStatusTicker() {
  if (statusTimer) return;
  statusTimer = setInterval(() => {
    if (
      awaitingDevice &&
      devicePhase === "idle" &&
      Date.now() - awaitingSince > 4000
    ) {
      awaitingDevice = false;
      requestPending = false;
    }
    if (devicePhase === "idle" && !requestPending) return;
    updateBuzzLock();
  }, 100);
}

async function requestPulseOnce(pulseMs) {
  if (!canActivate()) return;
  requestPending = true;
  awaitingDevice = false;
  updateBuzzLock();
  try {
    await triggerBuzz({ pulseMs });
    awaitingDevice = true;
    awaitingSince = Date.now();
    logLine("BUZZ sent");
    updateBuzzLock();
  } catch (e) {
    requestPending = false;
    awaitingDevice = false;
    logLine("ERROR: " + (e && e.message ? e.message : e));
    updateBuzzLock();
  }
}

function bindSlideControl() {
  if (!els.slide) return;

  const onDown = (ev) => {
    if (!canActivate() || slide.dragging || !ev.isPrimary || ev.button !== 0) return;
    const rect = els.slideTrack.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    if (x > HANDLE_SIZE + 20) return;
    ev.preventDefault();
    els.slide.setPointerCapture(ev.pointerId);
    slide.pointerDown(ev.clientX, Math.max(1, rect.width - HANDLE_SIZE - HANDLE_PAD));
    renderSlide(0);
  };

  const onMove = (ev) => {
    if (!slide.dragging || !els.slide.hasPointerCapture(ev.pointerId)) return;
    ev.preventDefault();
    const r = slide.pointerMove(ev.clientX);
    renderSlide(r.progress);
  };

  const finishPointer = (ev) => {
    if (!slide.dragging || !els.slide.hasPointerCapture(ev.pointerId)) return;
    slide.pointerMove(ev.clientX);
    const r = slide.pointerUp();
    renderSlide(0);
    if (r.fire) {
      requestPulseOnce(r.pulseMs);
    }
    if (ev && els.slide.hasPointerCapture?.(ev.pointerId)) {
      els.slide.releasePointerCapture(ev.pointerId);
    }
  };

  let announcedCharge = -1;
  function animateCharge() {
    const ms = slide.chargeMs;
    els.slide.style.setProperty("--charge", `${ms / 20}%`);
    els.slide.classList.toggle("is-charging", slide.charging);
    const step = slide.charging ? Math.floor(ms / 500) : -1;
    if (step !== announcedCharge) {
      announcedCharge = step;
      const message = slide.charging
        ? `Power up ${(step / 2).toFixed(1)} seconds${step === 4 ? ", maximum" : ""}. Release to buzz.`
        : "Slide to the end, then hold to charge. Use the Right Arrow to reach the end, then hold Enter or Space and release to buzz.";
      els.slide.setAttribute("aria-valuetext", message);
      els.powerAnnouncement.textContent = slide.charging ? message : "";
    }
    els.powerCount.textContent = slide.charging
      ? `Power up · ${(ms / 1000).toFixed(2)} s${ms === 2000 ? " · MAX" : ""} — release to buzz`
      : "Slide to the end, then hold to power up (max 2 seconds).";
    requestAnimationFrame(animateCharge);
  }
  requestAnimationFrame(animateCharge);

  const cancelGesture = () => {
    slide.cancel();
    renderSlide(0);
  };

  els.slide.addEventListener("pointerdown", onDown);
  els.slide.addEventListener("pointermove", onMove);
  els.slide.addEventListener("pointerup", finishPointer);
  els.slide.addEventListener("pointercancel", cancelGesture);
  els.slide.addEventListener("lostpointercapture", () => {
    if (slide.dragging) cancelGesture();
  });

  els.slide.addEventListener("keydown", (ev) => {
    const keys = [
      "ArrowRight",
      "ArrowLeft",
      "ArrowUp",
      "ArrowDown",
      "End",
      "Home",
      "Enter",
      " ",
      "Escape",
    ];
    if (!keys.includes(ev.key)) return;
    ev.preventDefault();
    if (ev.repeat && ev.key !== "ArrowRight") return;
    const r = slide.keyDown(ev.key);
    renderSlide(r.progress);
    if (r.fire) requestPulseOnce(r.pulseMs);
  });

  els.slide.addEventListener("keyup", (ev) => {
    const r = slide.keyUp(ev.key);
    renderSlide(slide.progress);
    if (r.fire) requestPulseOnce(r.pulseMs);
  });
  els.slide.addEventListener("blur", cancelGesture);
  window.addEventListener("blur", cancelGesture);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") cancelGesture();
  });
  window.addEventListener("pagehide", cancelGesture);
}

function startRelayListener() {
  if (relayUnsub) return;
  startStatusTicker();
  relayUnsub = onValue(relayRef, (snap) => {
    const v = snap.val() || {};
    const energized = v.energized === true;
    const phase = v.phase || "idle";
    deviceEnergized = energized;
    devicePhase = phase;
    deviceRemainingMs = Number(v.remaining_ms) || 0;
    deviceRemainingAt = Date.now();

    if (awaitingDevice && (phase === "pulse" || phase === "cooldown" || energized)) {
      awaitingDevice = false;
      requestPending = false;
    } else if (
      awaitingDevice &&
      phase === "idle" &&
      Date.now() - awaitingSince > 4000
    ) {
      awaitingDevice = false;
      requestPending = false;
    }

    els.stateDot.classList.toggle("is-on", energized);
    if (phase === "pulse" || energized) {
      els.stateText.textContent = "Relay pulsing";
    } else if (phase === "cooldown") {
      els.stateText.textContent = "Relay cooldown";
    } else {
      els.stateText.textContent = "Relay OFF";
    }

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

    updateBuzzLock();
  });
}

function stopRelayListener() {
  if (typeof relayUnsub === "function") {
    relayUnsub();
  }
  relayUnsub = null;
}

function showWaiting(status, email) {
  profileStatus = status;
  if (status === "denied") {
    els.waitingTitle.textContent = "Access denied";
    els.waitingBody.textContent =
      "Your account was denied. Ask the admin for access or a one-time PIN.";
  } else {
    els.waitingTitle.textContent = "Waiting for approval";
    els.waitingBody.textContent =
      "Ask the admin for account access or a one-time PIN.";
  }
  els.waitingEmail.textContent = email || "";
  showView("waiting");
  stopRelayListener();
}

async function applyAuthUser(user) {
  if (!user) {
    showView("gate");
    els.linkAdmin.classList.add("hidden");
    stopRelayListener();
    return;
  }

  try {
    await ensureUserProfile();
  } catch (err) {
    console.error(err);
  }

  // Force-refresh so new custom claims are visible.
  const token = await user.getIdTokenResult(true);
  const approved = token.claims.approved === true;
  const admin = token.claims.admin === true;

  els.linkAdmin.classList.toggle("hidden", !admin);

  if (approved) {
    showView("controls");
    startRelayListener();
    try {
      await update(relayRef, {});
    } catch (_) {
      /* ignore */
    }
    return;
  }

  // Read status from token-less profile result via ensure — re-call for status string.
  let status = "pending";
  try {
    const res = await ensureUserProfile();
    status = (res.data && res.data.status) || "pending";
  } catch (_) {
    /* keep pending */
  }
  showWaiting(status, user.email || "");
}

onAuthStateChanged(auth, (user) => {
  applyAuthUser(user);
});

renderPinDisplay();
bindSlideControl();
renderSlide(0);
