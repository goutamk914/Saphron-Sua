import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { listAlerts, getAlert, updateAlert } from '../controllers/safetyController.js';

const router = Router();
router.use(...requireAuth, requireRole('teacher', 'admin'));
router.get('/alerts', listAlerts);
router.get('/alerts/:id', getAlert);
router.post('/alerts/:id', updateAlert);
export default router;
