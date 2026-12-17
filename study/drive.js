// Study Drive access: list the study folder and read each file as text (or PDF bytes) within size limits.

import { gapi } from '../src/google/auth.js';
import { supportedFiles } from './pick.js';
import { readKind, checkSize, isUsableText } from './limits.js';

const DRIVE = 'https://www.googleapis.com/drive/v3/files';

// Lists supported study files in the folder. Unsupported types are dropped here, not in runDaily.
export async function listStudyFiles(token, folderId) {
  const q = `'${folderId}' in parents and trashed=false`;
  const url = `${DRIVE}?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id,name,mimeType)')}&pageSize=1000`;
  const data = await gapi(token, url);
  return supportedFiles(data.files || []);
}

async function media(token, fileId, query) {
  const r = await fetch(`${DRIVE}/${encodeURIComponent(fileId)}${query}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!r.ok) throw new Error(`Drive media ${r.status}`);
  return r;
}

// Base64 of raw bytes, built in pieces so large files do not overflow the call stack.
function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(bin);
}

// Returns { kind: 'text', title, text } or { kind: 'pdf', title, base64 }, or { skip: reason }.
export async function fetchSource(token, file) {
  const kind = readKind(file.mimeType);

  if (kind === 'export') {
    const text = await (await media(token, file.id, '/export?mimeType=text/plain')).text();
    const size = checkSize('export', text.length);
    if (!size.ok) return { skip: size.reason };
    return { kind: 'text', title: file.name, text };
  }

  if (kind === 'pdf') {
    // Check the size Drive reports before downloading, so an oversize file is never held in memory.
    const meta = await gapi(token, `${DRIVE}/${encodeURIComponent(file.id)}?fields=size`);
    const declared = checkSize('pdf', Number(meta.size));
    if (!declared.ok) return { skip: declared.reason };
    const bytes = new Uint8Array(await (await media(token, file.id, '?alt=media')).arrayBuffer());
    const size = checkSize('pdf', bytes.byteLength);
    if (!size.ok) return { skip: size.reason };
    return { kind: 'pdf', title: file.name, base64: toBase64(bytes) };
  }

  const text = await (await media(token, file.id, '?alt=media')).text();
  const size = checkSize('text', text.length);
  if (!size.ok) return { skip: size.reason };
  if (!isUsableText(text)) return { skip: 'no readable text' };
  return { kind: 'text', title: file.name, text };
}
