import { areJidsSameUser } from 'baileys';
import { isViewOnceMediaMessage } from './media.js';
import { sameJid, tryNormalizeJid, tryNormalizePhoneToJid } from './phone.js';

// Who-is-who lookups for chats and senders seen by the bot, and a short-lived cache of
// view-once messages so a later reply or reaction can still reach their media.

export function normalizeLookupText(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function sameActor(left, right) {
  if (!left || !right) return false;
  return left === right || areJidsSameUser(left, right) || sameJid(left, right);
}

export class ChatDirectory {
  constructor() {
    this.byName = new Map();
    this.byJid = new Map();
  }

  remember(jid, name) {
    if (!jid) return;
    const cleanJid = String(jid).trim();
    const old = this.byJid.get(cleanJid);
    const cleanName = String(name || old?.name || '').trim();
    if (name && old?.name && normalizeLookupText(old.name) !== normalizeLookupText(name)) {
      this.byName.get(normalizeLookupText(old.name))?.delete(cleanJid);
    }
    this.byJid.set(cleanJid, {
      jid: cleanJid,
      name: cleanName,
      updatedAt: new Date().toISOString()
    });
    if (!name) return;
    const nameKey = normalizeLookupText(name);
    if (!nameKey) return;
    if (!this.byName.has(nameKey)) this.byName.set(nameKey, new Set());
    this.byName.get(nameKey).add(cleanJid);
  }

  findByName(name) {
    return this.resolveOne(name)?.jid || null;
  }

  resolveOne(query) {
    const result = this.resolve(query);
    return result.ok ? result.item : null;
  }

  resolve(query) {
    const text = String(query || '').trim();
    if (!text) return { ok: false, reason: 'empty', candidates: [] };
    if (this.byJid.has(text)) return { ok: true, item: this.describe(text, text) };
    const normalizedJid = tryNormalizeJid(text);
    if (normalizedJid && this.byJid.has(normalizedJid)) return { ok: true, item: this.describe(normalizedJid, text) };
    if (normalizedJid && (normalizedJid.endsWith('@g.us') || normalizedJid.endsWith('@s.whatsapp.net'))) {
      return { ok: true, item: this.describe(normalizedJid, text) };
    }
    const phoneJid = tryNormalizePhoneToJid(text);
    if (phoneJid) return { ok: true, item: this.describe(phoneJid, text) };

    const normalized = normalizeLookupText(text);
    const exact = [...(this.byName.get(normalized) || [])];
    if (exact.length === 1) return { ok: true, item: this.describe(exact[0], text) };
    if (exact.length > 1) return { ok: false, reason: 'ambiguous', candidates: exact.map((jid) => this.describe(jid, text)) };
    const matches = [...this.byName.entries()]
      .filter(([key]) => key.includes(normalized))
      .flatMap(([, jids]) => [...jids]);
    const unique = [...new Set(matches)];
    if (unique.length === 1) return { ok: true, item: this.describe(unique[0], text) };
    if (unique.length > 1) return { ok: false, reason: 'ambiguous', candidates: unique.map((jid) => this.describe(jid, text)) };
    return { ok: false, reason: 'not_found', candidates: [] };
  }

  describe(jid, input = '') {
    const cleanJid = String(jid || '').trim();
    const item = this.byJid.get(cleanJid) || {};
    return {
      jid: cleanJid,
      savedName: item.name || input || cleanJid,
      currentName: item.name || '',
      input,
      type: cleanJid.endsWith('@g.us') ? 'group' : 'user'
    };
  }

  nameFor(jid) {
    return this.byJid.get(String(jid || '').trim())?.name || '';
  }

  groupDuplicates() {
    return [...this.byName.entries()]
      .map(([key, jids]) => ({
        key,
        jids: [...jids].filter((jid) => jid.endsWith('@g.us'))
      }))
      .filter((item) => item.jids.length > 1)
      .map((item) => ({
        name: this.byJid.get(item.jids[0])?.name || item.key,
        jids: item.jids
      }));
  }

  hasJid(jid) {
    return this.byJid.has(String(jid || '').trim());
  }
}

// View-once media usually never reaches a linked device: WhatsApp only sends a placeholder
// (Baileys marks it key.isViewOnce without content). Both kinds are kept so a reply/react
// can be matched and explained instead of being ignored silently.
export class ViewOnceCache {
  constructor({ maxPerTarget = 20, ttlMs = 24 * 60 * 60 * 1000 } = {}) {
    this.maxPerTarget = maxPerTarget;
    this.ttlMs = ttlMs;
    this.byTarget = new Map();
  }

  remember(message) {
    const hasMedia = isViewOnceMediaMessage(message);
    if (!hasMedia && !(message?.key?.isViewOnce && message.key.id)) return;
    const now = Date.now();
    const key = message.key || {};
    const targets = new Set([key.remoteJid, key.remoteJidAlt, key.participant, key.participantAlt].filter(Boolean));
    for (const target of targets) {
      const entries = this.pruned(target, now).filter((entry) => entry.message.key?.id !== key.id || (!hasMedia && !entry.placeholder));
      if (!hasMedia && entries.some((entry) => entry.message.key?.id === key.id)) continue;
      entries.unshift({ message, seenAt: now, placeholder: !hasMedia });
      this.byTarget.set(target, entries.slice(0, this.maxPerTarget));
    }
  }

  latest(target) {
    return this.pruned(target, Date.now()).find((entry) => !entry.placeholder)?.message || null;
  }

  latestPlaceholder(target) {
    return this.pruned(target, Date.now())[0]?.placeholder ? this.pruned(target, Date.now())[0].message : null;
  }

  findByKey(key) {
    const entry = this.findEntry(key);
    return entry && !entry.placeholder ? entry.message : null;
  }

  // Matches by id and chat, accepting the LID and phone-number forms of chat and sender.
  findEntry(key) {
    if (!key?.id) return null;
    const chats = [key.remoteJid, key.remoteJidAlt].filter(Boolean);
    if (!chats.length) return null;
    const now = Date.now();
    const senders = [key.participant, key.participantAlt].filter(Boolean);
    let placeholder = null;
    for (const chat of chats) {
      for (const entry of this.pruned(chat, now)) {
        const found = entry.message.key || {};
        if (found.id !== key.id) continue;
        const foundChats = [found.remoteJid, found.remoteJidAlt].filter(Boolean);
        if (!foundChats.some((jid) => chats.some((other) => sameJid(jid, other) || jid === other))) continue;
        const foundSenders = [found.participant, found.participantAlt].filter(Boolean);
        if (senders.length && foundSenders.length
            && !senders.some((left) => foundSenders.some((right) => sameActor(left, right)))) continue;
        if (!entry.placeholder) return entry;
        placeholder ||= entry;
      }
    }
    return placeholder;
  }

  pruned(target, now) {
    const entries = this.byTarget.get(target) || [];
    const fresh = entries.filter((entry) => now - entry.seenAt <= this.ttlMs);
    if (fresh.length) this.byTarget.set(target, fresh);
    else this.byTarget.delete(target);
    return fresh;
  }
}
