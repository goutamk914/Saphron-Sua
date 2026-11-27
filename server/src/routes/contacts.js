import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { sensitiveLimiter, contactRequestLimiter, contactReportLimiter } from '../http/rateLimits.js';
import {
  getContacts, postRequest, postAccept, postDecline, deleteContact, postBlock, postReport,
} from '../controllers/contactController.js';

// General (member) accounts only; organization accounts never have contacts.
const router = Router();
router.use(...requireAuth, requireRole('member'));
router.get('/', getContacts);
router.post('/requests', contactRequestLimiter, postRequest);
router.post('/:id/accept', sensitiveLimiter, postAccept);
router.post('/:id/decline', sensitiveLimiter, postDecline);
router.post('/:id/block', sensitiveLimiter, postBlock);
router.post('/:id/report', contactReportLimiter, postReport);
router.delete('/:id', sensitiveLimiter, deleteContact);
export default router;
