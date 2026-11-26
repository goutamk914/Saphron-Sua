# Saphron Sua: Security Plan

Status: v1.0, 2026-11-26. Owner: Saphron Initiative engineering lead. Review every quarter, and after any incident or new feature that touches student data.

Scope: the Express/Mongoose/Socket.IO server (`server/src`), the web app (`web/`, served at `/app`), the landing page (`landing/`, served at `/`), the iOS app (`../ios`), the Android app (`../android`), and the infrastructure behind them: MongoDB Atlas, Render, Firebase Authentication/Google Cloud, GitHub, SMTP and web push.

How to use this file:
- Section 5 lists what the code does today that needs fixing. It was written from a read-only review of this checkout.
- Section 6 is the backlog. Every item has a priority, platform tags and an acceptance test.
- Section 7 lists dashboard settings that a person must apply by hand.
- Section 9 is the runbook for when something goes wrong.

Tags: `[server]` `[web]` `[landing]` `[ios]` `[android]` `[infra-manual]`. `infra-manual` means a person has to change it in the Atlas, Render, Firebase, Google Cloud or GitHub dashboard.

Priorities:
- **P0**: must be done before any real school's data is loaded.
- **P1**: within 30 days of the first pilot.
- **P2**: within 90 days.

This is engineering guidance, not legal advice. The district's counsel or privacy officer must review the contract (DPA) obligations in Section 9.4.

---

## 1. Security principles (the "ideology")

1. **Children first, then convenience.** If a feature makes it easier for an unknown adult to reach a child, the feature waits. Every adult-to-student path must be visible to someone accountable: a parent, a teacher or an admin.
2. **Deny by default; the server decides.** Every route and socket event starts at "no". Access is granted only by server checks against the database (`requireRole`, `messagingPolicy.js`, scope filters). Hiding something in the UI is never a control.
3. **Least privilege per role and per relationship.** A role is not enough. A teacher sees *their* students, a parent sees *their* children, and an admin's powers are logged and can be reviewed. Every grant of power (a new admin, a new guardian link) is announced to the people it affects.
4. **Collect less, keep less, show less.** Do not store what you do not need: no matched words, no message text in notifications, no IP addresses in plain text. Every class of data has a deletion date. Copies outside the encrypted store (email, push, logs) carry pointers, not content.
5. **No outside AI on children's data.** Safety analysis stays on our server (`utils/safety/*`, deterministic and explainable). No message text, name or roster is sent to an LLM, classifier API or analytics vendor. Changing this needs a DPA amendment and a board decision.
6. **Secrets live in the platform, never in code, clients or logs.** Firebase web, iOS and Android config files are identifiers, not secrets, and must be restricted (Section 7.4). Everything else goes in Render env vars or secret files and is rotated on a schedule.
7. **Defense in depth, so one failure is not a breach.** Atlas network allowlist, then a least-privilege DB user, then field encryption, then authorization, then rate limits, then CSP. Any single layer failing must not expose message bodies.
8. **Every privileged read or write leaves a trace.** Admin access to a DM, a parent viewing a child's thread, safety alert review, role changes and guardian links are all audit-logged in an append-only collection that admins cannot edit.
9. **Fail closed and boot closed.** Bad config refuses to start (`config/guards.js`). Unknown input gets a 400. Errors show users a generic message and keep details server-side.
10. **Assume a vendor will be breached.** PowerSchool's breach came through a support portal without MFA. Illuminate stored student data in plain text. Raptor left a database open. So: MFA on every console, no shared logins, encryption keys that are not in the database, and tested restores.
11. **Say only what is true.** Privacy and security claims in docs, the landing page and DPAs must match the code. The FTC's Illuminate order specifically bars misrepresenting security practices.
12. **Ship small, test the abuse case.** Every security control comes with a negative test ("user B cannot…") in `server/test/security.*.test.js`.

---

## 2. System map and attack surface

```
Browser (landing /, app /app) --HTTPS--> Render web service (Express + Socket.IO, single instance)
iOS / Android apps ------------HTTPS/WSS-->   |-- Firebase Admin: verifyIdToken(checkRevoked=true)
Firebase Auth (Google/Microsoft/email) <--SDK--|-- MongoDB Atlas (mongoose, TLS)
                                               |-- SMTP (nodemailer)  -> staff/parent inboxes
                                               |-- web-push (VAPID)   -> FCM / Mozilla / Apple push services
                                               '-- local disk server/uploads (ephemeral on Render)
```

| Entry point | Where | Auth | Notes |
|---|---|---|---|
| `GET /api/health` | `app.js` | none | Returns DB state; harmless |
| `GET /api/auth/config` | `routes/auth.js` | none | Returns `demoMode` |
| `/api/auth/me`, `/org` | `routes/auth.js` | Firebase ID token | Pending accounts allowed on `/me` |
| `/api/messages/*` | `routes/messages.js`, `controllers/messages/*` | token + featureGate | DMs, groups, recipients search, moderation, broadcast |
| `/api/channels/*` | `routes/channels.js` | token + featureGate | Announcements; teacher/admin manage |
| `/api/family/*` | `routes/family.js` | parent | Read-only child threads, controls |
| `/api/safety/*` | `routes/safety.js` | teacher/admin | Decrypted excerpts and context |
| `/api/admin/*` | `routes/admin.js` | admin | Users, roles, guardian links, roster import (5,000 rows), policies |
| `/api/documents/*` | `routes/documents.js` | token; upload by teacher/admin | multer to `server/uploads` |
| `/api/tickets`, `/events`, `/surveys`, `/rewards`, `/notifications`, `/settings`, `/dashboard` | `routes/*.js` | token | Legacy v1 controllers have thinner validation |
| Socket.IO `/socket.io` | `realtime/*` | token in `handshake.auth` | Events: `typing`, `read`, `presence:query`; server emits `message:new` etc. |
| Static `/app`, `/` | `app.js mountStatic` | none | No CSP today |
| Seed script | `server/src/seed/seed.js` | whoever holds `MONGODB_URI` | `--fresh` wipes every collection |

