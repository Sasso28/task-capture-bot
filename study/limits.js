// Study reading limits: how a Drive file is read, its size caps, and whether extracted text is usable.

export const TEXT_LIMIT = 150000; // characters
export const PDF_LIMIT = 10 * 1024 * 1024; // bytes

export function readKind(mimeType) {
  if (mimeType === 'application/vnd.google-apps.document') return 'export';
  if (mimeType === 'application/pdf') return 'pdf';
  return 'text';
}

// size is characters for text kinds (an export counts as text) and bytes for pdf.
export function checkSize(kind, size) {
  if (kind === 'pdf') {
    return size > PDF_LIMIT ? { ok: false, reason: 'over 10 MB' } : { ok: true };
  }
  return size > TEXT_LIMIT ? { ok: false, reason: 'over 150,000 characters' } : { ok: true };
}

export function isUsableText(text) {
  return text.trim().length > 0;
}
