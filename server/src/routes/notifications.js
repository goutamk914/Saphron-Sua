import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { listNotifications, markRead, markAllRead, getPushKey, subscribePush, unsubscribePush } from '../controllers/notificationController.js';
import { getV1NotificationSettings, patchV1NotificationSettings } from '../controllers/settingsController.js';

const router = Router();
router.use(...requireAuth);
router.get('/', listNotifications);
router.get('/settings', getV1NotificationSettings);
router.patch('/settings', patchV1NotificationSettings);
router.get('/push/key', getPushKey);
router.post('/push/subscribe', subscribePush);
router.post('/push/unsubscribe', unsubscribePush);
router.post('/read-all', markAllRead);
router.post('/:id/read', markRead);
export default router;
