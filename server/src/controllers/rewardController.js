import mongoose from 'mongoose';
import { asyncHandler, httpError } from '../utils/asyncHandler.js';
import Reward, { Badge } from '../models/Reward.js';
import User from '../models/User.js';
import { notify, notifyMany } from '../utils/notify.js';
import { assertId, optionalQueryId, optionalText, requireText, parseLimit, parseBefore } from '../utils/validate.js';
import { studentIdsForTeacher } from '../services/safetyScope.js';
import { parseIntInRange } from '../services/events/validate.js';
import { withSafePhoto } from '../utils/profile.js';

const REASON_MAX = 200;
const BADGE_KEY_RE = /^[a-z0-9_-]{1,40}$/;
const POINTS_MAX = 1000;

// GET /api/rewards/badges - badge catalog.
export const listBadges = asyncHandler(async (_req, res) => {
  const badges = await Badge.find().sort({ points: 1 }).limit(200).lean();
  res.json({ badges });
});

/** Students whose rewards the user may see: own / own children / a teacher's students / anyone (admin). Any other role: 403. */
async function scopeStudentIds(me, requested) {
  if (me.role === 'student') return [String(me._id)];
  if (me.role === 'parent') {
    const kids = await User.find({ _id: { $in: me.children || [] }, guardians: me._id }).select('_id').lean();
    return kids.map((k) => String(k._id));
  }
  if (me.role === 'teacher') {
    const mine = await studentIdsForTeacher(me);
    if (requested && !mine.includes(requested)) throw httpError(403, 'You can only view rewards for your own students.');
    return requested ? [requested] : mine;
  }
  if (me.role === 'admin') return requested ? [requested] : null; // admin: everyone
  throw httpError(403, 'Rewards are only available to school accounts.');
}

/** Points across ALL of the scoped students' rewards (not just this page). */
async function totalPoints(studentIds) {
  const match = studentIds ? { student: { $in: studentIds.map((id) => new mongoose.Types.ObjectId(id)) } } : {};
  const [row] = await Reward.aggregate([{ $match: match }, { $group: { _id: null, points: { $sum: '$points' } } }]);
  return row?.points || 0;
}

// GET /api/rewards?student=&before=&limit= - newest first, paged.
export const listRewards = asyncHandler(async (req, res) => {
  const requested = optionalQueryId(req.query.student, 'student');
  const before = parseBefore(req.query.before);
  const limit = parseLimit(req.query.limit);
  const studentIds = await scopeStudentIds(req.user, requested);
  const filter = {
    ...(studentIds ? { student: { $in: studentIds } } : {}),
    ...(before ? { awardedAt: { $lt: before } } : {}),
  };
  const rows = await Reward.find(filter).sort({ awardedAt: -1 }).limit(limit + 1)
    .populate('badge').populate('student', 'displayName gradeLevel photoURL').populate('awardedBy', 'displayName role').lean();
  const rewards = rows.slice(0, limit).map((r) => ({ ...r, student: withSafePhoto(r.student) }));
  res.json({ rewards, totalPoints: await totalPoints(studentIds), hasMore: rows.length > limit });
});

// POST /api/rewards { studentId, badgeKey, reason? } - teachers only for their own students.
export const grantReward = asyncHandler(async (req, res) => {
  const studentId = assertId(req.body?.studentId, 'studentId');
  const badgeKey = requireText(req.body?.badgeKey, 'badgeKey', 40);
  const reason = optionalText(req.body?.reason, 'reason', REASON_MAX) || '';
  if (req.user.role === 'teacher' && !(await studentIdsForTeacher(req.user)).includes(studentId)) {
    throw httpError(403, 'You can only reward students in your own classrooms.');
  }
  const [student, badge] = await Promise.all([User.findById(studentId), Badge.findOne({ key: badgeKey })]);
  if (!student || student.role !== 'student') throw httpError(404, 'Student not found.');
  if (!badge) throw httpError(404, 'Badge not found.');
  const reward = await Reward.create({ student: student._id, badge: badge._id, awardedBy: req.user._id, reason, points: badge.points });
  await reward.populate('badge');
  await notify(student._id, {
    type: 'reward', title: `You earned the ${badge.label}!`, body: reason || 'Great job!', link: '/rewards', refModel: 'Reward', refId: reward._id,
  });
  await notifyMany(student.guardians || [], { type: 'reward', title: `${student.displayName} earned the ${badge.label}`, body: reason, link: '/rewards' });
  res.status(201).json({ reward });
});

// POST /api/rewards/badges - admin creates a badge type.
export const createBadge = asyncHandler(async (req, res) => {
  const key = requireText(req.body?.key, 'key', 40);
  if (!BADGE_KEY_RE.test(key)) throw httpError(400, 'key may contain lowercase letters, digits, "_" and "-".');
  const badge = await Badge.create({
    key,
    label: requireText(req.body?.label, 'label', 80),
    description: optionalText(req.body?.description, 'description', REASON_MAX) || '',
    icon: optionalText(req.body?.icon, 'icon', 40) || 'star',
    color: optionalText(req.body?.color, 'color', 40) || 'sun',
    points: parseIntInRange(req.body?.points ?? 10, 'points', 0, POINTS_MAX),
  });
  res.status(201).json({ badge });
});