Third parties (subprocessors): Google/Firebase (identity), MongoDB Atlas (all data), Render (compute, logs), the SMTP provider (alert emails), push services (FCM, Mozilla autopush, Apple web push), Google Fonts (font fetch, which leaks the user's IP to Google), and gstatic (Firebase JS SDK).

---

## 3. Asset inventory and data classification

| Class | Definition | Assets (where stored) | Required handling |
|---|---|---|---|
| **R: Restricted** | Harm to a child if disclosed | Message bodies (`Message.body`, AES-GCM); conversation previews (`Conversation.lastMessagePreview`); safety alerts: excerpt, context, category, severity, staff notes (`SafetyAlert`); student-parent links (`User.children/guardians`); student-to-classroom placement; parent controls on a child | Field-encrypted at rest (body, preview, excerpt, context; **notes are not yet**). Never in email, push, logs or analytics. Every read by a non-participant is audit-logged. Delete on schedule |
| **R: Secrets** | Breaks all controls if disclosed | `FIELD_ENCRYPTION_KEY`, Firebase service-account private key, `MONGODB_URI` password, SMTP password, VAPID private key | Render env vars or secret files only. Rotated. Never in git, client bundles or logs |
| **C: Confidential** | PII / FERPA education record | Names, emails, grade level, photo URL, classroom, documents (permission slips, custom forms), acknowledgements (typed signature + IP hash), tickets, survey responses, rewards, notification records, push subscriptions, Firebase UID, lastLoginAt | Authenticated, role and relationship scoped. Not exported without admin + audit. HTTPS only |
| **I: Internal** | Operational | School policies, channel config, analytics aggregates, access logs (IP + path), Render/Atlas metrics | Staff only. Logs kept 30 days at most |
| **P: Public** | Fine to publish | Landing page, Firebase client config (restricted keys), app binaries, API contract | Integrity only |

Credentials held by people: Firebase ID/refresh tokens (web: Firebase SDK IndexedDB; iOS: Keychain; Android: Firebase SDK private storage). Console logins: Atlas, Render, Firebase/GCP, GitHub, SMTP provider, Apple/Google developer accounts. These accounts are the real crown jewels.

---

## 4. Threat model

### 4.1 Attacker stories (school-specific)

| # | Actor | Story | What stops it today | Gap / control |
|---|---|---|---|---|
| A1 | **Malicious or curious student** | Calls the API directly to read other kids' DMs, scrape the directory (`GET /api/messages/recipients` returns up to 200 names per query, including students), spam peers, or bypass parent controls | Participant checks (`loadMemberConversation`), `messagingPolicy.js`, `featureGate`, socket token-bucket | Directory scraping and spam: per-user rate limits and minimum query length (C-RL-2). Student-to-student bullying is scanned (good) |
| A2 | **Predator posing as a parent** | Gets an admin (or a forged roster CSV) to link their email as guardian of a child, then reads the child's threads via `/api/family` and DMs the child | Only admins can link (`linkGuardians`, `createUser`/`updateUser` children/guardians) | **No notice to existing guardians, no second approval, no audit** (F3). Needs: guardian-link announcement to existing guardians and the homeroom teacher, a reason field, an audit row, and a 24h hold before family-view access for new links (C-AZ-4) |
| A3 | **Compromised teacher account** (phished Google password, shared device) | Teachers may DM **any** student 1:1 (`STAFF` short-circuit in `canDirectMessage`), and adult messages are **not** safety-scanned (`send.js` scans only `sender.role === 'student'`). A groomer gets a private channel | Firebase auth; tokens revoked on deactivation via DB `isActive` | Scan every message in any conversation that includes a student (C-BL-1); limit teacher-to-student DMs to their own classrooms by policy (C-AZ-3); staff must sign in with district SSO, which has district MFA (C-AU-2) |
| A4 | **Insider admin** (or stolen admin session) | Reads any DM (`getConversation` admin bypass), grants admin to an accomplice, exports the roster, silently edits guardian links | Role checks only | Audit log of every admin read and write (C-LG-1); notify all admins on admin grant; no last-admin demotion; break-glass reason prompt for reading DMs (C-AZ-5) |
| A5 | **Credential stuffing / password spraying** | Bots replay leaked passwords against Firebase email/password sign-in, then hit the API | Firebase's built-in abuse protection; server requires `email_verified` to bind | Email enumeration protection ON, password policy, App Check, blocking unknown sign-ups (Section 7.3). The API limit of 300/min/IP is coarse |
| A6 | **Scraper / OSINT** | Uses the public repo to find the owner email (`seed.js OWNER_ADMIN`), the Render URL and the Firebase project ID, then phishes the owner | Nothing | Remove PII from the repo; MFA on all consoles; restrict API keys |
| A7 | **Ransomware / extortion crew (the PowerSchool pattern)** | Steals a console or DB credential (Atlas user, Render env, developer laptop `.env`), dumps or deletes `saphron_sua`, extorts the district. Or wipes the DB, signs in first and becomes **bootstrap admin** | Field encryption keeps bodies unreadable without the key; key lives in Render, not Atlas | Bootstrap-admin takeover (F1); no Atlas backups or auditing on M0; laptop `.env` may point at prod; seed `--fresh` has no prod guard. Fix: separate prod and dev projects and users, MFA, network allowlist, backups with a restore drill, a bootstrap allowlist |
| A8 | **Supply-chain attacker** | A malicious npm update, the gstatic SDK, or a Dependabot PR auto-merged without review | `package-lock.json` committed; SDK pinned to 10.12.5 | `npm ci`, audit gate in CI, CodeQL, no auto-merge, pin Actions to commit SHAs, CSP limits script origins |
| A9 | **Lost or stolen phone** (shared family tablet) | Opens the app and reads a child's messages; restores a Google Drive backup on another device | Firebase session | Android `allowBackup=true` with empty rules (F18); no app-switcher privacy screen; idle re-auth for staff |

### 4.2 STRIDE per component

S = Spoofing, T = Tampering, R = Repudiation, I = Information disclosure, D = Denial of service, E = Elevation of privilege. Each row lists the main threats and their control IDs from Section 6.

| Component | S | T | R | I | D | E |
|---|---|---|---|---|---|---|
| **Web app** (`web/`) | Phishing look-alike; demo token if `DEMO_MODE` is on (`auth.js`; prod guard exists) | DOM tampering is irrelevant (server authoritative) | n/a | **XSS steals Firebase refresh token from IndexedDB**: CSP off (C-WEB-1); Google Fonts leaks IPs (C-WEB-3) | n/a | XSS acts as the user (C-WEB-1) |
| **API** (`server/src`) | Forged or expired tokens (verified with revocation check: good) | Mass assignment (allowlists exist in admin and profile; legacy v1 controllers loose: C-IV-2) | **No audit trail** (C-LG-1) | IDOR on documents by classroom (C-AZ-6); admin DM read (C-AZ-5); error log includes query strings (C-ER-1) | Global 300/min/IP only; 2 MB JSON on every route (C-RL-1/2); multer DoS CVEs (C-FU-1) | Admin can grant admin and arbitrary guardian links (C-AZ-4/5); bootstrap admin on empty DB (C-AU-1) |
| **Sockets** (`realtime/`) | Token in handshake (good); revoked user keeps socket until next event if not disconnected (deactivation disconnects: good) | Payload parsers (`guard.js`: good) | Not logged | Membership cache 30s TTL lets a removed member see typing events (low) | 10 sockets/user, 16 KB buffer, 20 events/5s (good); handshake flood unthrottled (C-RL-3) | n/a |
| **Auth / Firebase** | Credential stuffing; unverified email binding (blocked by `emailVerified` check: good) | n/a | Firebase audit logs off by default (C-LG-3) | Email enumeration (C-FB-2) | Sign-up spam creates Firebase users (C-FB-5) | Staff on password-only accounts (C-AU-2) |
| **Mongo / Atlas** | Stolen DB password | Direct writes bypass app rules | **M0 has no DB auditing** | Plaintext PII fields; dump exfiltration | 0.5 GB / 500 connections cap | Over-privileged DB user (`atlasAdmin`?) (Section 7.1) |
| **Render** | Stolen Render login gives every secret | Malicious deploy from a compromised GitHub account | Render event log only | Env vars visible to all workspace members | Free tier: spin-down, restart any time, 750h cap | n/a |
| **Email / SMTP** | Spoofed "Saphron Sua" safety emails (no SPF/DKIM/DMARC) | n/a | n/a | **Safety emails carry child message text and context** (F4) | **Render free blocks outbound 25/465/587, so alerts silently fail** (F17) | n/a |
| **Push** | n/a | n/a | n/a | Live preview of message text on lock screens; push services see metadata | n/a | Arbitrary `https://` endpoint makes our server POST anywhere (F8) |
| **Native apps** | Fake app or repackaged APK (App Check) | Rooted device | n/a | Android backup of app data (F18); screenshots and app switcher; API 26/27 devices allow cleartext by default | n/a | n/a |
| **Landing** | Defacement via repo compromise | n/a | n/a | n/a | n/a | n/a |
| **GitHub repo / CI** | Account takeover without 2FA | Force-push to `main`, which Render auto-deploys | Commit history | Public repo: owner email, infra names, `assets.zip` | n/a | Malicious PR workflow (no CI yet) |
| **Admin onboarding / imports** | Forged roster rows linking a stranger as guardian | 5,000-row import | No import audit | CSV contains every family's email | Large-import CPU | Importer creates `admin` rows (`validatePerson` accepts all ROLES) (C-AZ-7) |

---

## 5. Current-state findings (code review, 2026-11-26)

Already in place: Firebase tokens verified with revocation checks (`middleware/auth.js`); uid-first account binding plus a verified-email requirement; demo mode and missing-key boot guards (`config/guards.js`); AES-256-GCM on bodies, previews, excerpts and context (`utils/crypto.js`); a server-authoritative messaging policy (`utils/messagingPolicy.js`); escaped regex search (`utils/validate.js`); socket limits (`realtime/guard.js`); production access log without query strings (`app.js`); generic 5xx errors (`middleware/error.js`); stored notifications without message text (`services/messaging/send.js`); parent emails redacted of other kids' lines (`services/safetyEmail.js`); and security integration tests (`server/test/security.*`).

| ID | Sev | Finding | Evidence | Fix (control) |
|---|---|---|---|---|
| F1 | **Critical** | Anyone can take over an empty database. The first verified sign-in on an empty `users` collection becomes owner **admin**. A wiped prod DB (`npm run seed -- --fresh`, ransomware, a misconfigured `MONGODB_URI`) lets anyone with a Google account seize the school | `services/accounts/provision.js` `createBootstrapAdmin`; `seed/seed.js` lines 47-50 wipe with no environment guard | C-AU-1, C-OP-1 |
| F2 | **High** | No audit log for privileged access: admin reading any DM, parent reading child threads, safety alert views and decisions, role changes, guardian links, roster imports, document downloads | `controllers/messages/conversationController.js` `getConversation` (`me.role !== 'admin'` bypass); `controllers/adminController.js`; `controllers/familyController.js` | C-LG-1 |
| F3 | **High** | Guardian links and admin grants are silent and single-actor. Any admin can set `children`/`guardians` on any user (`createUser`, `updateUser`, `linkGuardians`) or `role: 'admin'`. No notice, reason or second approval | `adminController.js` `ADMIN_EDITABLE`; `onboardingController.js` `linkGuardians` | C-AZ-4, C-AZ-5 |
| F4 | **High** | Safety emails export restricted data: the flagged message text plus recent conversation lines (with names, for staff) are sent in plain email | `services/safetyEmail.js` `buildSafetyEmail` (`flagged`, `ctxLines`) | C-DP-2 |
| F5 | **High** | No Content-Security-Policy; Firebase refresh tokens sit in IndexedDB, so any XSS means account takeover | `app.js` `helmet({ contentSecurityPolicy: false, crossOriginOpenerPolicy: false, ... })` | C-WEB-1 |
| F6 | **High** | Documents: extension deny-list (`.html`/`.svg`/`.docm` allowed); files on Render's ephemeral disk (lost on restart, unencrypted); list/download ignore `classroom`; multer 1.4.5-lts.2 has public DoS advisories (fixed in 2.x) | `config/upload.js`; `controllers/documentController.js` | C-FU-1..4 |
| F7 | **High** | Staff can DM any student, and adult messages are not scanned | `utils/messagingPolicy.js` (`if (STAFF.includes(from.role)) return allow()`); `services/messaging/send.js` (scan only when `sender.role === 'student'`) | C-BL-1, C-AZ-3 |
| F8 | Medium | A push subscription can point at any `https://` URL, so the server POSTs to attacker-chosen hosts (blind SSRF / beaconing) | `controllers/notificationController.js` `parseSubscription` | C-IV-3 |
| F9 | Medium | `CLIENT_ORIGIN='*'` becomes `origin: true` with `credentials: true` (reflects any origin) for HTTP and Socket.IO; there is no production guard | `config/env.js` `corsOrigin` | C-CF-2 |
| F10 | Medium | Rate limiting is one in-memory 300 req/min/IP bucket for all of `/api`. Nothing per user for sending, searching, importing or uploading. `express.json({ limit: '2mb' })` applies everywhere | `app.js` | C-RL-1..3 |
| F11 | Medium | Field ciphertext has no key ID or version and no AAD, so rotation needs downtime and ciphertexts can be swapped between records. Decrypt failures return a placeholder silently | `utils/crypto.js` (`iv:tag:ct`) | C-CR-1, C-CR-2 |
| F12 | Medium | IP "hash" is unsalted SHA-256, which is reversible by enumerating IPv4 | `documentController.js` `hashValue(req.ip)`; `utils/crypto.js` `hashValue` | C-CR-3 |
| F13 | Medium | Safety alert `note` (staff free text about a child) is stored in plain text | `models/SafetyAlert.js` `note`; `safetyController.updateAlert` | C-CR-4 |
| F14 | Medium | Legacy v1 controllers skip validation (ticket `title`/`description` unbounded; `assignedTo` unchecked; `docType`/`classroom` trusted on upload; `req.params.id` not `assertId`-checked) | `controllers/ticketController.js`, `eventController.js`, `surveyController.js`, `documentController.js` | C-IV-2 |
| F15 | Medium | Owner's personal email hard-coded in the public repo | `seed/seed.js` `OWNER_ADMIN` | C-OP-1 |
| F16 | Medium | `docs/COMPLIANCE.md` claims "no student-to-student messaging" and "human review before delivery", but v2 allows student DMs and scans after delivery. That is a misrepresentation risk (FTC Illuminate order) | `docs/COMPLIANCE.md` vs `docs/API_V2.md` §1, §4 | C-GOV-1 |
| F17 | Medium | Render free web services block outbound SMTP ports (25/465/587), so `utils/mailer.js` safety emails fail. Free tier also spins down, restarts at will, and has no persistent disk | `render.yaml` `plan: free`; Render free-tier docs | Section 7.2 |
| F18 | Medium | Android: `allowBackup="true"` with empty `full-backup-content` / `data-extraction-rules` (everything backed up); no `networkSecurityConfig` (minSdk 26 allows cleartext on API 26-27); `isMinifyEnabled=false`; unused `logging-interceptor` dependency | `android/app/src/main/AndroidManifest.xml`, `res/xml/*.xml`, `app/build.gradle.kts` | C-AND-1..4 |
| F19 | Low | Error handler logs `req.originalUrl` (with query string) and whole error objects | `middleware/error.js` | C-ER-1 |
| F20 | Low | Student directory exposure: recipients search returns all reachable students to any student with a 1-character query | `controllers/messages/recipientController.js` | C-RL-2 |
| F21 | Info | Firebase web key in public `web/js/config.js`; `GoogleService-Info.plist` and `google-services.json` tracked in the iOS/Android repos. These are not secrets, but the keys **must** be restricted | Section 7.4 |
| F22 | Info | `ALLOWED_EMAIL_DOMAIN` is enforced only in the client (`web/js/auth.js` `enforceDomain`, `ios Config.allowedEmailDomain`), so it is not a control | C-AU-3 |

Not verified (needs dashboard access): Atlas DB user roles and IP list, Firebase provider and enumeration settings, API key restrictions, GitHub settings, whether a developer laptop `.env` points at the prod cluster, and whether `trust proxy = 1` yields the real client IP behind Render.

---

## 6. Control checklist (prioritized, mapped to OWASP ASVS)

ASVS references use **4.0.3** section numbers, with the **5.0** chapter in brackets where it differs. "Test" is the acceptance criterion. Server tests go in `server/test/*.test.js` (node:test + mongodb-memory-server, as existing).

### P0: before any real student data

| ID | Control | Tags | ASVS | Acceptance test |
|---|---|---|---|---|
| C-AU-1 | **Bootstrap allowlist.** Bootstrap admin creation only when `identity.email === env.bootstrapAdminEmail` (new env `BOOTSTRAP_ADMIN_EMAIL`, required in prod by `guards.js`). Otherwise an empty DB returns 403 | [server] | V4.1.1, V1.4 [V8] | Empty DB plus verified sign-in from another email gives 403 and 0 users. With matching email: 1 admin. Boot with `NODE_ENV=production` and no `BOOTSTRAP_ADMIN_EMAIL` exits 1 |
| C-OP-1 | **Seed safety.** `seed.js --fresh` refuses when `NODE_ENV=production` **or** the URI host is in `PROD_DB_HOSTS`, unless `--confirm=<db name>` is typed. Owner email comes from `BOOTSTRAP_ADMIN_EMAIL`, not a literal | [server] | V14.1 [V13] | Unit: `--fresh` with a prod-like URI throws before any `deleteMany`. `git grep -n '@gmail.com' server/src` is empty |
| C-LG-1 | **Audit log.** New `AuditEvent` collection: `{ at, actorId, actorRole, action, targetType, targetId, studentId?, reason?, ipHmac, requestId }`. Insert-only from code (no update/delete routes); TTL index 2 years (contract-driven). Log at least: `admin.dm.read`, `family.thread.read`, `safety.alert.read/update`, `user.role.change`, `user.guardian.link/unlink`, `user.deactivate/approve`, `roster.import`, `document.download`, `policy.update`, `school.update`. Admin UI view: `GET /api/admin/audit` (read-only, paginated) | [server] | V7.1.1-7.1.4, V7.2 [V16] | For each action, an integration test asserts exactly one AuditEvent with the right actor and target. No route can modify or delete AuditEvent (grep plus 404 tests) |
| C-AZ-4 | **Guardian-link safeguards.** On adding a guardian (`createUser`, `updateUser`, `linkGuardians`, roster import): (a) require `reason` (≤200 chars); (b) notify existing guardians **and** the student's homeroom teacher in-app and by email (no child data); (c) new link gets `familyAccessAfter = now + 24h`, and `/api/family/*` returns 403 until then (an admin can override with a second admin's approval); (d) audit | [server] | V4.1.3, V11.1 [V2.3] | Link parent P2 to student S: P1 and the teacher get notifications; P2 `GET /family/children/S/conversations` gives 403 for 24h (clock injected); an AuditEvent exists |
| C-AZ-5 | **Admin power hygiene.** Granting `admin` notifies all admins and is audited. An admin cannot demote or deactivate the last active admin or themselves. Admin reading a DM they are not in requires `?reason=` (≥10 chars), is audited, and adds a system note "An administrator reviewed this conversation" visible to participants' guardians (policy-configurable) | [server] [web] [ios] [android] | V4.1.3, V4.3.1 [V8] | Tests: last-admin demotion gives 409; DM read without reason gives 400; with reason gives 200 plus an AuditEvent |
| C-BL-1 | **Scan adult-to-student messages.** In `send.js`, scan when any participant (or channel audience) is a student, not only when the sender is. Use an adult-to-child grooming category in `utils/safety/rules.js` (secrecy, "don't tell your parents", moving off-platform, meeting requests, gifts, photo requests). Alerts route to admins plus the student's guardians, **never** to the sending adult: add `SafetyAlert.subjectAdult` and make `services/safetyScope.js` `alertScopeFilter` exclude `{ subjectAdult: viewer._id }` | [server] | V11.1.6 [V2.3] | A teacher-to-student message "this is our secret, delete the app and text me" creates a SafetyAlert with `escalate: true` and `subjectAdult = teacher`; that teacher's `GET /api/safety/alerts` does not include it; an admin's does |
| C-AZ-3 | **Teacher-to-student DM scope.** New school policy `messaging.staffStudentScope` = `own_classrooms` (default) or `school`. With `own_classrooms`, `canDirectMessage` allows a teacher to DM a student only via `studentIdsForTeacher`. Admins are exempt but audited | [server] | V4.1.3 [V8] | A teacher not assigned to S gets 403 on `POST /conversations {recipientId: S}`; the S's-classroom teacher gets 201 |
| C-DP-2 | **Pointer-only alert email.** Safety emails contain only: severity, category labels, student first name for staff (staff only), timestamp and an app link. No `flagged`, no context lines. Parent email says "A safety notice about your child is waiting in Saphron Sua." | [server] | V8.3.1, V8.3.4 [V14] | Snapshot test: the email text and HTML do not contain the message body or any context body (assert on a unique token in the test message) |
| C-WEB-1 | **CSP + COOP for `/app`** (see 6.1 for the exact policy). Ship as `Content-Security-Policy-Report-Only` for 1 week, then enforce. Remove inline `<script>` in `web/index.html` (move to `js/theme-boot.js`) or pin its `sha256` | [server] [web] | V14.4.3, V5.3 [V3.4] | `curl -sI https://<host>/app/` shows enforced CSP without `unsafe-inline`/`unsafe-eval` in `script-src`. Sign-in (Google popup, Microsoft, email) works. securityheaders.com grade ≥ A |
| C-CF-2 | **Prod CORS guard.** `guards.js`: in prod, error if `CLIENT_ORIGIN` is `*` or contains `http://`. Set it to the exact origins (`https://saphron-sua.onrender.com,https://<custom domain>`) | [server] [infra-manual] | V14.5.3 [V13] | Unit: `bootConfigProblems({nodeEnv:'production', clientOrigin:'*'})` returns an error. Request with `Origin: https://evil.example` gets no `Access-Control-Allow-Origin` |
| C-AU-2 | **Stronger auth for staff.** Server rejects `admin`/`teacher` sessions whose `signInProvider` is not `google.com` or `microsoft.com` (district SSO with district MFA), unless the school sets `auth.staffPasswordAllowed` and Firebase TOTP MFA is enrolled (`decoded.firebase.sign_in_second_factor`) | [server] [infra-manual] | V2.1, V2.8 [V6] | Teacher token with `sign_in_provider: 'password'` and no second factor gets 403 with a clear message; a `google.com` token gets 200 |
| C-FU-1 | **Upload hardening.** Upgrade to `multer@^2` (≥2.0.2). Use an allowlist: `.pdf .png .jpg .jpeg .docx` plus magic-byte check (`file-type`). Upload size 10 MB; per-user 20 uploads/day. Serve only with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and a server-set content type | [server] | V12.1, V12.2.1, V12.5.1 [V5] | `.html`, `.svg` and a renamed exe get 400; a valid PDF gets 201; download headers asserted; `npm audit --omit=dev` shows no multer advisory |
| C-SC-1 | **Dependency gate.** `npm ci` in Render build (`buildCommand: npm ci --omit=dev`). CI runs `npm audit --omit=dev --audit-level=high` and `npm test` on every PR | [server] [infra-manual] | V14.2.1, V10.3 [V15] | A PR introducing a known-vulnerable version fails CI |
| C-GOV-1 | **Truthful docs.** Rewrite `docs/COMPLIANCE.md` to match v2 behaviour (student DMs exist but are policy-gated; scanning is after delivery; current subprocessors). Add a public privacy notice listing data, purposes, retention and subprocessors | [landing] | V1.8 [V14] | Each claim maps to a code path; reviewed by counsel |

