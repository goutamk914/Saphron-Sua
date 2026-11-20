import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseTime, inWindow, minutesInZone, isQuietHours } from '../src/utils/quietHours.js';

const at = (iso) => new Date(iso);
const qh = (start, end, enabled = true) => ({ 'quietHours.enabled': enabled, 'quietHours.start': start, 'quietHours.end': end });

describe('quiet hours', () => {
  test('parseTime handles valid and invalid input', () => {
    assert.equal(parseTime('07:30'), 450);
    assert.equal(parseTime('24:00'), null);
    assert.equal(parseTime('7:30'), null);
    assert.equal(parseTime(undefined), null);
  });

  test('inWindow supports same-day and overnight windows', () => {
    assert.equal(inWindow(600, 540, 660), true);
    assert.equal(inWindow(660, 540, 660), false);
    assert.equal(inWindow(23 * 60, 21 * 60, 7 * 60), true);
    assert.equal(inWindow(6 * 60, 21 * 60, 7 * 60), true);
    assert.equal(inWindow(12 * 60, 21 * 60, 7 * 60), false);
    assert.equal(inWindow(100, 100, 100), false);
  });

  test('minutesInZone converts to the school timezone and tolerates bad zones', () => {
    assert.equal(minutesInZone(at('2026-01-15T12:00:00Z'), 'UTC'), 720);
    assert.equal(minutesInZone(at('2026-01-15T12:00:00Z'), 'America/New_York'), 420);
    assert.equal(minutesInZone(at('2026-01-15T12:00:00Z'), 'Not/AZone'), 720);
  });

  test('isQuietHours respects enabled flag and timezone', () => {
    const lateNight = at('2026-01-15T03:30:00Z'); // 22:30 in New York
    assert.equal(isQuietHours(qh('21:00', '07:00'), lateNight, 'America/New_York'), true);
    assert.equal(isQuietHours(qh('21:00', '07:00', false), lateNight, 'America/New_York'), false);
    assert.equal(isQuietHours(qh('21:00', '07:00'), at('2026-01-15T17:00:00Z'), 'America/New_York'), false);
  });
});
