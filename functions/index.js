const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { getDatabase, getDatabaseWithUrl, ServerValue } = require("firebase-admin/database");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { setGlobalOptions } = require("firebase-functions/v2");
const crypto = require("crypto");

const app = initializeApp();
setGlobalOptions({ region: "us-central1" });

const auth = getAuth();
const db = getFirestore();
const redeemAttempts = new Map();

const ADMIN_EMAIL = "shanepalan@gmail.com";
const DEFAULT_TTL_HOURS = 24;
const DEFAULT_PULSE_MS = 400;
const MAX_PULSE_MS = 2000;

const REDEEM_WINDOW_MS = 60_000;
const REDEEM_MAX = 30;

function hashPin(salt, pin) {
  return crypto.createHash("sha256").update(salt + pin).digest("hex");
}

function randomSalt() {
  return crypto.randomBytes(16).toString("hex");
}

function generatePin(length) {
  const len = length || 6;
  let out = "";
  for (let i = 0; i < len; i++) {
    out += String(crypto.randomInt(0, 10));
  }
  return out;
}

function assertAdmin(request) {
  if (!request.auth || request.auth.token.admin !== true) {
    throw new HttpsError("permission-denied", "Admin only");
  }
}

function normalizeEmail(email) {
  return (email || "").trim().toLowerCase();
}

function isAdminEmail(email) {
  return normalizeEmail(email) === ADMIN_EMAIL;
}

function rateLimitRedeem(ip) {
  const key = ip || "unknown";
  const now = Date.now();
  let entry = redeemAttempts.get(key);
  if (!entry || now - entry.start > REDEEM_WINDOW_MS) {
    entry = { start: now, count: 0 };
    redeemAttempts.set(key, entry);
  }
  entry.count += 1;
  if (entry.count > REDEEM_MAX) {
    throw new HttpsError("resource-exhausted", "Too many attempts");
  }
}

function clampPulseMs(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) {
    return DEFAULT_PULSE_MS;
  }
  return Math.min(MAX_PULSE_MS, Math.round(n));
}

/**
 * Append an admin-only buzz audit row.
 * @param {{ source: "user"|"pin", pulseMs: number, uid?: string|null, email?: string|null, pin?: string|null }} entry
 */
async function writeBuzzLog(entry) {
  const at = new Date();
  await db.collection("buzzLogs").add({
    at: Timestamp.fromDate(at),
    createdAt: FieldValue.serverTimestamp(),
    source: entry.source,
    pulseMs: entry.pulseMs,
    uid: entry.uid || null,
    email: entry.email || null,
    pin: entry.pin || null,
  });
}

async function fireRelayPulse(pulseMs) {
  // Preserve the configured database for other projects and emulator runs.
  const rtdb = !app.options.databaseURL && app.options.projectId === "buzz-relay"
    ? getDatabaseWithUrl("https://buzz-relay-default-rtdb.firebaseio.com")
    : getDatabase();
  await rtdb.ref("relay").update({
    trigger: Date.now(),
    pulse_ms: pulseMs,
    trigger_at: ServerValue.TIMESTAMP,
    on: false,
  });
}

const callableOpts = { invoker: "public" };

/**
 * Create or refresh the signed-in user's Firestore profile and bootstrap admin.
 */
