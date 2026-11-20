// Topic files in Drive. Each topic is one or more Markdown parts; each item is a "## [ID] Title" section.
// The script alone decides where a section goes. A per-topic lock stops concurrent writes from overwriting each other.

import { folderId, uploadFile, updateFile, readFile, trashFile } from './google/drive.js';
import { MAX_PART_BYTES, partFileName } from './topics.js';
import {
  listPartsByCategory,
  upsertPart,
  deletePart,
  setItemLocation,
  getItemLocation,
  deleteItemLocation,
  acquireLock,
  releaseLock,
} from './db.js';

const encoder = new TextEncoder();
export const bytes = (s) => encoder.encode(s).length;

export const headerFor = (displayName) => `# ${displayName}\n\n`;

// Splits a topic file into its header and its "## [ID]" sections.
export function parseSections(text) {
  const idx = text.search(/^## \[/m);
  const header = idx < 0 ? text : text.slice(0, idx);
  const body = idx < 0 ? '' : text.slice(idx);
  const sections = body.split(/(?=^## \[)/m).filter((s) => s.trim());
  return { header, sections };
}

export const sectionId = (section) => section.match(/^## \[([A-Z0-9]+)\]/m)[1];

export const renderFile = (header, sections) => header + sections.join('');

export const ensureBlankLine = (s) => (s.endsWith('\n\n') ? s : s.replace(/\n*$/, '\n\n'));

async function withTopicLock(env, category, topicKey, fn) {
  const id = `${category}|${topicKey}`;
  let token = null;
  for (let i = 0; i < 50 && !token; i++) {
    token = await acquireLock(env, id);
    if (!token) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!token) throw new Error('That topic is busy. Please send it again.');
  try {
    return await fn();
  } finally {
    await releaseLock(env, id, token);
  }
}

// Adds a section to the topic. Starts a new part when the append would pass MAX_PART_BYTES.
export async function appendSection(env, token, { category, topicKey, displayName, section, itemId }) {
  return withTopicLock(env, category, topicKey, async () => {
    const parent = await folderId(env, token, category);
    const parts = (await listPartsByCategory(env, category)).filter((r) => r.topic_key === topicKey);
    const last = parts[parts.length - 1];
    const sec = ensureBlankLine(section);
    let target;

    if (!last) {
      const content = headerFor(displayName) + sec;
      const fileId = await uploadFile(token, partFileName(displayName, 1), parent, content);
      target = { part: 1, fileId, displayName, itemCount: 1, sizeBytes: bytes(content) };
    } else {
      const text = await readFile(token, last.drive_file_id);
      const next = text + sec;
      if (bytes(next) <= MAX_PART_BYTES) {
        await updateFile(token, last.drive_file_id, next, parent, parent);
        target = { part: last.part, fileId: last.drive_file_id, displayName: last.display_name, itemCount: last.item_count + 1, sizeBytes: bytes(next) };
      } else {
        const part = last.part + 1;
        const content = headerFor(last.display_name) + sec;
        const fileId = await uploadFile(token, partFileName(last.display_name, part), parent, content);
        target = { part, fileId, displayName: last.display_name, itemCount: 1, sizeBytes: bytes(content) };
      }
    }

    await upsertPart(env, { category, topicKey, part: target.part, displayName: target.displayName, fileId: target.fileId, itemCount: target.itemCount, sizeBytes: target.sizeBytes });
    await setItemLocation(env, { itemId, category, topicKey, part: target.part });
    return { fileId: target.fileId, part: target.part, displayName: target.displayName };
  });
}

// Finds the part row that holds an item, using its recorded location. Returns null for items saved before topics.
async function locate(env, itemId) {
  const loc = await getItemLocation(env, itemId);
  if (!loc) return null;
  const part = (await listPartsByCategory(env, loc.category)).find((r) => r.topic_key === loc.topic_key && r.part === loc.part);
  if (!part) throw new Error(`Topic file for item ${itemId} is missing.`);
  return { loc, part };
}

// Rewrites the section for an item in place.
export async function replaceSection(env, token, { itemId, section }) {
  const found = await locate(env, itemId);
  if (!found) return false;
  const { loc, part } = found;
  return withTopicLock(env, loc.category, loc.topic_key, async () => {
    const parent = await folderId(env, token, loc.category);
    const { header, sections } = parseSections(await readFile(token, part.drive_file_id));
    const idx = sections.findIndex((s) => sectionId(s) === itemId);
    if (idx < 0) throw new Error(`Item ${itemId} is not in its topic file.`);
    sections[idx] = ensureBlankLine(section);
    const text = renderFile(header, sections);
    await updateFile(token, part.drive_file_id, text, parent, parent);
    await upsertPart(env, { category: loc.category, topicKey: loc.topic_key, part: part.part, displayName: part.display_name, fileId: part.drive_file_id, itemCount: sections.length, sizeBytes: bytes(text) });
    return true;
  });
}

// Removes an item's section. Trashes the part file when it becomes empty.
export async function removeSection(env, token, { itemId }) {
  const found = await locate(env, itemId);
  if (!found) return false;
  const { loc, part } = found;
  return withTopicLock(env, loc.category, loc.topic_key, async () => {
    const parent = await folderId(env, token, loc.category);
    const { header, sections } = parseSections(await readFile(token, part.drive_file_id));
    const kept = sections.filter((s) => sectionId(s) !== itemId);
    if (kept.length === 0) {
      await trashFile(token, part.drive_file_id);
      await deletePart(env, loc.category, loc.topic_key, loc.part);
    } else {
      const text = renderFile(header, kept);
      await updateFile(token, part.drive_file_id, text, parent, parent);
      await upsertPart(env, { category: loc.category, topicKey: loc.topic_key, part: loc.part, displayName: part.display_name, fileId: part.drive_file_id, itemCount: kept.length, sizeBytes: bytes(text) });
    }
    await deleteItemLocation(env, itemId);
    return true;
  });
}
