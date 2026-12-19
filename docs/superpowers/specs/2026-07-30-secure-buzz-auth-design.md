# Secure Buzz Auth & PIN Access — Design

**Date:** 2026-07-30  
**Status:** Approved

## Goal

Multiple trusted people can buzz themselves in via approved accounts or one-time PINs. Strangers who only have the link cannot trigger the relay.

## Decisions

- **Approved users:** Full controls (Buzz, On, Off, duration) — same as the original UI.
- **Pending / denied users:** Status message + note to ask the admin for access or a PIN; can still use Enter PIN.
- **Pins:** One-time use, hashed in Firestore, default 24h expiry with admin override. Wrong/expired PIN silently clears the pad (same as Restart).
- **Admin:** `shanepalan@gmail.com` (custom claims `admin` + `approved`).
- **Firmware:** No Auth. Public read of `/relay`; unauthenticated write only to `seen_at`.

## Architecture

Firebase Auth (email/password + Google) + Firestore (`users`, `pins`) + custom claims (`approved`, `admin`).

- Approved clients write Realtime Database `/relay` directly when `auth.token.approved === true`.
- PIN buzz goes through callable Cloud Function `redeemPin` (Admin SDK writes RTDB).
- Pin plaintext is never readable by clients; only hashes are stored.

```
Visitor → Home gate → Sign up / Log in / Enter PIN
                ↓                    ↓
         pending/denied          PIN pad → redeemPin → /relay
                ↓
         admin approves → approved claim → full controls → /relay
ESP32 ← GET /relay + PATCH seen_at (no auth)
```

## Data model

### Firestore `users/{uid}`

| Field | Type | Notes |
|-------|------|--------|
| email | string | |
| displayName | string \| null | |
| status | `"pending"` \| `"approved"` \| `"denied"` | |
| createdAt | timestamp | |

Client: read own doc; admin can read all. Writes only via Cloud Functions.

### Firestore `pins/{id}`

| Field | Type | Notes |
|-------|------|--------|
| pinHash | string | SHA-256(salt + pin) |
| salt | string | |
| last4 | string | For masked admin list |
| createdAt | timestamp | |
| expiresAt | timestamp | Default now + 24h |
| createdBy | string | Admin uid |

No client access. Functions only.

### Custom claims

- `approved: true` — may write relay control fields
- `admin: true` — may call admin callables and open `/admin.html`

### Realtime Database `/relay`

Unchanged shape: `on`, `trigger`, `pulse_ms`, `trigger_at`, `seen_at`.

## Cloud Functions (callable)

| Function | Auth | Behavior |
|----------|------|----------|
| `ensureUserProfile` | signed-in | Create pending user doc; bootstrap admin email to approved+admin claims |
| `setUserApproval` | admin | Set status + claims |
| `createPin` | admin | Store hash; return plaintext once |
| `listPins` | admin | Masked list |
| `revokePin` | admin | Delete pin doc |
| `redeemPin` | none | Atomic match → delete → write trigger + buzz log; miss returns cleared shape |
| `triggerBuzz` | approved | Write RTDB pulse + buzz log with account email |
| `listBuzzLogs` | admin | Recent buzz audit rows (time, account/PIN, duration) |

## UI

- **Home:** Gate (sign up / log in / Enter PIN); pending/denied panels; approved controls + sign out + Admin link.
- **PIN pad:** `*` display, 0–9, Restart, Buzz (enabled at 4–6 digits).
- **Admin:** User grant/deny; create PIN (TTL override); list/revoke; **Buzz log** (time, account or PIN, duration).

## Out of scope

Firmware Auth, required email verification, SMS, roles beyond admin/approved/pending/denied.

## Security notes

- `/relay` remains publicly readable so the ESP32 can poll without credentials.
- Pin enumeration is avoided by silent clear on miss.
- Strangers cannot write `on` / `trigger` / `pulse_ms` without an approved token or a valid one-time PIN redeemed server-side.
- Buzz pulses from approved accounts use callable `triggerBuzz` so an audit row is always written. `buzzLogs` is admin-readable only (Functions write).
