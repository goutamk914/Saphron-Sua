import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requirePlatformOwner } from '../middleware/platform.js';
import { sensitiveLimiter } from '../http/rateLimits.js';
import {
  getUsers, getUser, deactivate, reactivate, getOrgs, getReports, patchReport, getDeletionRequests, postDeletionDecision,
} from '../controllers/platformController.js';

// Platform owner console API. Profiles and moderation only: no message endpoints.
const router = Router();
router.use(...requireAuth, requirePlatformOwner);
router.get('/users', getUsers);
router.get('/users/:id', getUser);
router.post('/users/:id/deactivate', sensitiveLimiter, deactivate);
router.post('/users/:id/reactivate', sensitiveLimiter, reactivate);
router.get('/orgs', getOrgs);
router.get('/reports', getReports);
router.patch('/reports/:id', sensitiveLimiter, patchReport);
router.get('/deletion-requests', getDeletionRequests);
router.post('/deletion-requests/:id', sensitiveLimiter, postDeletionDecision);
export default router;
