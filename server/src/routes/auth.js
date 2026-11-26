import { Router } from 'express';
import { requireAuth, requireAuthAllowingPending } from '../middleware/auth.js';
import { authFailureLimiter, sensitiveLimiter } from '../http/rateLimits.js';
import { getMe, updateMe, getPublicConfig, getOrg } from '../controllers/authController.js';
import { requestDeletion } from '../controllers/deletionController.js';

const router = Router();
// Failed auth calls (bad tokens, unknown accounts) from one IP are limited; successful ones are not.
router.use(authFailureLimiter);
router.get('/config', getPublicConfig); // public
router.get('/me', ...requireAuthAllowingPending, getMe); // pending accounts see { pendingApproval: true }
router.patch('/me', ...requireAuth, updateMe);
// Pending accounts may ask to be deleted too (the waiting screen offers "Delete account").
router.post('/me/deletion-request', ...requireAuthAllowingPending, sensitiveLimiter, requestDeletion);
router.get('/org', ...requireAuth, getOrg);
export default router;
