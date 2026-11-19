// Google Calendar: reminder events on the primary calendar.

import { gapi } from './auth.js';

const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

export async function createEvent(token, body) {
  return (await gapi(token, `${CAL}?fields=id`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })).id;
}

export async function patchEvent(token, eventId, body) {
  await gapi(token, `${CAL}/${eventId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function deleteEvent(token, eventId) {
  try {
    await gapi(token, `${CAL}/${eventId}`, { method: 'DELETE' });
  } catch (err) {
    if (err.status !== 404 && err.status !== 410) throw err; // already gone is fine
  }
}
