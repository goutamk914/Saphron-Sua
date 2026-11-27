import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { effectiveForRequest } from '../services/orgContext.js';
import { isMember } from '../services/tenancy.js';

// Features a general (member) account may use. Everything else is organization content.
export const MEMBER_FEATURES = Object.freeze(['messages']);
export const ORG_ONLY_MESSAGE = 'This feature is only available to school accounts.';

/** 403 when the feature/page is disabled for this user by school policy or a parent, or is org-only for a member. */
export const featureGate = (feature) => asyncHandler(async (req, _res, next) => {
  if (isMember(req.user) && !MEMBER_FEATURES.includes(feature)) throw httpError(403, ORG_ONLY_MESSAGE);
  const eff = await effectiveForRequest(req);
  if (eff.disabled.includes(feature)) {
    throw httpError(403, `${feature} is turned off for your account.`);
  }
  next();
});
