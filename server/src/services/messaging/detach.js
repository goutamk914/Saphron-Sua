import Conversation from '../../models/Conversation.js';
import User from '../../models/User.js';
import { disconnectUser } from '../../realtime/bus.js';
import { sameTenant } from '../tenancy.js';
import { CHAT_TYPES } from './access.js';

const idStr = (x) => String(x?._id ?? x);

/**
 * After an account changes tenant (a member joins a school, or an org account becomes a
 * general account), remove it from every DM and group that has someone outside its new
 * tenant, and drop its live sockets so typing, read receipts and presence stop at once.
 * Messages are kept.
 * @param {{ _id: unknown, role: string, school?: unknown }} user the account AFTER the change
 * @returns {Promise<number>} conversations left
 */
export async function leaveOtherTenantChats(user) {
  const me = idStr(user);
  const convos = await Conversation.find({ participants: user._id, type: { $in: CHAT_TYPES } }).select('participants').lean();
  const otherIds = [...new Set(convos.flatMap((c) => c.participants.map(idStr)).filter((id) => id !== me))];
  const people = await User.find({ _id: { $in: otherIds } }).select('role school').lean();
  const byId = new Map(people.map((p) => [idStr(p), p]));
  const leave = convos.filter((c) => c.participants.some((p) => idStr(p) !== me && !sameTenant(user, byId.get(idStr(p)))));
  if (leave.length) {
    await Conversation.updateMany({ _id: { $in: leave.map((c) => c._id) } }, { $pull: { participants: user._id, admins: user._id } });
  }
  disconnectUser([user._id]);
  return leave.length;
}
