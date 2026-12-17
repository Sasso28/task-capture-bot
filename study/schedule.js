// Study schedule: Brussels hour checks for the daily send and the Brussels day key.

import { brusselsDate, TZ } from '../src/dates.js';

const hourFormat = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' });

// Brussels hour (0-23) of a UTC timestamp.
export function brusselsHour(utcMs) {
  return Number(hourFormat.format(new Date(utcMs)));
}

// True only when the Brussels hour is 18, so the two cron runs send once between them.
export function isSendHour(utcMs) {
  return brusselsHour(utcMs) === 18;
}

// Brussels calendar date (YYYY-MM-DD) used as the set's day.
export function dayKey(utcMs) {
  return brusselsDate(utcMs);
}
