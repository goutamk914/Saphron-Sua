import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { importLimiter, sensitiveLimiter } from '../http/rateLimits.js';
import { listUsers, createUser, updateUser, deactivateUser, approveUser, listClassrooms } from '../controllers/adminController.js';
import { getAnalytics } from '../controllers/analyticsController.js';
import { listAudit } from '../controllers/auditController.js';
import { listDeletionRequests, decideDeletionRequest } from '../controllers/deletionController.js';
import {
  getSchool, upsertSchool, onboarding, rosterImport, createClassroom, updateClassroom, linkGuardians, unlinkGuardian,
} from '../controllers/onboardingController.js';
import { getPolicies, putPolicies } from '../controllers/settingsController.js';

const router = Router();
router.use(...requireAuth, requireRole('admin'));
router.get('/users', listUsers);
router.post('/users', sensitiveLimiter, createUser);
router.patch('/users/:id', sensitiveLimiter, updateUser);
router.delete('/users/:id', sensitiveLimiter, deactivateUser);
router.post('/users/:id/approve', sensitiveLimiter, approveUser);
router.post('/users/:id/guardians', sensitiveLimiter, linkGuardians);
router.delete('/users/:id/guardians/:parentId', sensitiveLimiter, unlinkGuardian);
router.get('/deletion-requests', listDeletionRequests);
router.post('/deletion-requests/:id', sensitiveLimiter, decideDeletionRequest);
router.get('/audit', listAudit);
router.get('/classrooms', listClassrooms);
router.post('/classrooms', createClassroom);
router.patch('/classrooms/:id', updateClassroom);
router.get('/analytics', getAnalytics);
router.get('/school', getSchool);
router.post('/school', upsertSchool);
router.get('/policies', getPolicies);
router.put('/policies', putPolicies);
router.post('/onboarding', importLimiter, onboarding);
router.post('/roster/import', importLimiter, rosterImport);
export default router;
