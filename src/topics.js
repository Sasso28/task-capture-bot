// Topic naming rules and topic lookup. Pure helpers plus a D1-backed lookup for existing topics.

import { listPartsByCategory } from './db.js';

export const MAX_PART_BYTES = 51200; // 50 KB split threshold (design decision 2)

// "Books climate" and "Climate books" map to the same key.
export function normalizeKey(name) {
  const words = String(name || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .sort();
  return words.join(' ');
}

// Drive rejects some characters in file names, and names should stay short.
export function sanitizeFileName(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Topic';
}

export function partFileName(displayName, part) {
  return part === 1 ? `${displayName}.md` : `${displayName} (${part}).md`;
}

// Topic chosen for an item. The model proposes a key or a new name; an empty proposal falls back to the item title.
// Returns the existing display name when the normalized key already exists in this category.
export async function resolveTopic(env, category, proposed, title) {
  const raw = String(proposed || '').trim() || String(title || '').trim() || 'Misc';
  const key = normalizeKey(raw);
  const existing = (await listPartsByCategory(env, category)).find((r) => r.topic_key === key);
  const displayName = existing ? existing.display_name : sanitizeFileName(raw);
  return { topic_key: key, display_name: displayName };
}
