// Google Drive: category folders and the markdown file for each item.

import { gapi } from './auth.js';
import { getFolder, insertFolder } from '../db.js';

const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

// One Drive folder per category, created on first use and remembered in D1.
export async function folderId(env, token, category) {
  const existing = await getFolder(env, category);
  if (existing) return existing;
  const f = await gapi(token, `${DRIVE}?fields=id`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: category, mimeType: 'application/vnd.google-apps.folder' }),
  });
  await insertFolder(env, category, f.id);
  return f.id;
}

export async function uploadFile(token, name, parent, content) {
  const boundary = 'tc' + crypto.randomUUID();
  const meta = JSON.stringify({ name, parents: [parent], mimeType: 'text/markdown' });
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
    `--${boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
  const f = await gapi(token, `${UPLOAD}?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'content-type': `multipart/related; boundary=${boundary}` },
    body,
  });
  return f.id;
}

export async function updateFile(token, fileId, content, newParent, oldParent) {
  let url = `${UPLOAD}/${fileId}?uploadType=media&fields=id`;
  if (newParent !== oldParent) url += `&addParents=${newParent}&removeParents=${oldParent}`;
  await gapi(token, url, { method: 'PATCH', headers: { 'content-type': 'text/markdown' }, body: content });
}

export async function trashFile(token, fileId) {
  await gapi(token, `${DRIVE}/${fileId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
}

// Plain text content of a file (used for topic files).
export async function readFile(token, fileId) {
  const r = await fetch(`${DRIVE}/${fileId}?alt=media`, { headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) {
    const err = new Error(`Google ${r.status} read file: ${await r.text()}`);
    err.status = r.status;
    throw err;
  }
  return r.text();
}
