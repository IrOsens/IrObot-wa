import { UserInputError } from './errors.js';

// Web UI notifications for incoming messages. Each account has a mode:
//   off       no notification
//   all       every incoming message
//   triggers  only messages containing one of the trigger words
// A trigger word match is also sent to the main account's WhatsApp by a "second" worker.
export const NOTIFY_MODES = ['off', 'all', 'triggers'];
export const NOTIFY_TRIGGER_LIMIT = 50;
export const NOTIFY_TRIGGER_MAX_LENGTH = 60;

export function normalizeNotifyMode(value, fallback = 'off') {
  const mode = String(value || '').trim().toLowerCase();
  return NOTIFY_MODES.includes(mode) ? mode : fallback;
}

// One trigger per line (commas also separate). Duplicates (case-insensitive) are dropped.
export function parseTriggers(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(/[\r\n,]+/);
  const seen = new Set();
  const triggers = [];
  for (const raw of list) {
    const trigger = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!trigger) continue;
    if (trigger.length > NOTIFY_TRIGGER_MAX_LENGTH) throw new UserInputError(`Trigger maksimal ${NOTIFY_TRIGGER_MAX_LENGTH} karakter: "${trigger.slice(0, 20)}…"`);
    const key = trigger.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    triggers.push(trigger);
  }
  if (triggers.length > NOTIFY_TRIGGER_LIMIT) throw new UserInputError(`Maksimal ${NOTIFY_TRIGGER_LIMIT} trigger.`);
  return triggers;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Whole words only, any letter case: "paket" matches "Paket sudah sampai" but not "paketan".
export function matchTrigger(text, triggers) {
  const body = String(text || '');
  if (!body) return null;
  for (const trigger of triggers || []) {
    const words = String(trigger || '').trim();
    if (!words) continue;
    const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(words).replace(/ /g, '\\s+')}(?=$|[^\\p{L}\\p{N}_])`, 'iu');
    if (pattern.test(body)) return trigger;
  }
  return null;
}

export function shouldNotify(mode, text, triggers) {
  const trigger = matchTrigger(text, triggers);
  if (mode === 'all') return { notify: true, trigger };
  if (mode === 'triggers') return { notify: Boolean(trigger), trigger };
  return { notify: false, trigger: null };
}

// At most one WhatsApp notification per key (chat) per window.
export class NotifyLimiter {
  constructor(windowMs = 60_000, max = 2000) {
    this.windowMs = windowMs;
    this.max = max;
    this.last = new Map();
  }

  allow(key, now = Date.now()) {
    const previous = this.last.get(key);
    if (previous !== undefined && now - previous < this.windowMs) return false;
    this.last.delete(key);
    this.last.set(key, now);
    if (this.last.size > this.max) this.last.delete(this.last.keys().next().value);
    return true;
  }
}
