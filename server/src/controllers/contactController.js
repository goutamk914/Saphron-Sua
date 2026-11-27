import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { isEmail, normalizeEmail, requireText, parseBool } from '../utils/validate.js';
import { runInBackground } from '../utils/background.js';
import {
  REQUEST_REPLY, listContacts, requestContact, acceptContact, declineContact, removeContact, blockContact, reportContact,
} from '../services/contacts/manage.js';

const REPORT_REASON_MIN = 3;
const REPORT_REASON_MAX = 500;

// GET /api/contacts
export const getContacts = asyncHandler(async (req, res) => {
  res.json(await listContacts(req.user));
});

// POST /api/contacts/requests { email } - 202 with the same body whether or not the email exists.
// The reply goes out before any lookup: the lookup, create, notify and audit run in the
// background, so response time says nothing about whether the email has an account.
export const postRequest = asyncHandler(async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  if (!isEmail(email)) throw httpError(400, 'A valid email is required.');
  const ctx = { user: req.user, ip: req.ip, id: req.id };
  runInBackground('contacts', () => requestContact(ctx, email));
  res.status(202).json(REQUEST_REPLY);
});

// POST /api/contacts/:id/accept
export const postAccept = asyncHandler(async (req, res) => {
  res.json({ contact: await acceptContact(req, req.params.id) });
});

// POST /api/contacts/:id/decline
export const postDecline = asyncHandler(async (req, res) => {
  await declineContact(req, req.params.id);
  res.json({ ok: true });
});

// DELETE /api/contacts/:id
export const deleteContact = asyncHandler(async (req, res) => {
  await removeContact(req, req.params.id);
  res.json({ ok: true });
});

// POST /api/contacts/:id/block
export const postBlock = asyncHandler(async (req, res) => {
  await blockContact(req, req.params.id);
  res.json({ ok: true });
});

// POST /api/contacts/:id/report { reason, block? }
export const postReport = asyncHandler(async (req, res) => {
  const reason = requireText(req.body?.reason, 'reason', REPORT_REASON_MAX, { min: REPORT_REASON_MIN });
  const block = req.body?.block === undefined ? false : parseBool(req.body.block, 'block');
  const report = await reportContact(req, req.params.id, { reason, block });
  res.status(201).json({ ok: true, reportId: String(report._id) });
});
