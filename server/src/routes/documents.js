import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { upload } from '../config/upload.js';
import { uploadLimiter } from '../http/rateLimits.js';
import { listDocuments, acknowledgeDocument } from '../controllers/documentController.js';
import { uploadDocument, downloadDocument, deleteDocument } from '../controllers/documentFileController.js';

const router = Router();
router.use(...requireAuth);
router.get('/', listDocuments);
router.post('/', requireRole('teacher', 'admin'), uploadLimiter, upload.single('file'), uploadDocument);
router.get('/:id/download', downloadDocument);
router.delete('/:id', requireRole('teacher', 'admin'), deleteDocument);
router.post('/:id/acknowledge', acknowledgeDocument);
export default router;
