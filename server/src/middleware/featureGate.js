import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import { effectiveForRequest } from '../services/orgContext.js';

/** 403 when the feature/page is disabled for this user by school policy or a parent. */
export const featureGate = (feature) => asyncHandler(async (req, _res, next) => {
  const eff = await effectiveForRequest(req);
  if (eff.disabled.includes(feature)) {
    throw httpError(403, `${feature} is turned off for your account.`);
  }
  next();
});