### P1: within 30 days of pilot

| ID | Control | Tags | ASVS | Acceptance test |
|---|---|---|---|---|
| C-RL-1 | Lower global JSON limit to `100kb`; mount `express.json({limit:'2mb'})` only on `/api/admin/roster/import` and `/api/admin/onboarding` | [server] | V13.1, V12.1.1 [V4] | 200 KB body on `/api/messages/...` gets 413 |
| C-RL-2 | **Per-user limits** (keyed by `req.user._id`, falling back to IP): send message 30/min and 500/day; start conversation 20/hour; recipients search 30/min with `q` ≥ 2 chars for students; roster import 5/hour; admin user writes 60/min; push subscribe 10/day. Use `express-rate-limit` with a `keyGenerator`. Log 429s with user ID | [server] | V11.1.4, V2.2.1 [V2.4] | 31st send in a minute gets 429; student `q='a'` gets 400 |
| C-RL-3 | **Socket handshake throttle**: per-IP 30 handshakes/min in `io.use` before token verification. Verify `trust proxy` so `req.ip`/`socket.handshake.address` is the client (deploy a temporary log of `req.ips` in staging) | [server] | V11.1.4 | 31st handshake from one IP gets `connect_error: rate limited` |
| C-IV-2 | Validate legacy controllers with existing helpers (`requireText`, `assertId`, `optionalQueryEnum`): ticket title ≤ 200, description ≤ 4000, `assignedTo` must be an admin ID; event, survey and document fields bounded; `classroom` and `docType` validated; `visibleToRoles` ⊆ ROLES | [server] | V5.1.3, V5.1.4 [V2.2] | Fuzz test: each field over max gives 400; a bad ObjectId gives 400, not 500 |
| C-IV-3 | Push endpoint host allowlist: `fcm.googleapis.com`, `*.push.services.mozilla.com`, `updates.push.services.mozilla.com`, `web.push.apple.com`, `*.notify.windows.com` | [server] | V12.6.1, V5.2.6 [V1] | `https://attacker.example/x` gets 400 |
| C-AZ-6 | Document authorization: list/download require role match **and** (no `classroom` or caller linked to it: teacher of it, student in it, parent of a student in it, or admin). Uploader must teach the `classroom` they set | [server] | V4.2.1 [V8] | Parent of a class-B child cannot list or download a class-A document (403/absent) |
| C-AZ-7 | Roster import: rows with `role: admin` rejected (admins created only via UI with C-AZ-5); guardian links from import follow C-AZ-4; import summary audited (row counts, no PII) | [server] | V4.1.3 | CSV row with role=admin gets a row error |
| C-FU-2 | Move documents off local disk to private object storage (e.g. Cloudflare R2 or S3 with SSE, bucket private, signed GET URLs with ≤60s TTL, or stream through API). Remove `server/uploads` reliance | [server] [infra-manual] | V12.4.1 | Restarting the Render instance keeps documents; bucket listing without credentials gets 403 |
| C-CR-1 | **Versioned field encryption.** Format `v2:<kid>:<iv>:<tag>:<ct>`; `FIELD_ENCRYPTION_KEYS` = `kid1:hex,kid2:hex`; `FIELD_ENCRYPTION_ACTIVE_KID=kid2`. Decrypt by kid; legacy `iv:tag:ct` = `kid0` (the current `FIELD_ENCRYPTION_KEY`). AAD = `${collection}:${_id}:${field}`. Add `scripts/reencrypt.js` (batched, resumable, dry-run). Decrypt failure logs a counter (no plaintext) | [server] | V6.2.1, V6.4.1, V6.4.2 [V11] | Encrypt with k1, rotate to k2, re-encrypt: all rows have `kid=k2`, plaintext unchanged. Swapping ciphertext between two messages fails auth |
| C-CR-3 | Replace IP SHA-256 with `HMAC-SHA256(IP_HASH_PEPPER, ip)`; pepper in env | [server] | V6.2.1 | Same IP gives a different value when the pepper differs; no raw `createHash('sha256').update(ip)` remains |
| C-CR-4 | Encrypt `SafetyAlert.note`, `Ticket.description/history.note` (may hold child info) with the same keyring | [server] | V6.1.1 [V14] | DB row shows the `v2:` prefix |
| C-ER-1 | Error handler logs `method`, path without query, status, `requestId`, `err.name`, `err.message` (no full objects, no bodies); add `X-Request-Id` | [server] | V7.1.1, V7.4.1 [V16] | Log line for a forced 500 contains no `?` query |
| C-LG-2 | Security event logging (structured JSON): auth failures (401/403 counts per uid/IP), 429s, admin actions; ship to a log drain with ≤30-day retention; alert on >50 auth failures/5 min, any `user.role.change` to admin, any `roster.import` | [server] [infra-manual] | V7.1.3, V7.2.1 | Synthetic burst triggers alert email |
| C-WEB-2 | Other headers via helmet: `Strict-Transport-Security: max-age=31536000; includeSubDomains` (only after the custom domain is final), `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `X-Frame-Options: DENY` (CSP `frame-ancestors 'none'`), `X-Robots-Tag: noindex` on `/app` and `/api` | [server] | V14.4 [V3.4] | `curl -sI` checks each header |
| C-WEB-3 | Self-host fonts (Work Sans, Open Sans, Space Mono) under `web/assets/fonts` and `landing/assets/fonts` so children's IPs do not go to Google Fonts; then drop the fonts origins from CSP | [web] [landing] | V8.3 [V14] | No request to `fonts.googleapis.com` in DevTools |
| C-SE-1 | Deactivate or delete also calls `admin.auth().revokeRefreshTokens(uid)` and `updateUser(uid,{disabled:true})`; staff idle timeout: web re-auth after 30 min idle on admin pages | [server] [web] | V3.3.1, V3.3.4 [V7] | After deactivation, an old ID token gets 401 (revoked) even before the DB check |
| C-DP-1 | **Retention jobs** (daily, `server/src/jobs/retention.js`, run in process): messages and conversations of withdrawn students deleted at most 30 days after deactivation; DMs older than the school-set window (default 1 school year + 30 days) purged; SafetyAlert resolved > 1 year deleted (or exported to the school first); Notifications > 90 days; AuditEvent 2 years; push subscriptions unused 90 days. "Delete student" admin action cascades | [server] | V8.3.8 [V14] | Clock-injected test: items past their window are gone, younger items remain |
| C-DP-3 | Lock-screen privacy: default `delivery.preview` OFF for student accounts and for any notification about a student; push and socket `livePreview` stays opt-in for adults | [server] [ios] [android] [web] | V8.2 | New student settings have `delivery.preview=false` |
| C-AND-1 | Android: `android:allowBackup="false"`, `android:fullBackupContent="false"`; `data_extraction_rules.xml` excludes all domains for both `cloud-backup` and `device-transfer` | [android] | V8.2.1 (MASVS-STORAGE-2) | `adb shell bmgr backupnow <pkg>` backs up nothing |
| C-AND-2 | `res/xml/network_security_config.xml` with `<base-config cleartextTrafficPermitted="false">` plus system trust anchors only; reference it in the manifest | [android] | V9.1.1 (MASVS-NETWORK-1) | Pointing `API_BASE_URL` at `http://` fails |
| C-IOS-1 | iOS: no ATS exceptions (keep); privacy cover view on `scenePhase == .inactive`; `.privacySensitive()` on message bubbles; confirm the Firebase Auth Keychain item is `AfterFirstUnlockThisDeviceOnly` (set `Auth.auth().useUserAccessGroup` only if sharing); no message caching to disk without `NSFileProtectionComplete` | [ios] | V8.2 (MASVS-STORAGE/PLATFORM) | App-switcher snapshot shows the cover; `plutil` of Info.plist has no `NSAppTransportSecurity` exceptions |
| C-AND-3 | Android: `FLAG_SECURE` on message, family and safety screens (configurable for admins); R8 on (`isMinifyEnabled = true`) with Firebase/OkHttp keep rules; remove unused `okhttp3:logging-interceptor` | [android] | V14.3 | Screenshot of conversation screen is black; release APK is minified |
| C-AU-3 | Server-side domain policy: `School.emailDomain` + `School.restrictStaffDomain` means admin/teacher accounts must match the domain (server check in `resolveUser`); remove reliance on client `ALLOWED_EMAIL_DOMAIN` | [server] | V4.1.1 | Teacher with gmail.com when domain is set gets 403 |
| C-FB-5 | Firebase App Check: web reCAPTCHA Enterprise, iOS App Attest, Android Play Integrity; enforce on Firebase Auth; server verifies `X-Firebase-AppCheck` on `/api/*` in monitor mode first, then enforce for mobile | [web] [ios] [android] [server] [infra-manual] | V13.1 | Requests without an App Check token are counted for 1 week, then rejected (mobile) |

