import { Router } from 'express';
import { requireAuth, authenticate, loadUserAllowingPending } from '../middleware/auth.js';
import { getMe, updateMe, getPublicConfig, getOrg } from '../controllers/authController.js';

const router = Router();
router.get('/config', getPublicConfig); // public
router.get('/me', authenticate, loadUserAllowingPending, getMe); // pending accounts see { pendingApproval: true }
router.patch('/me', ...requireAuth, updateMe);
router.get('/org', ...requireAuth, getOrg);
export default router;
