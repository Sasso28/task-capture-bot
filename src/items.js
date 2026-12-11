// Item lifecycle: save, edit and delete across Drive topic files, Calendar and D1.
// Callers handle parsing and replying; these functions only do the work.
// Items saved before topic storage still have their own Drive file; they are edited and deleted as before.

import { plan } from './dates.js';
import { markdown, eventBody, eventSummary, sectionMarkdown } from './format.js';
import { insertItem, updateItemRow, updateItemStatus, deleteItemRow, getItemLocation, deleteItemLocation, setGoalLink, listLinkedItems, unlinkAll, findItem } from './db.js';
import { folderId, updateFile, trashFile } from './google/drive.js';
import { createEvent, patchEvent, deleteEvent } from './google/calendar.js';
import { appendSection, replaceSection, removeSection } from './topic-files.js';
import { GOALS, STATUS_CATEGORIES, goalSectionMarkdown, refreshGoal } from './goals.js';

// An item's Drive section. A goal's section shows its progress, so it is built from its linked items.
// status: 'open', 'in_progress' or 'done'. doneAt: the Brussels date it was marked done.
export async function sectionFor(env, item, id, status = 'open', doneAt = null) {
  if (item.category === GOALS) return goalSectionMarkdown(item, id, await listLinkedItems(env, id), doneAt);
  return sectionMarkdown(item, id, doneAt, status === 'in_progress' ? ['- Status: In progress'] : []);
}

// The goal an item links to, for the confirmation message.
async function goalInfo(env, item) {
  if (!item.goal) return null;
  const g = await findItem(env, item.goal);
  return g ? { id: g.id, title: g.title } : null;
}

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
    section: await sectionFor(env, item, id),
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
  if (item.goal) {
    await setGoalLink(env, id, item.goal, item);
    await refreshGoal(env, token, item.goal);
  }
  return { id, item, plan: p, goal: await goalInfo(env, item) };
}

// row: the existing D1 row. updated: the new item from Claude. topic: resolved for the updated item.
// A to-do, study item or goal keeps its status. If the edit moves it to a category without one, it is open again.
export async function editItem(env, token, row, updated, today, topic) {
  const id = row.id;
  const keep = STATUS_CATEGORIES.includes(updated.category) && !(row.status === 'in_progress' && updated.category !== 'Things to study');
  const status = keep ? row.status || 'open' : 'open';
  const done = status === 'done' && updated.category === 'To do'; // drives the Calendar rules below
  const doneAt = status === 'done' ? row.done_at : null;
  const loc = await getItemLocation(env, id);
  if (loc) {
    const sameTopic = loc.category === updated.category && loc.topic_key === topic.topic_key;
    if (sameTopic) {
      await replaceSection(env, token, { itemId: id, section: await sectionFor(env, updated, id, status, doneAt) });
    } else {
      await removeSection(env, token, { itemId: id });
      await appendSection(env, token, {
        category: updated.category,
        topicKey: topic.topic_key,
        displayName: topic.display_name,
        section: await sectionFor(env, updated, id, status, doneAt),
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
  if ((row.status || 'open') !== status) await updateItemStatus(env, { id, status, doneAt, eventId });
  const oldGoal = row.goal_id || null;
  const newGoal = updated.goal || null;
  await setGoalLink(env, id, newGoal, updated);
  if (oldGoal && oldGoal !== newGoal) await refreshGoal(env, token, oldGoal);
  if (newGoal) await refreshGoal(env, token, newGoal);
  return { id, item: updated, plan: p, doneAt, goal: await goalInfo(env, updated) };
}

// The one place an item's status changes (/done, /undone, /doing). status: 'open', 'in_progress' or 'done'.
// A linked item's goal is rewritten afterwards, so its progress stays current.
// Done: the Drive section gets a status line and the Calendar event keeps its time, with ✅ added to its title.
// Open: the status line and the ✅ go. A to-do with no event gets a new reminder if its due time is still ahead.
// Returns the row as it is now.
export async function setStatus(env, token, row, status, today, now = Date.now()) {
  const item = JSON.parse(row.data);
  const id = row.id;
  const doneAt = status === 'done' ? today : null;

  const replaced = await replaceSection(env, token, { itemId: id, section: await sectionFor(env, item, id, status, doneAt) });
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
  if (row.goal_id) await refreshGoal(env, token, row.goal_id);
  return { ...row, status, done_at: doneAt, event_id: eventId };
}

export async function deleteItem(env, token, row) {
  const removed = await removeSection(env, token, { itemId: row.id });
  if (!removed && row.drive_file_id) await trashFile(token, row.drive_file_id); // legacy item
  if (row.event_id) await deleteEvent(token, row.event_id);
  await deleteItemLocation(env, row.id);
  await deleteItemRow(env, row.id);
  if (row.goal_id) await refreshGoal(env, token, row.goal_id);
  if (row.category === GOALS) {
    // Linked items stay, without the goal line in their Drive sections.
    for (const r of await unlinkAll(env, row.id)) {
      const data = JSON.parse(r.data);
      delete data.goal;
      await replaceSection(env, token, { itemId: r.id, section: await sectionFor(env, data, r.id, r.status, r.done_at) });
    }
  }
}

// /link and /unlink. goalRow null unlinks. Rewrites the item's section and both goals' sections.
export async function linkItem(env, token, row, goalRow) {
  const data = JSON.parse(row.data);
  const oldGoal = row.goal_id || null;
  const newGoal = goalRow ? goalRow.id : null;
  if (newGoal) data.goal = newGoal;
  else delete data.goal;
  await setGoalLink(env, row.id, newGoal, data);
  await replaceSection(env, token, { itemId: row.id, section: await sectionFor(env, data, row.id, row.status, row.done_at) });
  if (oldGoal && oldGoal !== newGoal) await refreshGoal(env, token, oldGoal);
  if (newGoal) await refreshGoal(env, token, newGoal);
}