### P2: within 90 days

| ID | Control | Tags | ASVS |
|---|---|---|---|
| C-TEST-1 | Security regression suite: an authorization matrix test (every route by every role, generated from `routes/*.js`), IDOR tests for every `:id` route, socket fuzzing of payloads; coverage ≥80% on `middleware/`, `services/messaging/`, `utils/messagingPolicy.js` | [server] | V1.1, V4 |
| C-SC-2 | CodeQL (default setup), Dependabot version updates weekly (npm `/`, `/server`; gradle; swift; github-actions), Actions pinned to commit SHA, no auto-merge | [infra-manual] | V10.3, V14.2 [V15] |
| C-SC-3 | Vendor or self-host the Firebase web SDK (`web/js/vendor/firebase-*.js` from the npm package, checksummed) so `script-src 'self'` only | [web] | V14.2.3 |
| C-CR-5 | Envelope encryption: data keys wrapped by a cloud KMS key (GCP KMS in the Firebase project); Render holds only a KMS-scoped service account | [server] [infra-manual] | V6.4.1 |
| C-GOV-2 | Annual risk assessment and written information security program (required by the amended COPPA Rule, §312.8, compliance date 2026-04-22); written retention policy published in the privacy notice (§312.10); vendor written assurances | [infra-manual] | V1.1 |
| C-GOV-3 | External penetration test before the second school; `SECURITY.md` with disclosure address; GitHub private vulnerability reporting | [infra-manual] | V1.1 |
| C-BL-2 | Off-platform / PII leak detector for students (phone numbers, addresses, social handles) with soft block plus guardian notice | [server] | V11.1 |
| C-OPS-1 | Restore drill each term: restore latest backup into a scratch cluster, run `scripts/verify-restore.js` (counts plus decrypt sample) | [infra-manual] | V8.1.6 [V14] |

