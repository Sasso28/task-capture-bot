// Study Telegram message: the daily link message, kept under Telegram's 4096-character limit.

const HEAD = "📚 Today's study: ";
const MAX = 4000; // headroom under 4096

// Shortens the title (never the link) so the whole message fits.
export function buildLinkMessage(title, link) {
  const room = MAX - HEAD.length - link.length - 1;
  let shown = title;
  if (shown.length > room) shown = shown.slice(0, Math.max(0, room - 1)) + '…';
  return `${HEAD}${shown}\n${link}`;
}
