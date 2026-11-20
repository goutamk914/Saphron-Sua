import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { listUsers, createUser, updateUser, deactivateUser, approveUser, listClassrooms, getAnalytics } from '../controllers/adminController.js';
import {
  getSchool, upsertSchool, onboarding, rosterImport, createClassroom, updateClassroom, linkGuardians,
} from '../controllers/onboardingController.js';
import { getPolicies, putPolicies } from '../controllers/settingsController.js';

const router = Router();
router.use(...requireAuth, requireRole('admin'));
router.get('/users', listUsers);
router.post('/users', createUser);
router.patch('/users/:id', updateUser);
router.delete('/users/:id', deactivateUser);
router.post('/users/:id/approve', approveUser);
router.post('/users/:id/guardians', linkGuardians);
router.get('/classrooms', listClassrooms);
router.post('/classrooms', createClassroom);
router.patch('/classrooms/:id', updateClassroom);
router.get('/analytics', getAnalytics);
router.get('/school', getSchool);
router.post('/school', upsertSchool);
router.get('/policies', getPolicies);
router.put('/policies', putPolicies);
router.post('/onboarding', onboarding);
router.post('/roster/import', rosterImport);
export default router;