### 6.1 Exact CSP for `/app` (C-WEB-1)

Set in `app.js` for `/app` (and a stricter one for `/`):

```
default-src 'self';
script-src 'self' https://www.gstatic.com https://apis.google.com;
connect-src 'self' wss://<host> https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firebaseinstallations.googleapis.com https://content-firebaseappcheck.googleapis.com;
frame-src https://saphron-sua.firebaseapp.com https://accounts.google.com https://login.microsoftonline.com;
img-src 'self' data: https://lh3.googleusercontent.com https://graph.microsoft.com;
style-src 'self' https://fonts.googleapis.com;      # drop after C-WEB-3
font-src 'self' https://fonts.gstatic.com;          # drop after C-WEB-3
object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests;
report-uri /api/csp-report   # rate-limited, logs directive + blocked-uri only
```

Notes:
- `apis.google.com` and the `frame-src` hosts are required by Firebase `signInWithPopup`/`signInWithRedirect`.
- Add the custom domain's `wss://` when DNS moves.
- If inline `style="..."` attributes remain (`web/js/views/documents.js` uses `style:`), either move them to CSS classes or add `style-src-attr 'unsafe-inline'`. That is far less risky than inline script.
- Landing (`/`): `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'`. Move the inline script at `landing/index.html:12` to a file.

