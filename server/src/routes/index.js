import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { featureGate } from '../middleware/featureGate.js';
import auth from './auth.js';
import dashboard from './dashboard.js';
import messages from './messages.js';
import channels from './channels.js';
import family from './family.js';
import safety from './safety.js';
import settings from './settings.js';
import tickets from './tickets.js';
import events from './events.js';
import documents from './documents.js';
import surveys from './surveys.js';
import rewards from './rewards.js';
import notifications from './notifications.js';
import admin from './admin.js';

// Authenticate first, then refuse pages/features disabled by school policy or a parent.
const gated = (feature) => [...requireAuth, featureGate(feature)];

const router = Router();
router.use('/auth', auth);
router.use('/dashboard', dashboard);
router.use('/messages', gated('messages'), messages);
router.use('/channels', gated('announcements'), channels);
router.use('/family', family);
router.use('/safety', safety);
router.use('/settings', settings);
router.use('/tickets', gated('tickets'), tickets);
router.use('/events', gated('events'), events);
router.use('/documents', gated('documents'), documents);
router.use('/surveys', gated('surveys'), surveys);
router.use('/rewards', gated('rewards'), rewards);
router.use('/notifications', notifications);
router.use('/admin', admin);
export default router;
