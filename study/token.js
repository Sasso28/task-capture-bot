// Study link tokens: random 256-bit values, their SHA-256 hashes, and midnight-Brussels expiry.

import { localToUtc } from '../src/dates.js';

// 32 random bytes as URL-safe base64, no padding (43 characters).
export function makeToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// SHA-256 of the token as lowercase hex. Only this hash is stored.
export async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// UTC ms of 00:00 Brussels on the day after dayStr (YYYY-MM-DD).
export function expiresAtUtc(dayStr) {
  const [y, mo, d] = dayStr.split('-').map(Number);
  const next = new Date(Date.UTC(y, mo - 1, d + 1)).toISOString().slice(0, 10);
  return localToUtc(next, '00:00');
}

export function isValidTokenShape(token) {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}