---

## 7. Infrastructure configuration (exact settings)

### 7.1 MongoDB Atlas `[infra-manual]`

1. **Separate projects:** `saphron-prod` and `saphron-dev`. Developer laptops (`server/.env`) use **dev only**. Never put the prod URI in a local `.env`.
2. **Tier:** M0 cannot do database auditing, cannot download logs, has no private endpoints, and has backups only as a private preview. Before a real school's data: move prod to at least **M10** (Cloud Backup with continuous/PITR, database auditing, Access Tracking, log download). Interim on M0: a weekly `mongodump --gzip --archive` to encrypted storage, run from a trusted machine and encrypted with `age` before upload; keep 4 copies; do the restore drill (C-OPS-1).
3. **Database users** (Database Access):
   - `sua_app_prod`: SCRAM, auto-generated 32+ char password, **Specific Privileges: `readWrite@saphron_sua`** only (no `atlasAdmin`, no `readWriteAnyDatabase`). Restrict to the prod cluster ("Restrict access to specific clusters").
   - `sua_backup_prod`: `read@saphron_sua`, temporary user (Atlas "temporary user", ≤ 7 days) created only for dump or restore sessions.
   - No human uses the app user. Humans use Atlas UI with org SSO or MFA.
4. **Network Access:**
   - Prod project: add the Render region's **Outbound** CIDRs (service → Connect → Outbound). These are shared with every Render customer in that region, so they narrow exposure but do not authenticate. Password strength and C-CR-1 still matter.
   - **No `0.0.0.0/0`** in prod. Developer IPs only as *temporary* entries (≤ 7 days).
   - Upgrade path: Render paid tier with **dedicated outbound IPs**, or Atlas M10 with private endpoints if moving hosts.
5. **TLS:** Atlas enforces TLS; set minimum TLS 1.2 (Cluster → Additional Settings → Minimum TLS Protocol Version) and keep `mongodb+srv` URIs.
6. **Org security:** require MFA for all Atlas users (Organization Settings → Require Multi-Factor Authentication); enable the **Atlas UI IP Access List** for the org; at most 2 Org Owners; enable the activity feed and alerts (user created, IP list changed, DB user changed, connections > 400 on M0).
7. **Disable unused surfaces:** no Atlas Data API, no HTTPS endpoints, no App Services apps in the prod project (the Data API was deprecated; confirm none exist). No Charts dashboards that bypass app authorization. Do not enable "Sample Data".
8. **Encryption at rest:** Atlas encrypts storage by default; app-level field encryption (C-CR-1) is the control that matters for message bodies. Customer-managed keys need M10+.
9. **Region:** US region nearest Render (e.g. AWS `us-east-1` with Render Virginia, or `us-west-2` with Render Oregon) for data residency and latency.

### 7.2 Render `[infra-manual]`

1. **Plan:** move off **Free** before production. Free blocks outbound SMTP 25/465/587 (alerts never send), spins down after 15 min, restarts at will, and has no persistent disk. Use **Starter** or higher. If email must work on free, switch `utils/mailer.js` to an HTTPS email API (Postmark, SES, Mailgun) with a DPA.
2. **Region:** the same region as Atlas (US).
3. **Env vars** (all `sync: false`, already in `render.yaml`): `NODE_ENV=production`, `DEMO_MODE=false`, `ALLOW_SELF_SIGNUP=false` until approval workflow review, `CLIENT_ORIGIN=https://<exact origins>`, `MONGODB_URI`, `FIELD_ENCRYPTION_KEY` (later `FIELD_ENCRYPTION_KEYS` plus `FIELD_ENCRYPTION_ACTIVE_KID`), `BOOTSTRAP_ADMIN_EMAIL`, `IP_HASH_PEPPER`, `FIREBASE_*`, SMTP or mail API key, `VAPID_*`, `APP_URL`.
4. **Secret files** instead of a multi-line env var if preferred: upload the Firebase service account JSON as Secret File `firebase-sa.json` (readable at `/etc/secrets/firebase-sa.json`). Teach `config/firebase.js` to read `FIREBASE_SA_PATH`, and never commit `server/serviceAccountKey.json` (gitignored today, good).
5. **Health check:** `healthCheckPath: /api/health` (already). Keep it unauthenticated and minimal; do not add version or commit info.
6. **Build:** `buildCommand: npm ci --omit=dev`; Node version pinned (`engines.node: "20.x"` or `22.x`, the LTS line, plus `.node-version`).
7. **Deploys:** auto-deploy only from protected `main`. Enable "Deploy previews" only for a non-prod environment with dev secrets.
8. **Account:** MFA on every Render login. The workspace has only the people who need it (members can read env vars). Review the members list monthly.
9. **Custom domain + TLS:** use a school-recognizable domain (e.g. `sua.saphron.org`), then update Firebase authorized domains, the CSP, CORS and the mobile `apiBaseURL`.

### 7.3 Firebase Authentication `[infra-manual]`

1. **Authorized domains** (Authentication → Settings): prod project contains only `saphron-sua.firebaseapp.com`, `saphron-sua.onrender.com` and the custom domain. Remove `localhost`, and use a separate `saphron-sua-dev` Firebase project for local work.
2. **Email enumeration protection:** ON (default only for projects created on or after 2023-09-15; verify under Authentication → Settings → User actions).
3. **Providers:** enable only Google, Microsoft and Email/Password. Disable Anonymous, Phone, GitHub, Facebook, Twitter/X, Apple (unless the iOS App Store requires Sign in with Apple; it does not when only Google/Microsoft/email are offered for an education app, but confirm against current App Store guidelines).
4. **Email/Password:**
   - Require email verification (server already enforces it for binding).
   - Password policy (Identity Platform): enforcement **Require**, minimum length **12**, force upgrade on sign-in.
   - Disable "Email link (passwordless)" unless used.
5. **Account creation:** keep "Enable create (sign-up)" only if parents self-register passwords. Consider an Identity Platform **blocking function** (`beforeUserCreated`) that rejects emails not pre-provisioned by a school admin (matching C-AU-1/C-AU-3).
6. **MFA:** enable TOTP MFA (Identity Platform) for admins who do not use district SSO (C-AU-2).
7. **App Check:** register web (reCAPTCHA Enterprise), iOS (App Attest + DeviceCheck fallback) and Android (Play Integrity). Monitor 1-2 weeks, then **Enforce** for Authentication.
8. **Service accounts:** one Admin SDK service account for prod with the minimal role needed for `verifyIdToken` and `revokeRefreshTokens` ("Firebase Authentication Admin"), not the default "Editor". Delete unused keys; list keys quarterly.
9. **Templates:** customize the action-email sender domain (SPF/DKIM via custom domain) so password-reset mail is not easy to spoof.
10. **Audit:** enable Cloud Audit Logs (Admin Activity is on by default; turn on Data Access for Identity Toolkit if budget allows).

### 7.4 Google Cloud API keys (Firebase project) `[infra-manual]`

Credentials page → one key per platform (create separate keys if they are currently shared):

| Key | Application restriction | API restriction (allowlist) |
|---|---|---|
| Web (`web/js/config.js`) | **Websites:** `https://saphron-sua.onrender.com/*`, `https://<custom-domain>/*`, `https://saphron-sua.firebaseapp.com/*` | Identity Toolkit API, Token Service API, Firebase Installations API, Firebase App Check API |
| iOS (`GoogleService-Info.plist`) | **iOS apps:** bundle ID of the Saphron Sua app | Identity Toolkit API, Token Service API, Firebase Installations API, Firebase App Check API, FCM Registration API (if native push is added) |
| Android (`google-services.json`) | **Android apps:** package `com.gkanakadandi.saphronsua` plus SHA-1 of the **Play App Signing** cert plus the upload cert (and the debug cert only in the dev project) | Same as iOS |

Also:
- Delete any unrestricted "Browser key (auto created)" or "Server key".
- Never enable Generative Language / Gemini APIs on these keys (Principle 5).
- Set per-API quotas and a billing budget alert (e.g. $10).

### 7.5 GitHub `[infra-manual]`

1. **Visibility:** the website repo is public. Keep it public only if that is a deliberate transparency choice. Otherwise make it private.
   - Make `Saphron-Sua-iOS` and `Saphron-Sua-Android` private unless there is a reason not to (they contain restricted-but-identifying Firebase config).
   - Remove the owner email from `seed.js` (C-OP-1).
   - Confirm `assets.zip` contains only brand assets.
