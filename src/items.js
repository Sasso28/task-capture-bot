// Item lifecycle: save, edit and delete across Drive, Calendar and D1.
// Callers handle parsing and replying; these functions only do the work.

import { plan } from './dates.js';
import { markdown, slug, eventBody } from './format.js';
import { insertItem, updateItemRow, deleteItemRow } from './db.js';
import { folderId, uploadFile, updateFile, trashFile } from './google/drive.js';
import { createEvent, patchEvent, deleteEvent } from './google/calendar.js';

function newId() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

export async function saveItem(env, token, item, today) {
  const id = newId();
  console.log('[save] start', id, item.category);
  const parent = await folderId(env, token, item.category);
  console.log('[save] folder ok', parent);
  const fileId = await uploadFile(token, `${id} - ${slug(item.title)}.md`, parent, markdown(item, id));
  console.log('[save] drive file ok', fileId);
  let eventId = null;
  let p = null;
  if (item.category === 'To do') {
    p = plan(item, today);
    eventId = await createEvent(token, eventBody(item, id, p));
    console.log('[save] calendar event ok', eventId);
  }
  await insertItem(env, { id, item, fileId, eventId });
  return { id, item, plan: p };
}

// row: the existing D1 row. updated: the new item from Claude.
export async function editItem(env, token, row, updated, today) {
  const id = row.id;
  const newParent = await folderId(env, token, updated.category);
  const oldParent = await folderId(env, token, row.category);
  await updateFile(token, row.drive_file_id, markdown(updated, id), newParent, oldParent);

  let eventId = row.event_id;
  let p = null;
  if (updated.category === 'To do') {
    p = plan(updated, today);
    if (eventId) {
      await patchEvent(token, eventId, eventBody(updated, id, p));
    } else {
      eventId = await createEvent(token, eventBody(updated, id, p));
    }
  } else if (eventId) {
    await deleteEvent(token, eventId);
    eventId = null;
  }

  await updateItemRow(env, { id, item: updated, eventId });
  return { id, item: updated, plan: p };
}

export async function deleteItem(env, token, row) {
  if (row.drive_file_id) await trashFile(token, row.drive_file_id);
  if (row.event_id) await deleteEvent(token, row.event_id);
  await deleteItemRow(env, row.id);
}
