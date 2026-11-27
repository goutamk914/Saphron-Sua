# Saphron Sua — API v2 contract (messaging, safety, settings, onboarding)

Single source of truth for the server, the web app (`web/`), iOS (`ios/`) and Android (`android/`).
All v1 endpoints keep working (native apps in the field depend on them). Auth: `Authorization: Bearer <Firebase ID token | demo:<email>>`.
Errors: `{ "error": "message" }` with an HTTP status. IDs are Mongo ObjectId strings. Dates are ISO-8601 strings.

## 1. Roles and messaging rules (server-enforced in `server/src/utils/messagingPolicy.js`)

| From \ To | student | parent | teacher | admin |
|-----------|---------|--------|---------|-------|
| student   | yes, same org (unless restricted) | **own parents only** | yes | yes |
| parent    | **own children only** | no | yes | yes |
| teacher   | yes | yes | yes | yes |
| admin     | yes | yes | yes | yes |

- Group chats: any user may create one if they can DM **every** member. A student's group may contain students (same org), teachers, admins and **only that student's own parents**. A parent's group may contain teachers, admins and their own children.
- Restrictions (`dm.students`, `groups.create`) can be switched off per role by an admin policy or per child by a parent (see §5). Restricted → `403`.
- Parent↔teacher / parent↔admin threads never include students, so students never see them.
- Every student automatically has an empty DM thread with each of their classroom teachers (`isSystem: true`), created when a student is placed in a classroom.
- **Messages are delivered immediately.** No approval queue. Student messages are scanned by the safety engine after delivery (§4).

## 2. Conversations

`Conversation` shape returned by the API:
```json
{ "_id": "…", "type": "dm|group|channel|broadcast", "name": "string (group/channel)", "description": "",
  "participants": [{ "_id": "…", "displayName": "…", "role": "student", "photoURL": "" }],
  "others": [ /* participants minus me */ ], "admins": ["userId"], "createdBy": "userId",
  "isSystem": false, "lastMessageAt": "ISO", "lastMessagePreview": "…", "unreadCount": 0,
  "channel": { "kind": "announcement|pta|class", "postingPolicy": "admins|managers|everyone",
               "managers": ["userId"], "audience": { "roles": ["parent"], "classrooms": ["classroomId"] } },
  "canPost": true, "muted": false }
```

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/messages/conversations` | `?type=dm,group` (optional) | `{ conversations: Conversation[] }` (DMs + groups; channels only if `type=channel`) |
| GET | `/api/messages/conversations/:id` | `?before=ISO&limit=50` | `{ conversation, messages: Message[], hasMore }` and marks read |
| POST | `/api/messages/conversations` | `{ recipientId, body? }` | `{ conversationId, conversation, message? }` — reuses existing DM; `body` optional |
| POST | `/api/messages/conversations/:id/messages` | `{ body, clientId? }` | `201 { message }` |
| POST | `/api/messages/conversations/:id/read` | — | `{ ok }` |
| POST | `/api/messages/groups` | `{ name, memberIds: [], description? }` | `201 { conversation }` |
| PATCH | `/api/messages/groups/:id` | `{ name?, description?, addMemberIds?, removeMemberIds? }` (group admins) | `{ conversation }` |
| POST | `/api/messages/groups/:id/leave` | — | `{ ok }` |
| POST | `/api/messages/conversations/:id/mute` | `{ muted: bool }` | `{ ok }` |
| GET | `/api/messages/recipients` | `?q=&role=` | `{ recipients: [{ _id, displayName, role, gradeLevel, photoURL, relation? }] }` — only people I may message |

`Message`: `{ _id, conversation, sender: { _id, displayName, role }, body, kind: "text|system", createdAt, readBy: [userId], clientId? }`.
Safety data is **never** included for students or parents.

### Channels (announcement board)
| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/channels` | — | `{ channels: Conversation[] }` whose audience includes me |
| POST | `/api/channels` | `{ name, description?, kind, postingPolicy, managerIds?, audience: { roles?, classrooms? } }` — admins; teachers only for own classrooms | `201 { channel }` |
| PATCH | `/api/channels/:id` | same fields | `{ channel }` |
| DELETE | `/api/channels/:id` | — (admin) | `{ ok }` |
| GET | `/api/channels/:id/posts` | `?before=&limit=` | `{ channel, posts: Message[], hasMore }` |
| POST | `/api/channels/:id/posts` | `{ body }` | `201 { post }` — `403` unless `canPost` |

`postingPolicy`: `admins` = school admins + channel creator; `managers` = listed managers (e.g. PTA parent officers); `everyone` = whole audience. **PTA** channel = `kind: "pta"`, audience roles `["parent","teacher","student"]` by default, `postingPolicy: "managers"`.
v1 `/api/messages/broadcast` still works and posts into the classroom's `class` channel.

