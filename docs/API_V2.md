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
- **Health:** `GET /api/health` → `{ ok: true, db: "connected"|"connecting"|"disconnected", time }`. While the DB is not connected, every other `/api/*` route returns `503` with `Retry-After: 5`. The server listens immediately and retries MongoDB with exponential backoff (1s→30s cap).
- **`GET /api/auth/org`** now also returns `type` and `onboardingComplete`.
