# Child-Data Compliance Notes

Engineering notes on where Saphron Sua touches regulated child data and what the code actually does today. They are **not legal advice**: a real deployment must be reviewed by the district's counsel and privacy officer. Every statement below maps to a code path; if you change the behaviour, change this file (Security Plan principle 11, "say only what is true").

## Why this matters here

Saphron Sua is built for K-5 students, i.e. children under 13:

- **COPPA** (Children's Online Privacy Protection Act; amended Rule, compliance date 2026-04-22) governs online collection of personal information from children under 13.
- **FERPA** (Family Educational Rights and Privacy Act) governs "education records" held by schools. Saphron Sua acts as a "school official" under the school's contract.

## What the product does (as built)

**Messaging (docs/API_V2.md §1).** Students can message teachers, admins, their own parents/guardians, and other students in the same school. Student-to-student messaging and group creation can be switched off per role by the school (`dm.students`, `groups.create`) or per child by a parent. Parents can message only their own children, teachers and admins - never other parents or other families' children. By default a teacher can message 1:1 only students in their own classrooms (`School.staffStudentScope`). Channels that students read cannot be opened to "everyone posts" or to family managers except by an admin.

**Messages are delivered immediately; they are not pre-approved.** There is no human review before delivery. Instead, a server-side safety engine (`server/src/utils/safety/`, deterministic rules, no outside AI service) scans after delivery:
- every **student** message (bullying, self-harm, violence, weapons, sexual content, grooming patterns, drugs, hate speech, personal-info sharing, profanity), and
- every **adult** (teacher, parent, admin) message in a DM or group that includes a student, for child-protection categories (grooming, sexual, self-harm, violence, weapons, drugs, hate speech) at medium severity or above.

A flagged message creates a `SafetyAlert` (excerpt, context and staff notes encrypted at rest). Student alerts go to the classroom teacher(s), school admins and the student's parents; alerts about an adult's message go to admins and the student's parents and are **never** shown to, or sent to, the adult who wrote it. In-app and push notifications are generic ("Safety alert (high) - open Saphron Sua to review"); details are only inside the authenticated alert or family view. Safety emails include the flagged message and recent context by default (`SAFETY_EMAIL_DETAIL=full`, the product owner's choice); `summary` sends severity, categories and a link only. Parents' emails never show other children's messages or names.

**Parent supervision.** A parent linked to a child (both sides of the link must agree) can read the child's DMs and groups read-only and turn features off for the child. A newly added guardian of a child who already has one is held from family view for 24 hours while the existing guardians, the homeroom teacher(s) and all admins are notified.

**Access control.** Every route is authorized on the server from the database (role, relationship, classroom). Documents and events can be scoped to a classroom. The UI hiding something is never the control.

**Audit log (FERPA record of disclosures).** An append-only `AuditLog` records who did what, when, to which student, with a salted IP hash and never message text: an admin opening a conversation they are not in (a written reason is required), parent views of a child's conversations and control changes, safety alert list/detail views and decisions, user creation, role changes (admin grants also need a reason and notify all admins), deactivations, approvals, guardian links/unlinks (with a required reason), deletion requests and decisions, onboarding/roster imports (counts only), policy and school changes, channel deletions and document downloads. Admins read it at `GET /api/admin/audit`. Rows expire after 400 days.

**Encryption and secrets.** TLS in transit (host). AES-256-GCM field encryption at rest for message bodies, conversation previews, safety alert excerpts, context and staff notes, with versioned keys and per-field associated data (rotation without downtime: docs/SECURITY_PLAN.md §12). IP addresses are stored only as an HMAC with a server-side salt. Documents are stored in MongoDB GridFS (not on the web server's disk) and served only as downloads.

**Accounts.** Users are provisioned by an admin or a roster import (imports cannot create admins unless explicitly allowed). Self-signup is off by default; when on, it creates a pending parent account that an admin must approve. On an empty database only the emails in `BOOTSTRAP_ADMIN_EMAILS` can become the first admin.

**Data retention (current state).**
| Data | Retention |
|---|---|
| In-app notifications | Deleted automatically after 90 days |
| Audit log | Deleted automatically after 400 days |
| Messages, conversations, safety alerts, documents, survey responses | Kept until the school deletes them; school retention schedule to be agreed in the DPA (automated purge jobs are not built yet) |
| Deleted accounts | Anonymized on approval (see below); messages they sent are kept for the school's records and show "Deleted user" |

**Account deletion (Apple 5.1.1(v), COPPA).** Any signed-in user, including a pending self-signup, can request deletion (`POST /api/auth/me/deletion-request`). Admins are notified and approve or deny it. Approval anonymizes the account: name becomes "Deleted user", the email is replaced, the photo, sign-in binding, push subscriptions and settings are removed, family links are removed on both sides (with group clean-up), the account is deactivated and the Firebase Auth user is deleted. Messages and safety records are kept for the school's retention obligations.

**Subprocessors.** MongoDB Atlas (all data), Google Firebase Authentication (identity), Render (hosting, logs), the email provider (Resend or SMTP: alert emails), browser push services (FCM, Mozilla, Apple, Microsoft), Google Fonts and gstatic (web fonts and the Firebase web SDK). Each needs a signed DPA / student-data terms.

## What a real deployment still needs

1. **School-as-agent consent model** documented in the DPA, with a parent-facing privacy notice listing data, purposes, retention and subprocessors.
2. **Verifiable parental consent** for any use beyond the school's educational scope.
3. **Records access and correction** workflow for parents (FERPA).
4. **Retention jobs** for messages, alerts and documents per the school's schedule, and a cascading "withdraw student" action.
5. **Key management** in a secrets manager / KMS (envelope encryption is P2 in the security plan).
6. **Accessibility and language** review (WCAG 2.1 AA, multi-language).
7. **Penetration test** and the COPPA written information security program and annual risk assessment.
