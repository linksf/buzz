import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore,
  collection,
  query,
  where,
  getDocs,
  orderBy,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getFunctions,
  httpsCallable,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const firestore = getFirestore(app);
const functions = getFunctions(app, "us-central1");

const ensureUserProfile = httpsCallable(functions, "ensureUserProfile");
const setUserApproval = httpsCallable(functions, "setUserApproval");
const createPin = httpsCallable(functions, "createPin");
const listPins = httpsCallable(functions, "listPins");
const revokePin = httpsCallable(functions, "revokePin");
const listBuzzLogs = httpsCallable(functions, "listBuzzLogs");

const els = {
  adminEmail: document.getElementById("admin-email"),
  userFilter: document.getElementById("user-filter"),
  usersBody: document.getElementById("users-body"),
  usersError: document.getElementById("users-error"),
  btnRefreshUsers: document.getElementById("btn-refresh-users"),
  createPinForm: document.getElementById("create-pin-form"),
  pinInput: document.getElementById("pin-input"),
  ttlInput: document.getElementById("ttl-input"),
  pinOnce: document.getElementById("pin-once"),
  pinsBody: document.getElementById("pins-body"),
  pinsError: document.getElementById("pins-error"),
  logsBody: document.getElementById("logs-body"),
  logsError: document.getElementById("logs-error"),
  btnRefreshLogs: document.getElementById("btn-refresh-logs"),
  btnSignout: document.getElementById("btn-signout"),
};

function setError(el, msg) {
  if (!msg) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.textContent = msg;
}

function formatWhen(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch (_) {
    return iso;
  }
}

async function loadUsers() {
  setError(els.usersError, "");
  const filter = els.userFilter.value;
  els.usersBody.innerHTML = `<tr><td colspan="3">Loading…</td></tr>`;

  try {
    let snap;
    try {
      let q;
      if (filter === "all") {
        q = query(collection(firestore, "users"), orderBy("createdAt", "desc"));
      } else {
        q = query(
          collection(firestore, "users"),
          where("status", "==", filter),
          orderBy("createdAt", "desc")
        );
      }
      snap = await getDocs(q);
    } catch (indexErr) {
      // Fallback while composite indexes build.
      if (filter === "all") {
        snap = await getDocs(collection(firestore, "users"));
      } else {
        snap = await getDocs(
          query(collection(firestore, "users"), where("status", "==", filter))
        );
      }
    }
    if (snap.empty) {
      els.usersBody.innerHTML = `<tr><td colspan="3">No users</td></tr>`;
      return;
    }

    els.usersBody.innerHTML = "";
    snap.forEach((doc) => {
      const u = doc.data();
      const status = u.status || "pending";
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>
          <div>${escapeHtml(u.email || doc.id)}</div>
          <div class="muted-line" style="margin:4px 0 0">${escapeHtml(u.displayName || "")}</div>
        </td>
        <td><span class="badge badge-${status}">${status}</span></td>
        <td class="row-actions"></td>
      `;
      const actions = tr.querySelector(".row-actions");
      if (status !== "approved") {
        const grant = document.createElement("button");
        grant.type = "button";
        grant.className = "btn btn-on";
        grant.textContent = "Grant";
        grant.addEventListener("click", () => changeStatus(doc.id, "approved"));
        actions.appendChild(grant);
      }
      if (status !== "denied") {
        const deny = document.createElement("button");
        deny.type = "button";
        deny.className = "btn btn-off";
        deny.textContent = "Deny";
        deny.addEventListener("click", () => changeStatus(doc.id, "denied"));
        actions.appendChild(deny);
      }
      els.usersBody.appendChild(tr);
    });
  } catch (err) {
    els.usersBody.innerHTML = `<tr><td colspan="3">Failed to load</td></tr>`;
    setError(els.usersError, err.message || String(err));
  }
}

async function changeStatus(uid, status) {
  setError(els.usersError, "");
  try {
    await setUserApproval({ uid, status });
    await loadUsers();
  } catch (err) {
    setError(els.usersError, err.message || String(err));
  }
}

async function loadPins() {
  setError(els.pinsError, "");
  els.pinsBody.innerHTML = `<tr><td colspan="3">Loading…</td></tr>`;
  try {
    const res = await listPins();
    const pins = (res.data && res.data.pins) || [];
    if (!pins.length) {
      els.pinsBody.innerHTML = `<tr><td colspan="3">No active pins</td></tr>`;
      return;
    }
    els.pinsBody.innerHTML = "";
    for (const p of pins) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${escapeHtml(p.masked)}</td>
        <td>${escapeHtml(formatWhen(p.expiresAt))}</td>
        <td class="row-actions"></td>
      `;
      const revoke = document.createElement("button");
      revoke.type = "button";
      revoke.className = "btn btn-off";
      revoke.textContent = "Revoke";
      revoke.addEventListener("click", async () => {
        try {
          await revokePin({ id: p.id });
          await loadPins();
        } catch (err) {
          setError(els.pinsError, err.message || String(err));
        }
      });
      tr.querySelector(".row-actions").appendChild(revoke);
      els.pinsBody.appendChild(tr);
    }
  } catch (err) {
    els.pinsBody.innerHTML = `<tr><td colspan="3">Failed to load</td></tr>`;
    setError(els.pinsError, err.message || String(err));
  }
}

els.createPinForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  setError(els.pinsError, "");
  const pin = els.pinInput.value.trim();
  const ttlRaw = els.ttlInput.value.trim();
  const payload = {};
  if (pin) payload.pin = pin;
  if (ttlRaw) payload.ttlHours = Number(ttlRaw);
  try {
    const res = await createPin(payload);
    const data = res.data || {};
    els.pinOnce.classList.remove("hidden");
    els.pinOnce.innerHTML = `
      <div>Copy this PIN now — it will not be shown again.</div>
      <div><strong>${escapeHtml(data.pin)}</strong></div>
      <div class="muted-line" style="margin-top:8px">Expires ${escapeHtml(formatWhen(data.expiresAt))}</div>
    `;
    els.pinInput.value = "";
    await loadPins();
  } catch (err) {
    setError(els.pinsError, err.message || String(err));
  }
});

