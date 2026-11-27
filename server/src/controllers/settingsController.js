import User from '../models/User.js';
import School from '../models/School.js';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import {
  effectiveSettings, applySettingsPatch, publicSchema, sanitizePolicies, policyFor, POLICY_ROLES,
  toV1Prefs, fromV1Prefs,
} from '../utils/settings.js';
import { schoolForRequest } from '../services/orgContext.js';
import { emitToUsers } from '../realtime/bus.js';
import { recordAudit, AUDIT_ACTIONS } from '../services/audit/index.js';

function settingsPayload(user, school) {
  const { values, locks, disabled } = effectiveSettings(user, school);
  return { values, locks, disabled, schema: publicSchema() };
}

async function savePatch(req, patch) {
  const school = await schoolForRequest(req);
  const next = applySettingsPatch(req.user, school, patch);
  await User.updateOne({ _id: req.user._id }, { $set: { settings: next } });
  req.user.settings = next;
  req.effective = undefined;
  return school;
}

// GET /api/settings
export const getSettings = asyncHandler(async (req, res) => {
  res.json(settingsPayload(req.user, await schoolForRequest(req)));
});

// PATCH /api/settings { key: value, ... }
export const patchSettings = asyncHandler(async (req, res) => {
  const school = await savePatch(req, req.body);
  res.json(settingsPayload(req.user, school));
});

// v1: GET /api/notifications/settings
export const getV1NotificationSettings = asyncHandler(async (req, res) => {
  const { values } = effectiveSettings(req.user, await schoolForRequest(req));
  res.json({ notificationPrefs: toV1Prefs(values) });
});

// v1: PATCH /api/notifications/settings
export const patchV1NotificationSettings = asyncHandler(async (req, res) => {
  const school = await savePatch(req, fromV1Prefs(req.body));
  res.json({ notificationPrefs: toV1Prefs(effectiveSettings(req.user, school).values) });
});

const policiesOf = (school) => Object.fromEntries(POLICY_ROLES.map((r) => [r, policyFor(school, r)]));

// GET /api/admin/policies
export const getPolicies = asyncHandler(async (req, res) => {
  res.json({ policies: policiesOf(await schoolForRequest(req)) });
});

// PUT /api/admin/policies { student?, parent?, teacher? }
export const putPolicies = asyncHandler(async (req, res) => {
  const school = await schoolForRequest(req);
  if (!school) throw httpError(400, 'Set up your organization first.');
  const policies = sanitizePolicies(req.body?.policies ?? req.body);
  await School.updateOne({ _id: school._id }, { $set: { policies } });
  await recordAudit(req, { action: AUDIT_ACTIONS.POLICY_UPDATE, targetType: 'School', targetId: school._id });
  const updated = await School.findById(school._id).lean();
  const affected = await User.find({ role: { $in: POLICY_ROLES }, isActive: true, school: school._id }).select('_id').lean();
  emitToUsers(affected.map((u) => u._id), 'settings:updated', {});
  res.json({ policies: policiesOf(updated) });
});