2. **Account:** 2FA (passkey/TOTP) on the owner account. No personal access tokens with `repo` scope lying around (fine-grained PATs, 30-day expiry).
3. **Code security** (Settings → Code security): Secret scanning **ON**, Push protection **ON**, Dependabot alerts **ON**, Dependabot security updates **ON**, Dependabot version updates via `.github/dependabot.yml` (npm `/` and `/server`, weekly; `github-actions`, monthly), CodeQL default setup **ON**, Private vulnerability reporting **ON**.
4. **Ruleset on `main`:** require a PR; require status checks `test`, `audit`, `codeql`; block force pushes and deletion; require linear history; restrict bypass to the owner (with Render auto-deploy from `main`, an unreviewed push is a prod deploy).
5. **CI** (`.github/workflows/ci.yml`): `npm ci`, `npm test`, `npm audit --omit=dev --audit-level=high`, eslint. Actions pinned to commit SHAs, `permissions: contents: read`, no `pull_request_target`.
6. **History check:** done in this review. No `.env`, service account or private key has ever been committed to the website repo (the URIs in `docs/SETUP_GUIDE.md` history are placeholders). Re-run with `gitleaks detect` in CI.
7. **Commit workflow:** commits and pushes go through the owner's Cowork handoff. Claude Code prepares changes only. No AI attribution trailers.

### 7.6 Email (SMTP or API) `[infra-manual]`