## 3. Parent supervision (Schoology-style) — role `parent`; child must be in `parent.children`
| Method | Path | Returns |
|---|---|---|
| GET | `/api/family/children` | `{ children: [{ _id, displayName, gradeLevel, classroom, conversationCount, controls }] }` |
| GET | `/api/family/children/:childId/conversations` | `{ conversations }` (child's DMs + groups, read-only) |
| GET | `/api/family/children/:childId/conversations/:id` | `{ conversation, messages }` — read-only; never marks read for the child |
| GET | `/api/family/children/:childId/controls` | `{ controls: { locked: { [settingKey]: value }, disabled: ["dm.students", "groups.create", "<page>"] } }` |
| PUT | `/api/family/children/:childId/controls` | same shape → `{ controls }` |

Students see a transparency line ("Your parent/guardian can view your chats").

## 4. Safety engine
`server/src/utils/safety/` → `analyzeMessage(text, { senderRole })` → `{ flagged, severity: none|low|medium|high|critical, score, escalate, categories: [{ id, label, severity, matches, reason }], summary }`. Server only. **No message text is ever sent to an outside AI service.**

On a flagged **student** message:
1. Create `SafetyAlert { message, conversation, student, severity, categories: [{ id, label, severity, reason }], summary, excerpt (encrypted), context: last 5 messages (encrypted), status: open|reviewed|dismissed|escalated, notified: [userId], reviewedBy, note }`. `summary` is the category labels + severity only (e.g. `"Bullying (medium)"`), never message text; matched words (`matches`) are not stored — `GET /api/safety/alerts/:id` recomputes them from the decrypted excerpt.
2. Notify (in-app + realtime `safety:alert` + **email**) the student's classroom teachers, all school admins (supervisors), and the student's parents. The student is never notified. The stored in-app notification body is generic (`"Safety alert: <labels> (<severity>)"`).
   - **Staff email:** the flagged message, categories/severity, and the surrounding conversation context with sender names, plus a link to `/app/#/safety/:alertId`.
   - **Parent email:** the flagged message and **only their own child's** recent messages in that conversation; every other participant's message is replaced by a `[message from another participant]` line with no name. Link to `/app/#/family`.
3. `low` severity (mild profanity) → in-app alert to teachers only, no email.
4. **Email cap:** at most 5 safety-alert emails per student per rolling hour. Beyond that, alerts and in-app notifications are still created but not emailed; the next email that goes out says how many alerts were not emailed. Each recipient gets their own email (no shared `To:`).

| Method | Path | Roles | Returns |
|---|---|---|---|
| GET | `/api/safety/alerts` | teacher, admin | `?status=open` → `{ alerts }` (teachers: only their students) |
| GET | `/api/safety/alerts/:id` | teacher, admin | `{ alert, context: Message[] }` |
| POST | `/api/safety/alerts/:id` | teacher, admin | `{ status, note? }` → `{ alert }` |
v1 `/api/messages/moderation` returns items built from open alerts for old clients; v1 approve/reject becomes a no-op acknowledgement.

Email: `server/src/utils/mailer.js` (nodemailer). Env: `SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM, APP_URL`. Unset → logged and skipped, never crashes.

## 5. Settings and policy locks (Google-Admin style)
Flat keys + defaults (`server/src/utils/settings.js`):
`notifications.messages|groups|announcements|safety|tickets|events|surveys|rewards|documents` (bool, true) · `delivery.banner` (true) · `delivery.sound` (true) · `delivery.desktop` (true) · `delivery.email` (false) · `delivery.preview` (true) · `quietHours.enabled` (false) · `quietHours.start` ("21:00") · `quietHours.end` ("07:00") · `privacy.readReceipts` (true) · `privacy.typingIndicators` (true) · `privacy.showOnline` (true) · `appearance.theme` ("system"|"light"|"dark") · `appearance.reduceMotion` (false).
Disable-able features/pages: `messages, announcements, events, rewards, documents, surveys, tickets, dm.students, groups.create`.

Precedence: **school lock > parent lock > user value > default**; disabled lists are unioned. Locked keys → `403` on change; disabled pages → `403` from their APIs (`featureGate` middleware).

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/settings` | — | `{ values, locks: { key: { by: "school"|"parent", value } }, disabled: [], schema: [{ key, type, label, group, options? }] }` |
| PATCH | `/api/settings` | `{ key: value, … }` | same as GET |
| GET | `/api/admin/policies` | — (admin) | `{ policies: { student: { locked, disabled }, parent: {…}, teacher: {…} } }` |
| PUT | `/api/admin/policies` | same shape | `{ policies }` |
v1 `/api/notifications/settings` still reads/writes the matching keys.

## 6. Organization onboarding (admin)
| Method | Path | Body | Returns |
|---|---|---|---|
| GET/POST | `/api/admin/school` | org fields: `name, type (school|district|county), emailDomain, address, phone, website, contactEmail, timezone` | `{ org }` (+ `onboardingComplete`) |
| POST | `/api/admin/onboarding` | `{ org, policies?, classrooms: [{ name, gradeLevel, teacherEmail }], people: [{ email, name, role, grade?, classroom?, guardianEmails?: [] }], channels?: { schoolAnnouncements, pta, classChannels } }` | `{ org, summary: { created, updated, classrooms, threads, channels }, errors: [{ row, message }] }`; sets `onboardingComplete` |
| POST | `/api/admin/roster/import` | `{ people }` | `{ summary, errors }` |
| POST | `/api/admin/classrooms` | `{ name, gradeLevel, teacherId, studentIds }` | `{ classroom }` (+ teacher threads) |
| PATCH | `/api/admin/classrooms/:id` | `{ name?, teacherId?, addStudentIds?, removeStudentIds? }` | `{ classroom }` |
| POST | `/api/admin/users/:id/guardians` | `{ guardianIds }` | `{ user }` (links both ways) |
| GET | `/api/admin/users?pending=true` | — | `{ users }` — self-signups waiting for approval (the default listing excludes them) |
| POST | `/api/admin/users/:id/approve` | `{ role: "parent"|"teacher"|"student" }` | `{ user }` — activates a pending account (`admin` can never be granted here) |
| DELETE | `/api/admin/users/:id` | — | `{ ok }` — deactivates; on a pending account this is **reject** |
Users matched by email; an import never downgrades an existing admin. First sign-in on an empty DB becomes admin and is routed to `/app/#/setup` until `onboardingComplete` (atomic: of several concurrent first sign-ins exactly one becomes admin).

**Sign-in and account linking.** Firebase ID tokens are verified with revocation checks. An account is found by Firebase uid first. A sign-in is linked to an existing account by email only when the token's email is **verified** and that account is not already linked to a different uid; otherwise `403 { error: "Please verify your email address, then sign in again." }` or `403 { error: "This email is linked to another sign-in." }`. Unverified emails never auto-create accounts. Demo tokens (`DEMO_MODE=true` only) are exempt; `DEMO_MODE` defaults to false and the server refuses to boot with it on in production.

**Self-signup** (`ALLOW_SELF_SIGNUP=true`): a verified sign-in with no account creates a **parent** account with `isActive: false, pendingApproval: true` (`SELF_SIGNUP_ROLE` other than `parent` is ignored with a warning; an email in the school's `emailDomain` is still pending). School admins get an in-app `account` notification. Until approved, every API call returns `403 { error: "Your account is waiting for approval by your school administrator.", pending: true }`, except `GET /api/auth/me`, which returns the profile with `pendingApproval: true` so clients can show a waiting screen. Sockets are refused.

## 7. Realtime (Socket.IO, path `/socket.io`)
Connect with `auth: { token }`. Server joins socket to `user:<id>`. Limits: packets over 16 KB close the connection; at most 10 sockets per user; 20 client events per 5 s per socket (excess dropped); malformed payloads are ignored. Once the token's `exp` has passed, the next client event gets `auth:expired {}` and the socket is disconnected — reconnect with a fresh token. Sockets are also disconnected when an admin deactivates the user, changes their role/classroom/children/guardians, links guardians, or approves the account.
Server → client: `message:new { conversationId, message, conversation: { _id, type, name, lastMessagePreview, lastMessageAt } }` · `typing { conversationId, user: { _id, displayName }, isTyping }` · `read { conversationId, userId, at }` (if reader's readReceipts on) · `conversation:new|conversation:updated { conversation }` · `notification:new { notification, delivery: { banner, sound, desktop, preview } }` (prefs + quiet hours already applied) · `safety:alert { alert }` (staff/parents) · `presence { userId, online }`.
Client → server: `typing { conversationId, isTyping }`, `read { conversationId }`, `presence:query { userIds }` (≤100 ids) → ack `{ [userId]: bool }` — only the viewer's contacts (people sharing a DM/group) can read as online; everyone else reads `false`.
Native: Android uses `io.socket:socket.io-client`; iOS uses Socket.IO-Client-Swift if added via SPM, otherwise polls `GET /api/messages/conversations` every 4s while foregrounded.

## 8. Web push
`GET /api/notifications/push/key` → `{ publicKey }` (empty if VAPID unset). `POST /api/notifications/push/subscribe { subscription }`, `POST /api/notifications/push/unsubscribe { endpoint }`. Env: `VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT`. Sent only when the user has no live socket, `delivery.desktop` on, outside quiet hours.

## 9. Server implementation notes (behaviour the contract above leaves open)
- **Groups with students:** every parent in such a group must be a parent of a student in it, and the students must be allowed to DM each other. This applies to groups created or edited by anyone, teachers included. A teacher's group made up only of parents is allowed. When a student leaves or is removed, every parent left with no child in the group is removed automatically, then the composition is re-checked (an admin edit that still fails returns `403`; leaving is never refused).
- **Classroom teacher changes** (admin endpoints and onboarding/import) go through one path: the old teacher loses the room from `teachesClassrooms`, the new one gains it, and the class channel's `createdBy`/`managers` move to the new teacher.
- **Data at rest:** `Conversation.lastMessagePreview` is encrypted (decrypted when shaped; older plain previews still read). Stored `message`/`group`/`announcement` notifications carry a generic body (`"New message from X"`); the text preview is only sent live (socket banner / push) to recipients with `delivery.preview` on. In production the server refuses to boot without a valid `FIELD_ENCRYPTION_KEY`.
- **Recipient search** (`GET /api/messages/recipients?q=`) matches display names only, never email. Admin user search may still match email.
- **Profile (`PATCH /api/auth/me`):** `displayName` is trimmed, control/bidi characters are stripped, 1–60 characters; `photoURL` must be `https` and ≤500 characters (`""` clears it). Students get `403` — admins set student names.
- **Query parameters** on list endpoints (tickets, documents, rewards, admin users, recipients) must be single string values; operator objects such as `?status[$ne]=x` return `400`. Production access logs record the path without the query string.
- **`dm.students`:** a student↔student DM is blocked if *either* student has `dm.students` disabled.
- **Posting in an existing DM** re-checks §1 (so a newly applied restriction takes effect). System teacher threads are always allowed. Only staff may post in legacy `broadcast` threads.
- **`clientId`:** a repeated `POST …/messages` with the same `clientId` from the same sender returns the original message, so retries are safe.
- **Message objects never include moderation or safety fields for anyone.** Staff read safety data through `/api/safety`.
- **Read receipts off:** `read` resets your unread count but does not add you to `readBy` and emits no `read` event.
- **Admins** can still open any DM or group read-only, as in v1. Opening it does not mark it read.
- **`GET /api/messages/conversations`** with no `type` returns `dm, group, broadcast` (legacy v1 class threads included).
- **Feature gates:** `/api/channels` is gated by `announcements`, and `/api/messages` by `messages`. Notifications for a disabled feature are not created.
- **Safety scan window:** each student message is scored alone. The sender's last ≤5 messages in that conversation from the past 30 minutes are also scored joined with `". "`. The combined result is used only when it is more severe than the current message *and* each windowed message scored alone, so a harmless follow-up never re-flags older text.
- **Safety alert dedupe:** if the same student already has an `open` alert in the same conversation from the last 10 minutes, a new alert is created only when severity went up. Otherwise the existing alert's context is refreshed and nobody is notified again.
- **Safety notifications** are always recorded, and always emailed when severity is above `low`, whatever the recipient's settings. `notifications.safety` and quiet hours only control banner, sound and push. Alerts store the excerpt and context encrypted (`FIELD_ENCRYPTION_KEY`).
- **Onboarding/import errors:** `{ row, section: "people"|"classrooms", message }`, with 1-based `row`. A classroom-level problem has `row: null`. Duplicate emails, or duplicate classroom names, in one import are rejected per row. A `guardianEmails` address with no account gets a parent account, named after the email's local part. A classroom named only on people rows uses the teacher row that names it, or `teacherEmail` from `classrooms`. A classroom with no teacher is an error. `POST/PATCH /api/admin/classrooms` also return `threads` (the number of teacher threads created).
- **Realtime extras:** `settings:updated {}` is sent when a parent changes a child's controls or an admin changes policies. Clients should re-fetch `/api/settings`. Socket connections are refused while the database is reconnecting.
- **Health:** `GET /api/health` → `200 { ok: true, db: "connected" }`; during the first 60 s after boot a missing DB still answers `200 { ok: true, db: "connecting" }`; afterwards `503 { ok: false, db: "disconnected" }` (Render stops routing to the instance). While the DB is not connected, every other `/api/*` route returns `503` with `Retry-After: 5`. The server listens immediately and retries MongoDB with exponential backoff (1s→30s cap).
- **`GET /api/auth/org`** now also returns `type` and `onboardingComplete`.

## 10. Security additions (2026-11)

New endpoints:
| Method | Path | Who | Body / query | Returns |
|---|---|---|---|---|
| POST | `/api/auth/me/deletion-request` | any signed-in user, **including pending** accounts | `{ reason? }` (≤500) | `202 { ok: true }` (idempotent) |
| GET | `/api/admin/deletion-requests` | admin | `?status=pending|approved|denied&limit=` | `{ requests: [{ _id, user: { displayName, email, role }, reason, status, createdAt, decidedBy?, decidedAt? }] }` |
| POST | `/api/admin/deletion-requests/:id` | admin | `{ action: "approve"|"deny" }` | `{ ok, status }` - approve anonymizes the account (name "Deleted user", email `deleted+<id>@invalid`, photo/sign-in/push/family links removed, deactivated, Firebase user deleted); sent messages are kept |
| GET | `/api/admin/audit` | admin | `?targetId=&actor=&before=ISO&limit=` (≤100) | `{ entries: [{ at, actor: { displayName, role }, role, action, targetType, targetId, studentIds, ipHash, requestId, reason, meta }], hasMore, nextBefore }` |
| DELETE | `/api/admin/users/:id/guardians/:parentId` | admin | `{ reason }` (or `?reason=`) | `{ user }` - unlinks both sides, removes the parent from that child's groups/DM |
| DELETE | `/api/documents/:id` | uploader or admin | - | `{ ok }` (stored file deleted too) |
| POST | `/api/csp-report` | browsers | CSP report JSON (≤8 KB) | `204` |

Changed behaviour clients must handle:
- **Reasons required:** `POST /api/admin/users/:id/guardians` needs `{ guardianIds, reason }`; `PATCH /api/admin/users/:id` and `POST /api/admin/users` need `reason` when they change `children`/`guardians` or grant `role: "admin"` (else `400`). Removing the last active admin, or your own admin access, returns `409`.
- **Admin reading a conversation they are not in:** `GET /api/messages/conversations/:id?reason=<≥10 chars>` or header `X-Access-Reason`; without it `400 { error, reasonRequired: true }`. Each read is audit-logged.
- **Guardian links must agree on both sides** (`parent.children` and `student.guardians`). A new guardian of a child who already has one gets `403 { error, holdUntil }` from `/api/family/children/:childId/*` for 24 h (`GUARDIAN_LINK_HOLD_HOURS`); `GET /api/family/children` shows `pendingUntil` for such a child.
- **Teacher → student DMs** are limited to the teacher's own classrooms unless the school sets `staffStudentScope: "school"` (`POST /api/admin/school`). A child whose parent turned `messages` off cannot be messaged (`403`) and receives no `message:new` socket events.
- **Students searching recipients** must type at least 2 characters (`q=a` → `400`); an empty `q` still lists contacts.
- **Channels** that students read: only admins may set `postingPolicy: "everyone"` or non-staff `managerIds`; students/parents can post there only when listed as managers.
- **Documents:** upload allowlist pdf, png, jpg/jpeg, webp, gif, docx, xlsx, pptx, txt, csv; content must match the extension; max 10 MB (`413`); stored in GridFS. `classroom` must be one of the uploader's classrooms. List/download are classroom-scoped. Downloads are `Content-Disposition: attachment`. List items no longer include `storageKey`, and only the uploader/admin gets `acknowledgements` (without `ipHash`); others get `acknowledgedByMe` + `acknowledgementCount`. `POST /:id/acknowledge` is parent-only and requires `onBehalfOf` = own child.
- **Events:** list/RSVP respect `audienceRoles` and classroom; `rsvps` only for the creator/admin (others: `myRsvp`, `rsvpCounts`); `guests` 0-20; fields bounded (title 200, description 2000, location 200).
- **Surveys:** drafts and other roles' surveys are `404`; one response per person (also anonymous; `409` on repeat); answers validated against the questions (`yes_no` accepts Yes/No); `anonymous`/`questions` frozen after the first response (`409`); responses are stored outside the survey document.
- **Rewards:** teachers grant/list only their own students; lists paged (`limit`, `before`, `hasMore`); `totalPoints` covers all scoped rewards.
- **Paging:** tickets, documents, rewards, surveys and audit accept `limit` (≤100) and `before`, and return `hasMore`; events accept `limit` (default 100, max 200). Ticket lists omit `history` (use `GET /api/tickets/:id`).
- **Push:** subscription endpoints must be https on `fcm.googleapis.com`, `push.services.mozilla.com`, `notify.windows.com`, `push.apple.com` or `web.push.apple.com` (or a subdomain); at most 5 per user.
- **photoURL:** only `https://lh3.googleusercontent.com/...` and `https://graph.microsoft.com/...` are accepted; anything else is `400` on write and returned as `""` on read.
- **Safety notifications** (stored, socket `notification:new`, push) are generic: title `Safety alert (<severity>)`, body `Open Saphron Sua to review.` Alerts about an adult's message carry `subjectAdult` and are never shown to that adult.
- **Student defaults:** `delivery.preview` defaults to `false` for students.
- **Headers:** every `/api` response has `Cache-Control: no-store`, `Pragma: no-cache`, no ETag and an `X-Request-Id`. CORS never allows credentials (auth is a bearer header).
- **Rate limits** (429 `{ error }`): 600/min per IP on `/api`, 300/min per user, 30 failed `/api/auth/*` calls/min per IP, 30/min sensitive admin writes and deletion requests, 30 messages/min and 500/day per user, 20 new conversations/hour, 30 recipient searches/min, 20 uploads/hour, 10 imports/hour, 10 push subscriptions/day; 30 Socket.IO handshakes/min per IP.
- **`GET /api/auth/config`** → `{ demoMode: false }`, or in demo mode `{ demoMode: true, demoAccounts: [email] }`.
- **Bootstrap:** on an empty database only `BOOTSTRAP_ADMIN_EMAILS` may become the first admin; others get `403 { error: "This organization hasn't been set up yet." }`.
- **Roster import / onboarding:** rows with `role: "admin"` are row errors unless the body has `allowAdmins: true`; a second concurrent import gets `409`.

## 11. Parent access codes (automatic approval, 2026-11)

Schools hand each family a one-time code for their child (printed slip, report-card envelope, email from the SIS). A **pending self-signup** that enters a valid code is approved immediately (`role: parent`, `isActive: true`, `pendingApproval: false`) and linked to that child; an **active parent** can use a code to add another child. Anyone without a code stays in the admin approval queue exactly as before.

Codes are 12 characters from `ABCDEFGHJKMNPQRSTVWXYZ23456789` (no 0/O, 1/I/L, U), shown as `ABCD-EFGH-JKMN`, single-use, expire after **14 days**, and are stored only as an HMAC (keyed by `AUDIT_SALT`). Issuing a new code for a student revokes that student's earlier unused code.

| Method | Path | Who | Body | Returns |
|---|---|---|---|---|
| GET | `/api/parent-codes/students` | teacher (own classrooms), admin (all) | — | `{ students: [{ _id, displayName, gradeLevel, classroom: { _id, name } \| null, guardianCount, activeCodeExpiresAt: ISO \| null }] }` (never a code) |
| POST | `/api/parent-codes` | teacher (own students only, else `403`), admin | `{ studentIds: [id] }` (1–200) | `201 { codes: [{ studentId, displayName, classroom, code, expiresAt }] }`. **Plaintext is returned only here, once.** |
| DELETE | `/api/parent-codes/students/:studentId` | teacher (own), admin | — | `{ ok, revoked }` |
| POST | `/api/parent-codes/redeem` | parent, **including pending accounts** | `{ code }` (case, spaces and dashes ignored) | `{ ok, activated: bool, child: { _id, displayName } }` |

Redeem errors: `400 { error: "That code did not work…" }` for unknown, malformed, used, revoked or expired codes (one generic message, never which); `409` when already linked to that child (the code is **not** used up); `403` for non-parent roles; `429` after **10 wrong codes per account per hour** or **50 per IP per hour**.

Linking uses the normal guardian rules: the existing guardians (if any), the child's teachers and the admins are notified (in-app + email). A link made by code is **always** held (family view closed for `GUARDIAN_LINK_HOLD_HOURS`), even for a child's first guardian, so a lost or photographed slip never opens a child's chats instantly. If linking fails part-way, the code is released and the account returns to pending. Audit actions: `parent_code.issue`, `parent_code.revoke`, `parent_code.redeem` (with `meta.activated`).

**Why not an AI approver:** an LLM would only see a name and an email. It cannot verify that someone is a child's parent; a display name can carry a prompt injection; and it would send families' personal data to a third party (FERPA and state student-privacy laws). A school-issued code is a real, verifiable proof that the school vouched for this family.

## 12. General accounts, the tenant wall and the platform owner (2026-11)

### 12.1 Tenancy

Every account is in exactly one **tenant**: its organization (`school: <orgId>`, roles `student`, `parent`, `teacher`, `admin`) or **general** (`school: null`, role **`member`**). The rule is enforced in one place, `server/src/services/tenancy.js` (`tenantOf`, `sameTenant`, `tenantUserFilter`, `orgScope`), and there is **no lenient fallback**:

- A user can only reach users in the same tenant. This is checked **first** in `canDirectMessage` (staff included), in group creation and member changes, and again on every group post.
- An org-role account without a school (legacy data) matches nobody until the migration (§12.7) backfills it.
- `loadSchoolFor` no longer falls back to the first organization: a member gets `null` (default settings policy).
- Recipient search, channel lists, channel audiences, admin user lists, admin deletion requests, the "last admin" guard, the admin dashboard counts, analytics (cached per org), safety alert scope and `adminIdsForSchool` (`null` → `[]`) are all strict per organization.
- Admin break-glass reads (`GET /api/messages/conversations/:id?reason=`) only open conversations filed under the admin's own organization.
- Audiences, defaults and fan-out use `ORG_ROLES` (`student, parent, teacher, admin`), so `member` never enters an org audience; role validators reject `member`.
- Onboarding attaches only the admin running it to the organization (no more `updateMany({ school: null })`), and refuses to create a **second** organization (`409`) until Phase E scopes events, documents, surveys, rewards, tickets, notifications, deletion requests and the audit log by school.
- Roster import refuses an email that belongs to a general account or to another organization, including guardian emails, with one generic row error (*"This email can't be added to your school."*; the real reason is only logged server-side). `POST /api/admin/users` answers `409` with the same text for any existing email.
- Classroom ids from a client (admin create/update user, events, documents, channel audiences, the legacy broadcast) must belong to the caller's organization (`404`/`400` otherwise); channel audiences and teacher threads never include another organization's users, and system teacher↔student DMs still get the tenant check on every send. New DMs are filed under the sender's organization.
- Audit rows carry the actor's `school` (null for general accounts and the owner); `GET /api/admin/audit` shows only rows of the admin's own organization (older unstamped rows are matched by the actor's current school).
- A guardian link that is on hold (§11) does not count for messaging: no DM, group or recipient-search entry between that parent and the child until the hold ends.

### 12.2 General (member) accounts

A new verified sign-in (when `ALLOW_SELF_SIGNUP=true`) creates an **active `member`** with `school: null`, tied to no organization (`SELF_SIGNUP_ROLE` other than `member` only produces a boot warning). Members can use: Home (`/api/dashboard`), Messages (`/api/messages`, their contacts only), Contacts, Notifications and Settings. Every org feature returns `403 { error: "This feature is only available to school accounts." }`: channels, events, documents, surveys, rewards, tickets, family, safety, admin and the parent-code staff routes. `GET /api/auth/org` returns `{ org: null }`. The `role` field is always a non-null string.

`GET /api/dashboard` for a member: `{ role: "member", platformRole: "owner" | null, unreadNotifications, unreadMessages, upcomingEvents: [], contactRequests, contacts }`.

**Joining a school:** `POST /api/parent-codes/redeem { code }` also accepts a member (after the age check). A valid code converts the member into a `parent` of the student's organization (`school` = the student's school), links the child (held, as in §11) and deletes the member's contact rows. Response `{ ok, activated: true, converted: true, child }`. The platform owner account cannot redeem (`403`). The school check is strict: a parent can only redeem codes for students of their own organization, and the student must belong to one.

### 12.3 Age gate (general accounts are 13+)

Until a member has confirmed its age, only `GET /api/auth/me`, `POST /api/auth/me/age` and `POST /api/auth/me/deletion-request` work; everything else (HTTP and sockets) returns `403 { error: "Please confirm your date of birth to continue.", needsAgeCheck: true }`. `GET /api/auth/me` returns `{ user: { ..., role, platformRole: "owner" | null, needsAgeCheck }, needsAgeCheck }` (`needsAgeCheck` is always present; `false` for org accounts).

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/auth/me/age` | `{ birthDate: "YYYY-MM-DD" }` | 13 or older: `{ confirmed: true, user, needsAgeCheck: false }`. Under 13: `{ confirmed: false, removed: true, message }` (the message says to join through their school and does not name the cut-off age). `400` for a malformed, impossible, future or >120-years-ago date, or for an org account. |

Only `ageConfirmedAt` is stored, never the date. Under 13: an account with no messages or conversations is hard-deleted, otherwise anonymized (§10); the Firebase user is removed; an `AgeLockout { emailHash: HMAC(email), expiresAt }` row (TTL index; the email is lowercased and a `+tag` in the local part is removed before hashing) blocks general sign-up for that email for **30 days** (`403 { error: "We could not create a general account for this email…", ageLocked: true }`). Audit: `account.age.confirmed`, `account.age.refused`.

### 12.4 Contacts (`/api/contacts`, members only; org accounts get `403`)

Member ↔ member messaging needs an **accepted contact**, re-checked on every DM send (`403` otherwise). In a members' group **every pair** of members must be accepted contacts, checked on create, on adding members and on every post (a removal or block anywhere pauses the group: `403 { error: "Everyone in a group must be contacts of each other." }`). A block also stops typing, read receipts and presence between the two at once. A member who joins a school by code is removed from their member DMs and groups (messages are kept) and their sockets are reset. There is no member directory: recipient search for a member returns only accepted contacts.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/contacts` | — | `{ contacts: [{ _id, user, since }], incoming: [{ _id, user, requestedAt }], blocked: [{ _id, user, blockedAt }] }`, where `user` = `{ _id, displayName, photoURL }` and `_id` is the contact id |
| POST | `/api/contacts/requests` | `{ email }` | **Always** `202 { ok: true, message }`, identical whether the email is a member, an org account or unknown, and sent **before** any lookup (the lookup, request, notification and audit run in the background, so timing reveals nothing). `400` only for a malformed email. `429` after **20 per day**. If the other member already asked you, this accepts their request. |
| POST | `/api/contacts/:id/accept` | — | `{ contact: { _id, user, since } }`; the requester is notified. `409` if not pending. |
| POST | `/api/contacts/:id/decline` | — | `{ ok: true }` (the requester is not told; their repeat requests are ignored for **7 days**, after which a new request is delivered; the person who declined may send a request at any time) |
| DELETE | `/api/contacts/:id` | — | `{ ok: true }`: remove a contact, dismiss a request, or unblock (blocker only) |
| POST | `/api/contacts/:id/block` | — | `{ ok: true }`: ends contact both ways immediately; new requests cannot undo it |
| POST | `/api/contacts/:id/report` | `{ reason (3–500), block?: boolean }` | `201 { ok: true, reportId }`; goes to the owners' queue (in-app notification). `429` after 10 per day. |

Privacy: the requester never sees an unanswered or declined request (it appears in their contacts only once accepted), a pending row is visible only to its recipient and a block only to the blocker; anything else is `404`. Audit: `contact.request|accept|decline|remove|block|report`.

### 12.5 Safety for general accounts

Member DMs and groups are scanned with the same analyzer and context window as student messages; `low` severity is ignored. An alert is stored with `school: null` (`student` = the member who wrote it) and routed to the **platform owners only**: an in-app `safety` notification linking to `/platform/reports` and a summary-only email (categories and severity, never message text; capped like §4). Org admins never see these alerts, and the owners never receive org alerts.

### 12.6 Platform owner and `/api/platform`

`platformRole: "owner"` is recomputed at every sign-in: set for a **general account** whose **verified** email (Google or email/password sign-in only) is in `PLATFORM_OWNER_EMAILS` (comma separated, never hard-coded), removed otherwise (audit `platform.owner.grant|revoke`). An org account never holds it. Everything below is owner-only (`403` for anyone else), writes an audit row per call (`platform.*`, hidden from org admins' audit log), and returns **profiles only — there are no message endpoints**, and safety items never include message text.

| Method | Path | Query / body | Returns |
|---|---|---|---|
| GET | `/api/platform/users` | `q` (name or email, matched literally), `org` (`<orgId>` or `general`), `role`, `status` (`active`, `inactive`, `pending`), `cursor` | `{ users: [profile], nextCursor: id \| null }`, newest first, 50 per page |
| GET | `/api/platform/users/:id` | — | `{ user: profile }` |
| POST | `/api/platform/users/:id/deactivate` | `{ reason (3–200) }` | `{ user: profile }`. `409` for yourself or an org's last active admin. |
| POST | `/api/platform/users/:id/reactivate` | `{ reason (3–200) }` | `{ user: profile }`. `409` for a deleted account. |
| GET | `/api/platform/orgs` | — | `{ orgs: [{ _id, name, type, onboardingComplete, createdAt, counts: { total, active, byRole } }], general: { total, active, byRole } }` |
| GET | `/api/platform/reports` | `kind` (`contact`, `safety`), `status` | `{ reports: [...] }`, newest first (≤100 per kind) |
| PATCH | `/api/platform/reports/:id` | `{ kind, status, note? }` | `{ report }`. Contact statuses `open, reviewed, dismissed, actioned`; safety statuses `open, reviewed, dismissed, escalated`. `404` for an org alert. |
| GET | `/api/platform/deletion-requests` | `status`, `limit` | `{ requests: [{ _id, status, reason, createdAt, user: { _id, displayName, email, role, isActive }, decidedBy }] }` (general accounts only) |
| POST | `/api/platform/deletion-requests/:id` | `{ action: "approve" \| "deny" }` | `{ ok, status }` (approve anonymizes) |

`profile` = `{ _id, displayName, email, photoURL, role, platformRole, tenant: orgId | "general" | null, org: { _id, name } | null, isActive, pendingApproval, ageConfirmed, deleted, lastLoginAt, createdAt }`.
Report items: contact `{ _id, kind: "contact", status, reason, note, reporter, subject, createdAt, reviewedAt }`; safety `{ _id, kind: "safety", status, severity, summary, categories: [{ id, label, severity }], account, createdAt, reviewedAt }` (people = `{ _id, displayName, email, role }`).

General accounts' deletion requests notify the owners (org admins never see them); org accounts' requests notify only their own organization's admins.

### 12.7 Migration `server/scripts/migrate-general-accounts.js`

```
node scripts/migrate-general-accounts.js --owner <email> --org-admin <email>           # dry run (default)
node scripts/migrate-general-accounts.js --owner <email> --org-admin <email> --apply   # write
  [--backup-dir <dir>]   (default ~/saphron-migration-backups)
```

Uses `MONGODB_URI` (must be set explicitly). Aborts unless there is **exactly one** organization. With `--apply` it first writes a mode-600 EJSON backup of every document it will modify, then: backfills `school` on org rows that still have none (org-role users, conversations without member participants, classrooms, safety alerts about org accounts, parent codes); makes `--org-admin` an active admin of the org (created if missing, bound by verified email at first sign-in; an existing **general account is refused**); converts `--owner` to a general `member` (clears `school`, `bootstrapOwner`, children, guardians, classroom links; removes it from the org's conversations and classrooms and from any chat with someone outside the general tenant, handing classes it taught to the new admin; messages are kept); creates the new indexes (`User {school, role, isActive}`, `Contact`, `AccountReport`, `AgeLockout`). The CLI turns off mongoose `autoCreate`/`autoIndex`, so a dry run creates no collection or index. It prints a JSON summary. It is idempotent: a second run reports `changed: false` and writes nothing. `platformRole` is not written by the migration; it comes from `PLATFORM_OWNER_EMAILS` at the owner's next sign-in (after which the owner confirms their age like any member).