els.btnRefreshUsers.addEventListener("click", loadUsers);
els.userFilter.addEventListener("change", loadUsers);
els.btnRefreshLogs.addEventListener("click", loadBuzzLogs);
els.btnSignout.addEventListener("click", () => signOut(auth));

async function loadBuzzLogs() {
  setError(els.logsError, "");
  els.logsBody.innerHTML = `<tr><td colspan="3">Loading…</td></tr>`;
  try {
    const res = await listBuzzLogs({ limit: 200 });
    const logs = (res.data && res.data.logs) || [];
    if (!logs.length) {
      els.logsBody.innerHTML = `<tr><td colspan="3">No buzzes yet</td></tr>`;
      return;
    }
    els.logsBody.innerHTML = "";
    for (const row of logs) {
      const tr = document.createElement("tr");
      let who;
      if (row.source === "pin") {
        who = `PIN ${row.pin || "????"}`;
      } else {
        who = row.email || row.uid || "Unknown account";
      }
      tr.innerHTML = `
        <td>${escapeHtml(formatWhen(row.at))}</td>
        <td>${escapeHtml(who)}</td>
        <td>${escapeHtml(row.pulseMs != null ? `${row.pulseMs} ms` : "—")}</td>
      `;
      els.logsBody.appendChild(tr);
    }
  } catch (err) {
    els.logsBody.innerHTML = `<tr><td colspan="3">Failed to load</td></tr>`;
    setError(els.logsError, err.message || String(err));
  }
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.replace("./");
    return;
  }

  try {
    await ensureUserProfile();
  } catch (_) {
    /* continue */
  }

  const token = await user.getIdTokenResult(true);
  if (token.claims.admin !== true) {
    window.location.replace("./");
    return;
  }

  els.adminEmail.textContent = user.email || user.uid;
  await Promise.all([loadUsers(), loadPins(), loadBuzzLogs()]);
});
