// Europe/Brussels time helpers and the reminder rules.

export const TZ = 'Europe/Brussels';

function brusselsParts(utcMs) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(utcMs))
      .map((x) => [x.type, x.value])
  );
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

function offsetMinutes(utcMs) {
  const p = brusselsParts(utcMs);
  return (Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - utcMs) / 60000;
}

// Convert a Brussels wall-clock date+time into a UTC timestamp (handles DST).
export function localToUtc(dateStr, timeStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const off = offsetMinutes(guess);
  let utc = guess - off * 60000;
  const off2 = offsetMinutes(utc);
  if (off2 !== off) utc = guess - off2 * 60000;
  return utc;
}

export function todayBrussels() {
  const p = brusselsParts(Date.now());
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

export function fmtBrussels(utcMs) {
  return new Date(utcMs).toLocaleString('en-GB', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' });
}

// Reminder rule: due at least 2 days after today -> alert the day before; otherwise alert 1 hour before.
// No time given -> 09:00. Calendar event lasts 30 minutes.
export function plan(item, today) {
  const dueUtc = localToUtc(item.due_date, item.due_time || '09:00');
  const daysAhead = (Date.parse(item.due_date) - Date.parse(today)) / 86400000;
  const alertUtc = daysAhead >= 2 ? dueUtc - 24 * 3600 * 1000 : dueUtc - 3600 * 1000;
  return { dueUtc, alertUtc, endUtc: alertUtc + 30 * 60000 };
}
