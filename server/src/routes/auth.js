import { Router } from 'express';
import { requireAuth, requireAuthAllowingAgeCheck } from '../middleware/auth.js';
import { authFailureLimiter, sensitiveLimiter } from '../http/rateLimits.js';
import { getMe, updateMe, getPublicConfig, getOrg, postAge } from '../controllers/authController.js';
import { requestDeletion } from '../controllers/deletionController.js';

const router = Router();
// Failed auth calls (bad tokens, unknown accounts) from one IP are limited; successful ones are not.
router.use(authFailureLimiter);
router.get('/config', getPublicConfig); // public
// Pending accounts see { pendingApproval: true }; general accounts before the age check see { needsAgeCheck: true }.
router.get('/me', ...requireAuthAllowingAgeCheck, getMe);
router.post('/me/age', ...requireAuthAllowingAgeCheck, sensitiveLimiter, postAge);
router.patch('/me', ...requireAuth, updateMe);
// Pending accounts may ask to be deleted too (the waiting screen offers "Delete account").
router.post('/me/deletion-request', ...requireAuthAllowingAgeCheck, sensitiveLimiter, requestDeletion);
router.get('/org', ...requireAuth, getOrg);
export default router;
