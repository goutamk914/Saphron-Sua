import { httpError } from '../utils/asyncHandler.js';
import { isPlatformOwner } from '../services/tenancy.js';

/** 403 unless the signed-in account is the platform owner (a general account flagged at sign-in). */
export const requirePlatformOwner = (req, _res, next) => {
  if (!req.user) return next(httpError(401, 'Not authenticated.'));
  if (!isPlatformOwner(req.user)) return next(httpError(403, 'Requires the platform owner.'));
  return next();
};
