import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS, effectiveSettings, applySettingsPatch, sanitizeControls, sanitizePolicies,
  publicSchema, toV1Prefs, fromV1Prefs, SettingsError,
} from '../src/utils/settings.js';

const student = (extra = {}) => ({ role: 'student', settings: {}, parentControls: { locked: {}, disabled: [] }, ...extra });
const school = (studentPolicy = {}) => ({ policies: { student: { locked: {}, disabled: [], ...studentPolicy } } });

describe('effectiveSettings', () => {
  test('falls back to defaults (students default to no lock-screen previews)', () => {
    const { values, locks, disabled } = effectiveSettings(student(), null);
    assert.deepEqual(values, { ...DEFAULT_SETTINGS, 'delivery.preview': false });
    assert.deepEqual(locks, {});
    assert.deepEqual(disabled, []);
  });

  test('C-DP-3: adults keep previews on by default; a student may still opt in', () => {
    // Act
    const parent = effectiveSettings({ role: 'parent', settings: {} }, null);
    const optedIn = effectiveSettings(student({ settings: { 'delivery.preview': true } }), null);
    // Assert
    assert.equal(parent.values['delivery.preview'], true);
    assert.equal(optedIn.values['delivery.preview'], true);
  });

  test('user values override defaults; invalid stored values are ignored', () => {
    const { values } = effectiveSettings(student({ settings: { 'delivery.sound': false, 'quietHours.start': 'bad' } }), null);
    assert.equal(values['delivery.sound'], false);
    assert.equal(values['quietHours.start'], '21:00');
  });

  test('school lock beats parent lock beats user value', () => {
    const user = student({
      settings: { 'delivery.sound': true, 'appearance.theme': 'dark' },
      parentControls: { locked: { 'delivery.sound': false, 'appearance.theme': 'light' }, disabled: [] },
    });
    const { values, locks } = effectiveSettings(user, school({ locked: { 'delivery.sound': true } }));
    assert.equal(values['delivery.sound'], true);
    assert.deepEqual(locks['delivery.sound'], { by: 'school', value: true });
    assert.equal(values['appearance.theme'], 'light');
    assert.deepEqual(locks['appearance.theme'], { by: 'parent', value: 'light' });
  });

  test('disabled lists are unioned and de-duplicated', () => {
    const user = student({ parentControls: { locked: {}, disabled: ['dm.students', 'events'] } });
    const { disabled } = effectiveSettings(user, school({ disabled: ['events', 'rewards'] }));
    assert.deepEqual(disabled.sort(), ['dm.students', 'events', 'rewards']);
  });

  test('parent controls only apply to students', () => {
    const teacher = { role: 'teacher', parentControls: { locked: { 'delivery.sound': false }, disabled: ['events'] } };
    const eff = effectiveSettings(teacher, null);
    assert.equal(eff.values['delivery.sound'], true);
    assert.deepEqual(eff.disabled, []);
  });
});

describe('applySettingsPatch', () => {
  test('returns a new merged object without mutating the user', () => {
    const user = student({ settings: { 'delivery.sound': false } });
    const next = applySettingsPatch(user, null, { 'appearance.theme': 'dark' });
    assert.deepEqual(next, { 'delivery.sound': false, 'appearance.theme': 'dark' });
    assert.deepEqual(user.settings, { 'delivery.sound': false });
  });

  test('locked key is rejected with 403', () => {
    const user = student({ parentControls: { locked: { 'delivery.email': false }, disabled: [] } });
    assert.throws(() => applySettingsPatch(user, null, { 'delivery.email': true }), (e) => e instanceof SettingsError && e.status === 403);
  });

  test('unknown key or bad value is rejected with 400', () => {
    assert.throws(() => applySettingsPatch(student(), null, { nope: true }), (e) => e.status === 400);
    assert.throws(() => applySettingsPatch(student(), null, { 'quietHours.end': '25:00' }), (e) => e.status === 400);
    assert.throws(() => applySettingsPatch(student(), null, { 'appearance.theme': 'neon' }), (e) => e.status === 400);
    assert.throws(() => applySettingsPatch(student(), null, ['x']), (e) => e.status === 400);
  });
});

describe('sanitizers and v1 bridge', () => {
  test('sanitizeControls validates keys, values and features', () => {
    assert.deepEqual(sanitizeControls({ locked: { 'delivery.sound': false }, disabled: ['events', 'events'] }),
      { locked: { 'delivery.sound': false }, disabled: ['events'] });
    assert.throws(() => sanitizeControls({ disabled: ['hacking'] }), (e) => e.status === 400);
    assert.throws(() => sanitizeControls({ locked: { 'delivery.sound': 'loud' } }), (e) => e.status === 400);
  });

  test('sanitizePolicies fills every role and rejects unknown roles', () => {
    const p = sanitizePolicies({ student: { disabled: ['dm.students'] } });
    assert.deepEqual(Object.keys(p), ['student', 'parent', 'teacher']);
    assert.deepEqual(p.student.disabled, ['dm.students']);
    assert.throws(() => sanitizePolicies({ admin: {} }), (e) => e.status === 400);
  });

  test('publicSchema lists every key with enum options', () => {
    const schema = publicSchema();
    assert.equal(schema.length, Object.keys(DEFAULT_SETTINGS).length);
    assert.deepEqual(schema.find((s) => s.key === 'appearance.theme').options, ['system', 'light', 'dark']);
  });

  test('v1 prefs round-trip onto new keys', () => {
    const patch = fromV1Prefs({ messages: false, channel: 'both', bogus: 1 });
    assert.deepEqual(patch, { 'notifications.messages': false, 'delivery.email': true });
    const v1 = toV1Prefs({ ...DEFAULT_SETTINGS, ...patch });
    assert.equal(v1.messages, false);
    assert.equal(v1.channel, 'both');
  });
});
