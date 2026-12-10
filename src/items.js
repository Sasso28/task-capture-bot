// Item lifecycle: save, edit and delete across Drive topic files, Calendar and D1.
// Callers handle parsing and replying; these functions only do the work.
// Items saved before topic storage still have their own Drive file; they are edited and deleted as before.

import { plan } from './dates.js';
import { markdown, eventBody, eventSummary, sectionMarkdown } from './format.js';
import { insertItem, updateItemRow, updateItemStatus, deleteItemRow, getItemLocation, deleteItemLocation } from './db.js';
import { folderId, updateFile, trashFile } from './google/drive.js';
import { createEvent, patchEvent, deleteEvent } from './google/calendar.js';
import { appendSection, replaceSection, removeSection } from './topic-files.js';

function newId() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

// topic: { topic_key, display_name } from resolveTopic. Only used for To do, Ideas and Things to study.
export async function saveItem(env, token, item, today, topic) {
  const id = newId();
  console.log('[save] start', id, item.category, topic.topic_key);
  await appendSection(env, token, {
    category: item.category,
    topicKey: topic.topic_key,
    displayName: topic.display_name,
    section: sectionMarkdown(item, id),
    itemId: id,
  });
  console.log('[save] topic section ok');
  let eventId = null;
  let p = null;
  if (item.category === 'To do') {
    p = plan(item, today);
    eventId = await createEvent(token, eventBody(item, id, p));
    console.log('[save] calendar event ok', eventId);
  }
  await insertItem(env, { id, item, fileId: null, eventId });
  return { id, item, plan: p };
}

// row: the existing D1 row. updated: the new item from Claude. topic: resolved for the updated item.
// A done To do keeps its status. If the edit turns it into another category, it is open again.
export async function editItem(env, token, row, updated, today, topic) {
  const id = row.id;
  const done = row.status === 'done' && updated.category === 'To do';
  const doneAt = done ? row.done_at : null;
  const loc = await getItemLocation(env, id);
  if (loc) {
    const sameTopic = loc.category === updated.category && loc.topic_key === topic.topic_key;
    if (sameTopic) {
      await replaceSection(env, token, { itemId: id, section: sectionMarkdown(updated, id, doneAt) });
    } else {
      await removeSection(env, token, { itemId: id });
      await appendSection(env, token, {
        category: updated.category,
        topicKey: topic.topic_key,
        displayName: topic.display_name,
        section: sectionMarkdown(updated, id, doneAt),
        itemId: id,
      });
    }
  } else {
    // Legacy item with its own Drive file.
    const newParent = await folderId(env, token, updated.category);
    const oldParent = await folderId(env, token, row.category);
    await updateFile(token, row.drive_file_id, markdown(updated, id, doneAt), newParent, oldParent);
  }

  let eventId = row.event_id;
  let p = null;
  if (done) {
    // Done: no new reminder. An existing event follows the edit and keeps its ✅.
    if (eventId) await patchEvent(token, eventId, eventBody(updated, id, plan(updated, today), true));
  } else if (updated.category === 'To do') {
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
  if (row.status === 'done' && !done) await updateItemStatus(env, { id, status: 'open', doneAt: null, eventId });
  return { id, item: updated, plan: p, doneAt };
}

// The one place an item's status changes (/done, /undone). status: 'open' or 'done'.
// Done: the Drive section gets a status line and the Calendar event keeps its time, with ✅ added to its title.
// Open: the status line and the ✅ go. A to-do with no event gets a new reminder if its due time is still ahead.
// Returns the row as it is now.
export async function setStatus(env, token, row, status, today, now = Date.now()) {
  const item = JSON.parse(row.data);
  const id = row.id;
  const doneAt = status === 'done' ? today : null;

  const replaced = await replaceSection(env, token, { itemId: id, section: sectionMarkdown(item, id, doneAt) });
  if (!replaced && row.drive_file_id) {
    // Legacy item with its own Drive file.
    const parent = await folderId(env, token, row.category);
    await updateFile(token, row.drive_file_id, markdown(item, id, doneAt), parent, parent);
  }

  let eventId = row.event_id;
  if (eventId) {
    try {
      await patchEvent(token, eventId, { summary: eventSummary(item, status === 'done') });
    } catch (err) {
      if (err.status !== 404 && err.status !== 410) throw err;
      eventId = null; // deleted in Calendar by hand
    }
  }
  if (status === 'open' && !eventId && item.due_date) {
    const p = plan(item, today);
    if (p.alertUtc > now) eventId = await createEvent(token, eventBody(item, id, p));
  }

  await updateItemStatus(env, { id, status, doneAt, eventId });
  return { ...row, status, done_at: doneAt, event_id: eventId };
}

export async function deleteItem(env, token, row) {
  const removed = await removeSection(env, token, { itemId: row.id });
  if (!removed && row.drive_file_id) await trashFile(token, row.drive_file_id); // legacy item
  if (row.event_id) await deleteEvent(token, row.event_id);
  await deleteItemLocation(env, row.id);
  await deleteItemRow(env, row.id);
}
