// Study document picking: which Drive files count as study material, and which one is next.

export const SUPPORTED_TYPES = [
  'application/vnd.google-apps.document',
  'application/pdf',
  'text/markdown',
  'text/plain',
  'text/html',
];

export function supportedFiles(files) {
  return files.filter((f) => SUPPORTED_TYPES.includes(f.mimeType));
}

// Oldest last_used first (never used sorts first as ''), ties by name. Skipped ids are ignored.
export function pickFile(files, lastUsed, skip) {
  const candidates = files
    .filter((f) => !skip.has(f.id))
    .sort((a, b) => {
      const la = lastUsed.get(a.id) ?? '';
      const lb = lastUsed.get(b.id) ?? '';
      if (la !== lb) return la < lb ? -1 : 1;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
  return candidates[0] ?? null;
}
