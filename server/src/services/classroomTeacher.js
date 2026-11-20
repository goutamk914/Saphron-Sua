import Classroom from '../models/Classroom.js';
import Conversation from '../models/Conversation.js';
import User from '../models/User.js';

const idStr = (x) => (x == null ? null : String(x._id ?? x));

const classChannelFilter = (roomId) => ({ type: 'channel', 'channel.kind': 'class', 'channel.audience.classrooms': roomId });

/** The class channel follows its teacher: old teacher out of managers/createdBy, new teacher in. */
async function repointClassChannel(roomId, oldId, newId) {
  const channel = await Conversation.findOne(classChannelFilter(roomId)).select('createdBy channel.managers').lean();
  if (!channel) return;
  const managers = [...new Set([
    ...(channel.channel?.managers || []).map(idStr).filter((id) => id !== oldId),
    newId,
  ])];
  const createdBy = !channel.createdBy || idStr(channel.createdBy) === oldId ? newId : idStr(channel.createdBy);
  await Conversation.updateOne({ _id: channel._id }, { $set: { 'channel.managers': managers, createdBy } });
}

/**
 * Make `newTeacherId` the teacher of `classroom` everywhere it is denormalized:
 * Classroom.teacher, both teachers' `teachesClassrooms`, and the class channel.
 * Shared by onboarding/import and the admin classroom endpoints so a replaced
 * teacher never keeps access to the old room's students.
 * @param {{ _id: unknown, teacher?: unknown }} classroom
 * @param {unknown} newTeacherId
 */
export async function setClassroomTeacher(classroom, newTeacherId) {
  const roomId = classroom._id;
  const oldId = idStr(classroom.teacher);
  const newId = idStr(newTeacherId);
  if (oldId !== newId) {
    await Classroom.updateOne({ _id: roomId }, { $set: { teacher: newId } });
    if (oldId) await User.updateOne({ _id: oldId }, { $pull: { teachesClassrooms: roomId } });
    await repointClassChannel(roomId, oldId, newId);
  }
  await User.updateOne({ _id: newId }, { $addToSet: { teachesClassrooms: roomId } });
}
