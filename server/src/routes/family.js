import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { listChildren, listChildConversations, getChildConversation, getChildControls, putChildControls } from '../controllers/familyController.js';

const router = Router();
router.use(...requireAuth, requireRole('parent'));
router.get('/children', listChildren);
router.get('/children/:childId/conversations', listChildConversations);
router.get('/children/:childId/conversations/:id', getChildConversation);
router.get('/children/:childId/controls', getChildControls);
router.put('/children/:childId/controls', putChildControls);
export default router;
