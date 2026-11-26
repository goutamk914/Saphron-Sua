# Saphron Sua

An all-in-one school communication platform for elementary (K–5) school communities. It centralizes messaging, ticketing, document sharing, event scheduling, feedback, and student rewards into one place, replacing the scattered mix of forms, email, calendars, and document tools that parents, students, teachers, and admins currently juggle.

## What it does

- **Role-specific dashboards** for Admin, Teacher, Parent, and Student, each showing recent activity, upcoming events, unread messages, and pending items.
- **Messaging** - DMs, group chats and announcement channels with server-enforced rules (docs/API_V2.md §1): students can message teachers, admins, their own parents and (unless the school or a parent turns it off) other students in their school; parents can message only their own children, teachers and admins. Messages are delivered immediately and scanned afterwards by the safety engine.
- **Safety alerts** - student messages, and adult messages to students, are scanned on the server (no outside AI). Flagged messages alert teachers/admins and the student's parents; an adult is never alerted about their own message.
- **Parent supervision** - parents can read their child's conversations read-only and switch features off for the child.
- **Ticketing**, **event calendar + RSVP**, **documents** (permission slips with parent signatures), **surveys**, **rewards**, and **notifications** (in-app, web push, email).

## Tech stack

- **Web app:** vanilla JavaScript ES modules (`web/`, served at `/app`), landing page (`landing/`, served at `/`)
- **Backend:** Node.js 22 + Express + Socket.IO (`server/`)
- **Database:** MongoDB via Mongoose (documents in GridFS)
- **Auth:** Firebase Authentication (Google, Microsoft, email); demo tokens in local demo mode only

## Repository layout

```
website/
├── web/        App (served at /app): index.html, js/, css/, sw.js
├── landing/    Marketing page (served at /)
├── server/     Express API + Socket.IO
│   ├── src/         config, http (headers, limits, health), middleware, models,
│   │                controllers, services, routes, realtime, utils, seed
│   ├── scripts/     sandbox.js (local demo), reencrypt.js (key rotation)
│   └── test/        node:test + mongodb-memory-server
├── docs/       API contract, security plan, compliance, setup guide
└── render.yaml Render blueprint
```

## Run locally

Requires **Node 22** (`node -v`). Install once from the repo root:

```bash
npm install
```

### Option A: sandbox (no setup, recommended)

```bash
npm run dev:sandbox
```

Starts an **in-memory** MongoDB, a demo school and demo accounts on http://localhost:5050 (app at `/app`). It never reads `server/.env`, never connects to Atlas, Firebase, email or push, and refuses to run with `NODE_ENV=production`. Everything is wiped when you stop it (Ctrl+C).

| Role | Demo account |
|---|---|
| Admin | admin@sandbox.test |
| Teacher | teacher@sandbox.test |
| Parent | parent@sandbox.test |
| Student | student@sandbox.test, student2@sandbox.test |

The sign-in page offers these when `GET /api/auth/config` reports `demoMode: true`. API calls can use `Authorization: Bearer demo:<email>`.

### Option B: your own database

1. `cp server/.env.example server/.env` and fill it in. Use a **development** Atlas cluster or local MongoDB, never the production cluster.
2. Set `BOOTSTRAP_ADMIN_EMAILS` to your email: on an empty database only these addresses can become the first admin.
3. `npm run dev` (http://localhost:5050). Optional: `npm run seed` creates the owner admin and the badge catalog. `npm run seed -- --fresh` wipes the database and refuses unless `MONGODB_URI` points at localhost and `NODE_ENV` is not production.

Run the tests with `npm test` (in-memory MongoDB; never uses `server/.env`).

### MongoDB connection troubleshooting

The server keeps running while the database is unreachable (API calls answer 503) and logs one line explaining why. It never prints your connection string or password.

| Log line says | What it means | Fix |
|---|---|---|
| `MongoDB cluster host '…' does not exist` (ENOTFOUND / querySrv) | The Atlas cluster was deleted or renamed, or `MONGODB_URI` has a typo | Atlas → your cluster → **Connect** → **Drivers**, copy a fresh connection string into `MONGODB_URI` (add `/saphron_sua` before the `?`) |
| `Atlas rejected the username/password` | Wrong database user or password | Atlas → **Database Access** → edit the user / reset the password; URL-encode special characters in the URI |
| `Atlas Network Access may be blocking this IP` (timeout / ECONNREFUSED) | Your IP is not on the Atlas access list, or the cluster is paused | Atlas → **Network Access** → add your current IP (temporary entry); resume the cluster |
| `MongoDB connection to '…' failed` | Anything else | Check Atlas status and that the URI starts with `mongodb+srv://` or `mongodb://` |

## Deploy (Render)

`render.yaml` builds with `npm ci --omit=dev` on Node 22.12.0 and starts `node src/index.js`. In production the server refuses to boot without `MONGODB_URI`, a valid field encryption key, Firebase credentials, an https `APP_URL` and an exact https `CLIENT_ORIGIN`; it warns when no email transport is configured. On the free plan outbound SMTP is blocked, so set `RESEND_API_KEY` for safety emails. See docs/SETUP_GUIDE.md and docs/SECURITY_PLAN.md §7.

## Safety, security & privacy

- **Server-enforced access control** by role, relationship (both sides of a guardian link) and classroom. Hiding things in the UI is cosmetic only.
- **Post-delivery safety scanning** of student messages and of adult messages to students; generic lock-screen notifications; detailed context only inside the app (and in safety emails unless `SAFETY_EMAIL_DETAIL=summary`).
- **Audit log** of privileged access (admin conversation reads need a written reason, parent views, safety reviews, role and guardian changes, imports, downloads) at `GET /api/admin/audit`.
- **Encryption at rest** (AES-256-GCM, versioned keys, per-field binding) for messages, previews and safety data; salted IP hashes only.
- **Hardened HTTP**: enforced Content-Security-Policy, `no-store` on every API response, strict CORS, per-IP and per-user rate limits, upload allowlist with content sniffing.
- **Account deletion** requests from any account (including pending sign-ups), approved by an admin; data retention in docs/COMPLIANCE.md.

Compliance notes (COPPA/FERPA, not legal advice): **[docs/COMPLIANCE.md](docs/COMPLIANCE.md)**. Threat model and controls: **[docs/SECURITY_PLAN.md](docs/SECURITY_PLAN.md)**.

## What is built vs. what still needs work

See **[docs/STATUS_CHECKLIST.md](docs/STATUS_CHECKLIST.md)**.
