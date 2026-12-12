// Pure, dependency-free helpers for the AFK AI auto-reply engine, split out of index.js
// so they can be unit-tested in isolation. The stateful orchestration (timers, Codex calls,
// sending) stays in index.js and calls these.

export const AI_DM_QUOTE_CHANCE = 0.35; // DM sesekali nge-quote pesan terakhir

// DM = bukan grup/komunitas/broadcast/newsletter/status. Mencakup @s.whatsapp.net dan @lid.
export function isDirectChatJid(jid) {
  if (!jid) return false;
  return !(jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')
    || jid === 'status@broadcast');
}

// Acak bilangan bulat lo..hi (minimal 1, hi >= lo).
export function randRange(lo, hi) {
  const a = Math.max(1, lo || 5);
  const b = Math.max(a, hi || 10);
  return a + Math.floor(Math.random() * (b - a + 1));
}

// Apakah pesan nge-tag akun utama? `isOwnerJid(jid)` menilai apakah sebuah jid milik owner.
// `unwrap(message.message)` membuka pembungkus (ephemeral/viewOnce); boleh identitas.
export function isBotMentioned(message, isOwnerJid, unwrap = (m) => m) {
  const content = unwrap(message?.message) || message?.message || {};
  for (const node of Object.values(content)) {
    const mentioned = node?.contextInfo?.mentionedJid;
    if (Array.isArray(mentioned) && mentioned.some((jid) => isOwnerJid(jid))) return true;
  }
  return false;
}

// Haruskah AI membalas pesan grup ini sekarang? Memperbarui `cadence` (Map per-grup).
// Selalu balas saat di-tag. `mentionOnly` true = hanya saat di-tag. Selain itu tiap N (acak lo..hi).
export function groupShouldReply(cadence, jid, mentioned, lo, hi, { mentionOnly = false } = {}) {
  if (mentioned) { cadence.set(jid, { count: 0, threshold: randRange(lo, hi) }); return true; }
  if (mentionOnly) return false;
  const entry = cadence.get(jid) || { count: 0, threshold: randRange(lo, hi) };
  entry.count += 1;
  if (entry.count >= entry.threshold) { cadence.set(jid, { count: 0, threshold: randRange(lo, hi) }); return true; }
  cadence.set(jid, entry);
  return false;
}
