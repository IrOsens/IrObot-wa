import { sameJid, tryNormalizeJid } from './phone.js';

export const CONFIRM_REACTIONS = new Set(['👍', '❤️', '✅']);
export const CANCEL_REACTIONS = new Set(['❌', '👎', '❎']);

export class ReactionActionStore {
  constructor({ ttlMs = 60 * 1000 } = {}) {
    this.ttlMs = ttlMs;
    this.actions = new Map();
    this.prompts = new Set();
  }

  register(messageKey, action) {
    const key = reactionTargetKey(messageKey);
    if (!key || !action?.actorJid) return null;
    const item = {
      ...action,
      key,
      actorJid: tryNormalizeJid(action.actorJid) || action.actorJid,
      createdAt: Date.now(),
      expiresAt: Date.now() + (action.ttlMs || this.ttlMs)
    };
    this.actions.set(key, item);
    this.prompts.add(key);
    return item;
  }

  isPrompt(messageKey) { return this.prompts.has(reactionTargetKey(messageKey)); }

  get(messageKey, actorJid) {
    this.cleanupExpired();
    const item = this.actions.get(reactionTargetKey(messageKey));
    if (!item) return null;
    if (!sameJid(item.actorJid, actorJid)) return null;
    if (item.expiresAt <= Date.now()) {
      this.actions.delete(item.key);
      return null;
    }
    return item;
  }

  delete(messageKey) {
    return this.actions.delete(reactionTargetKey(messageKey));
  }

  clearScope(scope) {
    for (const [key, item] of this.actions.entries()) {
      if (item.scope === scope) this.actions.delete(key);
    }
  }

  cleanupExpired() {
    const now = Date.now();
    for (const [key, item] of this.actions.entries()) {
      if (item.expiresAt <= now) this.actions.delete(key);
    }
  }
}

export function reactionTargetKey(messageKey) {
  const jid = messageKey?.remoteJid;
  const id = messageKey?.id;
  if (!jid || !id) return '';
  return `${jid}:${id}`;
}

// Phones send the same emoji in several forms: 👍🏻 (skin tone), ❤ (no variation selector) or
// ❤️. Strip skin tones and variation selectors before comparing, on both sides.
function normalizeEmoji(text) {
  return String(text || '').trim().replace(/[\u{1F3FB}-\u{1F3FF}\uFE0E\uFE0F]/gu, '');
}
const CONFIRM_NORMALIZED = new Set([...CONFIRM_REACTIONS].map(normalizeEmoji));
const CANCEL_NORMALIZED = new Set([...CANCEL_REACTIONS].map(normalizeEmoji));

export function reactionIntent(emoji) {
  const text = normalizeEmoji(emoji);
  if (!text) return null;
  if (CONFIRM_NORMALIZED.has(text)) return 'confirm';
  if (CANCEL_NORMALIZED.has(text)) return 'cancel';
  return null;
}
