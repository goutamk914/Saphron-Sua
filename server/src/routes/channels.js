import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { sendMessageLimiters } from '../http/rateLimits.js';
import { listChannels, createChannel, updateChannel, deleteChannel, listPosts, createPost } from '../controllers/channelController.js';

const router = Router();
router.use(...requireAuth);
router.get('/', listChannels);
router.post('/', requireRole('teacher', 'admin'), createChannel);
router.patch('/:id', requireRole('teacher', 'admin'), updateChannel);
router.delete('/:id', requireRole('admin'), deleteChannel);
router.get('/:id/posts', listPosts);
router.post('/:id/posts', ...sendMessageLimiters, createPost);
export default router;