- Use a provider with a signed DPA. Send from a subdomain (`alerts.saphron.org`) with SPF, DKIM and DMARC `p=quarantine`, later `p=reject`.
- Use a sending-only API key (no account-admin scope).
- Turn off open/click tracking (tracking pixels on children's alerts).

### 7.7 Web push / native push

- Generate VAPID keys once per environment and store them in Render.
- Set `VAPID_SUBJECT=mailto:security@saphron.org`.
- Payloads carry no message text unless the recipient opted into previews (C-DP-3).
- For future native APNs/FCM: payloads are pointer-only, `mutable-content` fetches details after unlock.

---

## 8. Native app specifics

**iOS** (`../ios/Saphron Sua`)
- Firebase Auth keeps tokens in the Keychain (good).
- No ATS exceptions in `ios/Info.plist` (good). Keep it that way. Do not add `NSAllowsArbitraryLoads`.
- Add a privacy cover in the app switcher (C-IOS-1).
- Ensure `URLSession.shared` is not used with a custom `URLCache` that caches API JSON to disk. Use `.ephemeral` configuration for API calls with message bodies, or set `Cache-Control: no-store` on `/api` responses server-side (add in `app.js`).
- Do not persist decrypted messages. If an offline cache is added, use `FileProtectionType.complete`.
- Do not log tokens or bodies (`os_log` with `.private`).
- `Config.apiBaseURL` HTTPS only. Move to the custom domain when DNS is live.

**Android** (`../android/app`)
- Apply C-AND-1 (backup), C-AND-2 (network config) and C-AND-3 (FLAG_SECURE, R8, remove logging-interceptor).
- Firebase stores auth state in app-private storage. If any app-level token or cache is added, use Jetpack DataStore with Tink (EncryptedSharedPreferences is deprecated in `security-crypto` 1.1.0) or Android Keystore-wrapped keys.
- `MainActivity` is the only exported component (good). Keep any future deep-link activities `exported` with verified App Links only.

**Both**
- Add App Check (C-FB-5) and `Cache-Control: no-store` on API responses.
- Staff re-auth after idle (C-SE-1).
- Release signing keys live in Play App Signing and the Apple account, never in the repo (`*.jks` gitignored: good).

---

## 9. Incident response

### 9.1 Roles and first hour

- **Incident lead:** engineering owner. **Comms:** Saphron Initiative director. **School contact:** each district's designated privacy officer (record names in each DPA).
- **Severity levels:**
  - **SEV1:** confirmed or likely access to restricted data or secrets.
  - **SEV2:** exposure without evidence of access, or an account takeover of staff.
  - **SEV3:** vulnerability with no exposure.
- **First hour (SEV1/2):**
  1. Open a private incident log (timestamped, facts only).
  2. Contain: disable the affected accounts (`admin.auth().updateUser(uid,{disabled:true})` plus `revokeRefreshTokens`, then `PATCH /api/admin/users/:id {isActive:false}`) and rotate the exposed secret (9.2).
  3. Preserve evidence: export Render logs, the Atlas activity feed and AuditEvent rows before any rollback.
  4. Do **not** pay or negotiate with extortionists without counsel and law enforcement (FBI IC3). PowerSchool paid and districts were still extorted later.

### 9.2 Key rotation runbooks

**FIELD_ENCRYPTION_KEY** (needs C-CR-1 first; until then, rotation requires a maintenance window)
1. Generate the new key: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Never paste it in chat or tickets.
2. Render: set `FIELD_ENCRYPTION_KEYS="k1:<old>,k2:<new>"`, `FIELD_ENCRYPTION_ACTIVE_KID=k2` and deploy. New writes use k2; reads accept both.
3. Run `node scripts/reencrypt.js --dry-run`, then live (batches of 500, resumable by `_id`). It covers Message.body, Conversation.lastMessagePreview, SafetyAlert.excerpt/context/note and Ticket fields.
4. Verify: `scripts/reencrypt.js --verify` reports 0 rows with `kid != k2` and decrypts a 1% sample.
5. Remove k1 from `FIELD_ENCRYPTION_KEYS` and deploy. Destroy the old key copies (password manager entry archived with a destruction date).
6. If the key leaked *and* a DB dump leaked: treat every encrypted field as disclosed (notification duty, 9.4). Rotation protects only future dumps.

**Firebase service account**
1. GCP → IAM → Service Accounts → create a new key (or a new account with the minimal role).
2. Update Render (`FIREBASE_PRIVATE_KEY`/`CLIENT_EMAIL` or the secret file) and deploy.
3. Confirm `/api/auth/me` works.
4. **Delete the old key** and check Cloud Audit Logs for use of the old key ID since the exposure date.

**Mongo password**
1. Atlas → Database Access → `sua_app_prod` → Edit → Autogenerate new password.
2. Update `MONGODB_URI` in Render. The service reconnects (`connectWithRetry`), so expect seconds of 503s.
3. Review the Atlas activity feed (and the M10+ audit log) for unknown IPs.
4. If credential theft is suspected: also tighten the IP list and rotate the field key (9.2 above).

**SMTP / mail API key:** revoke at the provider, issue a sending-only key, update Render, send a test alert to a staff test account, and review the provider's sent log for unknown messages (phishing using our domain).

**VAPID keys:** rotating invalidates all browser push subscriptions. Rotate only on compromise, clear `pushSubscriptions`, and the clients re-subscribe on next load.

**Firebase API key** (not secret): if abused, add or tighten restrictions (7.4). Rotating requires shipping new mobile builds, so restrictions are the first lever.

**User sessions (mass):** script `revokeRefreshTokens` for all staff UIDs. Sockets drop on next event because `checkRevoked` fails on reconnect.

### 9.3 Recovery

- Restore from backup into a **new** cluster.
- Point a staging Render service at it and verify (counts plus decrypt sample).
- Then switch `MONGODB_URI`.
- Re-run `scripts/reencrypt.js --verify`.
- Post-incident review within 10 days, with the control gaps added to Section 6.

### 9.4 Breach notification duties (student data)

Use the **shortest** applicable deadline. The school or district is usually the party that notifies families; Saphron, as vendor, notifies the school.

| Source | Duty (summary) |
|---|---|
| **District DPA / contract** (e.g. Student Data Privacy Consortium NDPA, state DPAs) | Usually the tightest clock. Record each contract's deadline in a table here when signed |
| **NY Education Law §2-d / 8 NYCRR Part 121** (if any NY school) | Third-party contractor notifies the educational agency **within 7 calendar days** of discovery (§121.10). The agency notifies affected parents/eligible students within **60 calendar days**. The contractor reimburses notification costs when at fault. Civil penalties apply |
| **State breach and student-privacy laws** (e.g. California SOPIPA plus Civ. Code §1798.82; others vary) | SOPIPA requires reasonable security and deletion on request. Breach statutes define which data elements trigger notice. Counsel decides per state |
| **FERPA** | Applies to the school. The vendor acts as a "school official" under the contract. Unauthorized disclosure must be reported to the school so it can meet its obligations and record the disclosure |
| **COPPA (amended Rule, compliance 2026-04-22)** | Requires a written information security program, annual risk assessment, a written retention policy and vendor assurances. A breach is evidence for enforcement (see the FTC v. Illuminate order: security program, data minimization, notify the FTC when notifying other government bodies) |
| **Law enforcement** | FBI IC3 for extortion or ransomware. Local law enforcement plus NCMEC CyberTipline if the incident involves child exploitation material or grooming |

Notification content:
- What happened, when, which data classes (Section 3 terms), and how many students and families.
- What we did.
- What families should do (they should watch for phishing that uses school names; there are no passwords for us to reset unless email/password accounts were involved).
- A contact.
- Never include the leaked data itself in the notice.

---

## 10. Sequencing

1. **Week 1 (P0 code):** C-AU-1, C-OP-1, C-CF-2, C-DP-2, C-FU-1 (multer upgrade plus allowlist), C-BL-1, C-AZ-3, C-LG-1 (schema plus the first 6 actions), C-WEB-1 (report-only).
2. **Week 1 (dashboards):**
   - Atlas: separate projects, least-privilege user, no 0.0.0.0/0, MFA.
   - Firebase: authorized domains, enumeration protection, providers, password policy.
   - API key restrictions.
   - GitHub: secret scanning, push protection, Dependabot, CodeQL, ruleset.
   - Render: MFA, plan upgrade decision, `npm ci`.
3. **Week 2:** C-AZ-4, C-AZ-5, C-AU-2, C-WEB-1 enforce, C-GOV-1 docs rewrite. Pilot go/no-go: all P0 green.
4. **Days 15-30:** P1 items. Do C-CR-1 before the first key rotation is ever needed.
5. **Days 30-90:** P2 items, external pen test, COPPA program documents, the first restore drill.

---

## 11. Sources

- OWASP ASVS 4.0.3 and 5.0: https://owasp.org/www-project-application-security-verification-standard/
- OWASP Cheat Sheets (CSP, WebSocket Security, Logging, File Upload, Authorization): https://cheatsheetseries.owasp.org/
- Socket.IO server options / CORS: https://socket.io/docs/v4/handling-cors/ ; OWASP WebSocket Security Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet
- Firebase API keys (not secret, restrict, App Check): https://firebase.google.com/docs/projects/api-keys
- Email enumeration protection (default on for projects created on or after 2023-09-15): https://cloud.google.com/identity-platform/docs/admin/email-enumeration-protection
- Atlas Free cluster limitations (no auditing, no log download, no private endpoints, backup preview only): https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/
- Atlas IP access list (temporary entries ≤ 7 days, UI IP access list): https://www.mongodb.com/docs/atlas/security/ip-access-list/
- Render free tier (spin-down, ephemeral FS, SMTP ports blocked): https://render.com/docs/free
- Render outbound IPs (shared per region; dedicated IPs): https://render.com/docs/outbound-ip-addresses
- Render secrets: https://render.com/articles/how-render-handles-secrets-and-environment-variables
- PowerSchool 2024 breach (compromised credential, support portal without MFA, remote-support export): https://techcrunch.com/2025/02/03/what-powerschool-isnt-saying-about-its-massive-student-data-breach ; https://www.securityweek.com/powerschool-portal-compromised-months-before-massive-data-breach/
- FTC v. Illuminate Education (plaintext student data, delayed notice; order requires security program and data minimization): https://www.ftc.gov/news-events/news/press-releases/2025/12/ftc-takes-action-against-education-technology-provider-failing-secure-students-personal-data
- Raptor Technologies 2024 exposure (unprotected storage, ~4M school safety records): https://www.k12dive.com/news/raptor-technologies-school-safety-data-leak/704790/
- Amended COPPA Rule (Fed. Reg. 2025-04-22; compliance 2026-04-22; §312.8 security program, §312.10 retention): https://www.federalregister.gov/documents/2025/04/22/2025-05904/childrens-online-privacy-protection-rule
- NY 8 NYCRR §121.10 (7-day contractor notice; 60-day parent notice): https://regulations.justia.com/states/new-york/title-8/chapter-ii/subchapter-e/part-121/section-121-10/
- OWASP MASVS (mobile storage and network): https://mas.owasp.org/MASVS/

---

## 12. Field encryption key rotation (no downtime)

Implemented by C-CR-1 (`server/src/utils/crypto.js`, `server/src/config/keyring.js`, `server/scripts/reencrypt.js`).

**Format.** New ciphertexts are `v2:<keyId>:<iv>:<tag>:<ciphertext>` (base64 parts), AES-256-GCM, with associated data `<collection>.<field>` (e.g. `messages.body`, `safetyalerts.note`). A ciphertext copied into another field or collection fails to decrypt. Legacy rows (`<iv>:<tag>:<ciphertext>`, no AAD) are still read and are decrypted with key `k1`.

**Keyring.** `FIELD_ENCRYPTION_KEYS="k2:<hex>,k1:<hex>"`: the **first** entry encrypts all new data; every listed key decrypts. If `FIELD_ENCRYPTION_KEYS` is unset, `FIELD_ENCRYPTION_KEY` is used as `k1`. Key ids are 1-16 characters `[A-Za-z0-9_-]`. The production boot guard refuses a malformed ring, duplicate ids or the all-zero placeholder.

**Runbook.**
1. Generate the new key on a trusted machine: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Never paste it into chat, tickets or git.
2. In Render set `FIELD_ENCRYPTION_KEYS="k2:<new>,k1:<old>"` (keep `FIELD_ENCRYPTION_KEY` as is or remove it) and deploy. New writes use `k2`; old rows keep reading with `k1`. No downtime.
3. From a trusted machine with the production env loaded (or a Render shell): `npm run reencrypt -- --dry-run` (counts per field), then `npm run reencrypt` (batches of 500 by `_id`, resumable: re-running skips rows already on the active key). Fields: `messages.body`, `conversations.lastMessagePreview`, `safetyalerts.excerpt|context|note`.
4. Verify: `npm run reencrypt -- --verify` exits 0 when no row is left on an old key. Spot-check a conversation and a safety alert in the app.
5. Remove `k1` from `FIELD_ENCRYPTION_KEYS` and deploy. Archive the old key with a destruction date.
6. If a key leaked together with a database dump, treat every field encrypted with it as disclosed (9.4); rotation only protects future dumps.

## 13. Implementation status (server, 2026-11-26)

Done in code with regression tests (`server/test/security.*.test.js`, `ops.unit.test.js`): C-AU-1 (`BOOTSTRAP_ADMIN_EMAILS`), C-OP-1 (seed guard, no literal owner email), C-LG-1 (`AuditLog`, `GET /api/admin/audit`, 400-day TTL), C-AZ-4 (reason, notices to existing guardians/teachers/admins, 24 h family-view hold; the second-admin override is not built), C-AZ-5 (last-admin and self-demotion guards, admin-grant reason + notice, break-glass reason for admin DM reads; the participant-visible system note is not built), C-BL-1 (adult-to-student scanning with `subjectAdult`), C-AZ-3 (`School.staffStudentScope`, default `own_classrooms`), C-DP-2 as a switch (`SAFETY_EMAIL_DETAIL`, default `full` per product owner), C-WEB-1 (enforced CSP, report endpoint), C-WEB-2, C-CF-2, C-AU-2 (behind `STAFF_SSO_REQUIRED`, default off), C-FU-1/C-FU-2 (multer 2, allowlist + magic bytes, 10 MB, GridFS), C-SC-1 (`npm ci --omit=dev`, Node 22 pin), C-RL-1/2/3, C-IV-2, C-IV-3, C-AZ-6, C-AZ-7, C-CR-1, C-CR-3, C-CR-4 (safety notes; ticket text not yet), C-ER-1 (+ `X-Request-Id`), C-SE-1 (server side: deactivation revokes and disables the Firebase user), C-DP-3, part of C-DP-1 (notification and audit TTLs only).

Not done (needs product decisions, clients or dashboards): C-AU-3 (server-side staff email domain), C-FB-5 (App Check), C-LG-2 (log drain + alerting), the rest of C-DP-1 (purge jobs), C-CR-5 (KMS), Render plan upgrade, all `[infra-manual]` items in section 7.