exports.ensureUserProfile = onCall(callableOpts, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Sign in required");
  }

  const uid = request.auth.uid;
  const email = normalizeEmail(request.auth.token.email);
  const displayName = request.auth.token.name || null;
  const userRef = db.collection("users").doc(uid);
  const snap = await userRef.get();

  if (isAdminEmail(email)) {
    await auth.setCustomUserClaims(uid, { admin: true, approved: true });
    const data = {
      email,
      displayName,
      status: "approved",
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (!snap.exists) {
      data.createdAt = FieldValue.serverTimestamp();
    }
    await userRef.set(data, { merge: true });
    return { status: "approved", admin: true, claimsUpdated: true };
  }

  if (!snap.exists) {
    await userRef.set({
      email,
      displayName,
      status: "pending",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { status: "pending", admin: false, claimsUpdated: false };
  }

  const status = snap.get("status") || "pending";
  return {
    status,
    admin: request.auth.token.admin === true,
    claimsUpdated: false,
  };
});

/**
 * Admin: set user approval status and custom claims.
 */
exports.setUserApproval = onCall(callableOpts, async (request) => {
  assertAdmin(request);

  const uid = request.data && request.data.uid;
  const status = request.data && request.data.status;
  if (!uid || typeof uid !== "string") {
    throw new HttpsError("invalid-argument", "uid required");
  }
  if (!["approved", "denied", "pending"].includes(status)) {
    throw new HttpsError("invalid-argument", "status must be approved, denied, or pending");
  }

  const userRef = db.collection("users").doc(uid);
  const snap = await userRef.get();
  if (!snap.exists) {
    throw new HttpsError("not-found", "User not found");
  }

  const email = snap.get("email");
  const claims = {};
  if (isAdminEmail(email)) {
    claims.admin = true;
    claims.approved = true;
  } else {
    claims.admin = false;
    claims.approved = status === "approved";
  }

  await auth.setCustomUserClaims(uid, claims);
  await userRef.update({
    status: isAdminEmail(email) ? "approved" : status,
    updatedAt: FieldValue.serverTimestamp(),
  });

  return { uid, status: isAdminEmail(email) ? "approved" : status, claims };
});

/**
 * Admin: create a one-time PIN.
 */
exports.createPin = onCall(callableOpts, async (request) => {
  assertAdmin(request);

  let pin = request.data && request.data.pin;
  const ttlHoursRaw = request.data && request.data.ttlHours;
  const ttlHours =
    ttlHoursRaw === undefined || ttlHoursRaw === null || ttlHoursRaw === ""
      ? DEFAULT_TTL_HOURS
      : Number(ttlHoursRaw);

  if (!Number.isFinite(ttlHours) || ttlHours <= 0 || ttlHours > 24 * 30) {
    throw new HttpsError("invalid-argument", "ttlHours must be between 0 and 720");
  }

  if (pin === undefined || pin === null || pin === "") {
    pin = generatePin(6);
  } else {
    pin = String(pin).trim();
    if (!/^\d{4,6}$/.test(pin)) {
      throw new HttpsError("invalid-argument", "PIN must be 4–6 digits");
    }
  }

  const salt = randomSalt();
  const pinHash = hashPin(salt, pin);
  const now = Timestamp.now();
  const expiresAt = Timestamp.fromMillis(now.toMillis() + ttlHours * 3600 * 1000);
  const last4 = pin.slice(-4);

  const ref = await db.collection("pins").add({
    pinHash,
    salt,
    last4,
    createdAt: FieldValue.serverTimestamp(),
    expiresAt,
    createdBy: request.auth.uid,
  });

  return {
    id: ref.id,
    pin,
    last4,
    expiresAt: expiresAt.toDate().toISOString(),
    ttlHours,
  };
});

/**
 * Admin: list active (unexpired) pins, masked.
 */
exports.listPins = onCall(callableOpts, async (request) => {
  assertAdmin(request);

  const now = Timestamp.now();
  const snap = await db.collection("pins").where("expiresAt", ">", now).get();
  const pins = snap.docs.map((doc) => {
    const d = doc.data();
    const last4 = d.last4 || "????";
    return {
      id: doc.id,
      masked: "****" + last4,
      expiresAt: d.expiresAt && d.expiresAt.toDate
        ? d.expiresAt.toDate().toISOString()
        : null,
      createdAt: d.createdAt && d.createdAt.toDate
        ? d.createdAt.toDate().toISOString()
        : null,
    };
  });

  pins.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return { pins };
});

/**
 * Admin: revoke (delete) a pin.
 */
exports.revokePin = onCall(callableOpts, async (request) => {
  assertAdmin(request);

  const id = request.data && request.data.id;
  if (!id || typeof id !== "string") {
    throw new HttpsError("invalid-argument", "id required");
  }

  await db.collection("pins").doc(id).delete();
  return { ok: true, id };
});

/**
 * Approved user: pulse the relay and write an audit log row.
 */
exports.triggerBuzz = onCall(callableOpts, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Sign in required");
  }
  if (request.auth.token.approved !== true) {
    throw new HttpsError("permission-denied", "Approved account required");
  }

  const pulseMs = clampPulseMs(request.data && request.data.pulseMs);
  await fireRelayPulse(pulseMs);
  await writeBuzzLog({
    source: "user",
    pulseMs,
    uid: request.auth.uid,
    email: normalizeEmail(request.auth.token.email) || null,
    pin: null,
  });
  return { ok: true, pulseMs };
});

/**
 * Admin: recent buzz audit log (newest first).
 */
exports.listBuzzLogs = onCall(callableOpts, async (request) => {
  assertAdmin(request);

  const limitRaw = request.data && request.data.limit;
  let limit = Number(limitRaw);
  if (!Number.isFinite(limit) || limit < 1) limit = 100;
  if (limit > 500) limit = 500;

  const snap = await db
    .collection("buzzLogs")
    .orderBy("at", "desc")
    .limit(limit)
    .get();

  const logs = snap.docs.map((doc) => {
    const d = doc.data();
    return {
      id: doc.id,
      at: d.at && d.at.toDate ? d.at.toDate().toISOString() : null,
      source: d.source || null,
      pulseMs: d.pulseMs || null,
      email: d.email || null,
      uid: d.uid || null,
      pin: d.pin || null,
    };
  });

  return { logs };
});

/**
 * Redeem a one-time PIN and trigger the relay.
 * Auth not required. Miss/expired returns the same cleared shape.
 */
exports.redeemPin = onCall(callableOpts, async (request) => {
    const ip =
      (request.rawRequest &&
        (request.rawRequest.headers["x-forwarded-for"] ||
          request.rawRequest.ip)) ||
      "unknown";
    rateLimitRedeem(String(ip).split(",")[0].trim());

    const pin = request.data && request.data.pin;
    let pulseMs = request.data && request.data.pulseMs;
    if (typeof pin !== "string" || !/^\d{4,6}$/.test(pin)) {
      // Same shape as miss — avoid leaking validation differences.
      return { ok: false, cleared: true };
    }
    pulseMs = clampPulseMs(pulseMs);

    const now = Timestamp.now();
    const snap = await db.collection("pins").where("expiresAt", ">", now).get();

    let matched = null;
    for (const doc of snap.docs) {
      const d = doc.data();
      if (!d.salt || !d.pinHash) continue;
      if (hashPin(d.salt, pin) === d.pinHash) {
        matched = doc;
        break;
      }
    }

    if (!matched) {
      return { ok: false, cleared: true };
    }

    // Re-check inside transaction and delete atomically.
    const consumed = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(matched.ref);
      if (!fresh.exists) return false;
      const d = fresh.data();
      if (!d.expiresAt || d.expiresAt.toMillis() <= Date.now()) return false;
      if (hashPin(d.salt, pin) !== d.pinHash) return false;
      tx.delete(matched.ref);
      return true;
    });

    if (!consumed) {
      return { ok: false, cleared: true };
    }

    await fireRelayPulse(pulseMs);
    await writeBuzzLog({
      source: "pin",
      pulseMs,
      uid: request.auth ? request.auth.uid : null,
      email: request.auth
        ? normalizeEmail(request.auth.token.email) || null
        : null,
      pin,
    });

    return { ok: true, cleared: true };
});
