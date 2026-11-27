import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  canDirectMessage, canCreateGroup, checkGroupComposition, isOwnParent, sameOrg, relationTo,
} from '../src/utils/messagingPolicy.js';

const SCHOOL_A = 'a'.repeat(24);
const SCHOOL_B = 'b'.repeat(24);
let seq = 0;
const mk = (role, extra = {}) => ({ _id: `id${(seq += 1)}`, role, school: SCHOOL_A, children: [], guardians: [], displayName: `${role}${seq}`, ...extra });

function family() {
  const kid = mk('student');
  const mom = mk('parent', { children: [kid._id] });
  kid.guardians = [mom._id];
  return { kid, mom };
}

describe('canDirectMessage', () => {
  test('student may message another student in the same school', () => {
    assert.equal(canDirectMessage(mk('student'), mk('student')).allowed, true);
  });

  test('student may not message a student in another school', () => {
    assert.equal(canDirectMessage(mk('student'), mk('student', { school: SCHOOL_B })).allowed, false);
  });

  test('dm.students restriction on either side blocks student to student', () => {
    const a = mk('student');
    const b = mk('student');
    assert.equal(canDirectMessage(a, b, { fromDisabled: ['dm.students'] }).allowed, false);
    assert.equal(canDirectMessage(a, b, { toDisabled: ['dm.students'] }).allowed, false);
  });

  test('student may message own parent but not another kid\'s parent', () => {
    const { kid, mom } = family();
    const otherParent = mk('parent');
    assert.equal(canDirectMessage(kid, mom).allowed, true);
    assert.equal(canDirectMessage(kid, otherParent).allowed, false);
  });

  test('ownership needs BOTH sides of the link (a one-sided link is treated as unlinked)', () => {
    // Arrange
    const kid = mk('student');
    const dad = mk('parent', { children: [kid._id] });
    const linkedKid = { ...kid, guardians: [dad._id] };
    // Act + Assert
    assert.equal(isOwnParent(kid, dad), false);
    assert.equal(canDirectMessage(dad, kid).allowed, false);
    assert.equal(isOwnParent(linkedKid, dad), true);
    assert.equal(canDirectMessage(dad, linkedKid).allowed, true);
  });

  test('parent may message own child only, never another parent', () => {
    const { kid, mom } = family();
    assert.equal(canDirectMessage(mom, kid).allowed, true);
    assert.equal(canDirectMessage(mom, mk('student')).allowed, false);
    assert.equal(canDirectMessage(mom, mk('parent')).allowed, false);
  });

  test('students and parents may message teachers and admins', () => {
    for (const role of ['student', 'parent']) {
      assert.equal(canDirectMessage(mk(role), mk('teacher')).allowed, true);
      assert.equal(canDirectMessage(mk(role), mk('admin')).allowed, true);
    }
  });

  test('teachers and admins may message everyone', () => {
    for (const from of ['teacher', 'admin']) {
      for (const to of ['student', 'parent', 'teacher', 'admin']) {
        assert.equal(canDirectMessage(mk(from), mk(to)).allowed, true, `${from}->${to}`);
      }
    }
  });

  test('cannot message yourself or an inactive user', () => {
    const t = mk('teacher');
    assert.equal(canDirectMessage(t, t).allowed, false);
    assert.equal(canDirectMessage(t, mk('student', { isActive: false })).allowed, false);
  });

  test('sameOrg is strict: a missing school matches nobody (no single-org fallback)', () => {
    assert.equal(sameOrg({ role: 'teacher', school: SCHOOL_A }, { role: 'student', school: undefined }), false);
    assert.equal(sameOrg({ role: 'teacher', school: undefined }, { role: 'student', school: undefined }), false);
    assert.equal(sameOrg({ role: 'teacher', school: SCHOOL_A }, { role: 'student', school: SCHOOL_B }), false);
    assert.equal(sameOrg({ role: 'teacher', school: SCHOOL_A }, { role: 'student', school: SCHOOL_A }), true);
  });
});

describe('canCreateGroup', () => {
  test('student group with classmates, teacher and own parent is allowed', () => {
    const { kid, mom } = family();
    assert.equal(canCreateGroup(kid, [mk('student'), mk('teacher'), mom]).allowed, true);
  });

  test('student group with another kid\'s parent is rejected', () => {
    const { kid } = family();
    assert.equal(canCreateGroup(kid, [mk('student'), mk('parent')]).allowed, false);
  });

  test('parent group may include teachers and own children but not other parents', () => {
    const { kid, mom } = family();
    assert.equal(canCreateGroup(mom, [kid, mk('teacher'), mk('admin')]).allowed, true);
    assert.equal(canCreateGroup(mom, [mk('teacher'), mk('parent')]).allowed, false);
  });

  test('groups.create restriction blocks creation', () => {
    const res = canCreateGroup(mk('student'), [mk('teacher')], { creatorDisabled: ['groups.create'] });
    assert.equal(res.allowed, false);
  });

  test('empty membership is rejected', () => {
    assert.equal(canCreateGroup(mk('teacher'), []).allowed, false);
  });

  test('teacher may not mix a student with another family\'s parent', () => {
    const { kid } = family();
    assert.equal(canCreateGroup(mk('teacher'), [kid, mk('parent')]).allowed, false);
  });

  test('teacher group of parents only is allowed', () => {
    assert.equal(canCreateGroup(mk('teacher'), [mk('parent'), mk('parent')]).allowed, true);
  });

  test('composition check respects per-student dm restrictions', () => {
    const a = mk('student');
    const b = mk('student');
    const res = checkGroupComposition([mk('teacher'), a, b], { [a._id]: ['dm.students'] });
    assert.equal(res.allowed, false);
  });
});

describe('relationTo', () => {
  test('labels parent, child and teacher relations', () => {
    const { kid, mom } = family();
    const t = mk('teacher');
    assert.equal(relationTo(kid, mom), 'parent');
    assert.equal(relationTo(mom, kid), 'child');
    assert.equal(relationTo(kid, t, { teacherIds: [t._id] }), 'teacher');
    assert.equal(relationTo(kid, mk('student')), undefined);
  });
});
