// Quiet-hours evaluation (pure). Times are "HH:MM" in the school's timezone.
const MINUTES_PER_HOUR = 60;
const DEFAULT_TZ = 'America/New_York';

export function parseTime(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * MINUTES_PER_HOUR + min;
}

/** Minutes since local midnight for `date` in `timeZone` (falls back to UTC on bad tz). */
export function minutesInZone(date, timeZone = DEFAULT_TZ) {
  const fmt = (tz) => new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  let parts;
  try {
    parts = fmt(timeZone);
  } catch {
    parts = fmt('UTC');
  }
  const get = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
  return (get('hour') % 24) * MINUTES_PER_HOUR + get('minute');
}

/** True when `minutes` falls in [start, end) — handles windows that wrap midnight. */
export function inWindow(minutes, start, end) {
  if (start === null || end === null || start === end) return false;
  return start < end
    ? minutes >= start && minutes < end
    : minutes >= start || minutes < end;
}

/** True when the effective settings put `now` inside the user's quiet hours. */
export function isQuietHours(values, now = new Date(), timeZone = DEFAULT_TZ) {
  if (!values?.['quietHours.enabled']) return false;
  return inWindow(
    minutesInZone(now, timeZone),
    parseTime(values['quietHours.start']),
    parseTime(values['quietHours.end'])
  );
}
