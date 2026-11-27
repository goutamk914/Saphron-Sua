import { Router } from 'express';
import { requireAuth, requireAuthAllowingPending } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { parentCodeFailureLimiter, parentCodeIpFailureLimiter, sensitiveLimiter } from '../http/rateLimits.js';
import { issue, listStudents, redeem, revoke } from '../controllers/parentCodeController.js';

const router = Router();
const staff = [...requireAuth, requireRole('admin', 'teacher')];
router.get('/students', ...staff, listStudents);
router.post('/', ...staff, sensitiveLimiter, issue);
router.delete('/students/:studentId', ...staff, sensitiveLimiter, revoke);
// A pending self-signup may redeem a code: that is how it gets approved automatically.
// Wrong codes are limited per IP and per account per hour on top of the per-minute sensitive limit.
router.post('/redeem', ...requireAuthAllowingPending, parentCodeIpFailureLimiter, parentCodeFailureLimiter, sensitiveLimiter, redeem);
export default router;
