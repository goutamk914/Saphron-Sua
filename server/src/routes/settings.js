import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { getSettings, patchSettings } from '../controllers/settingsController.js';

const router = Router();
router.use(...requireAuth);
router.get('/', getSettings);
router.patch('/', patchSettings);
export default router;
