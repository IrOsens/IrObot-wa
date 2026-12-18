import { UserInputError } from './errors.js';

// Trigger words: a message to any worker that records chats (not the main account) containing one
// of them is sent to the main account's WhatsApp by the "second" worker.
export const NOTIFY_TRIGGER_LIMIT = 50;
export const NOTIFY_TRIGGER_MAX_LENGTH = 60;

// Triggers separated by commas (or new lines). Duplicates (case-insensitive) are dropped.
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

const fmtWhen = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

// The WhatsApp message the second worker sends for a match.
export function formatTriggerAlert({ trigger, worker, sender, group = '', ts = Date.now(), preview = '' }) {
  const label = (name, phone) => (name ? `${name}${phone && phone !== name ? ` (${phone})` : ''}` : phone || '');
  const workerLabel = [label(worker?.name, worker?.phone), worker?.id != null ? `#${worker.id}` : ''].filter(Boolean).join(' · ');
  const lines = [
    `🔔 Trigger "${trigger}"`,
    `Worker: ${workerLabel || '-'}`,
    `Dari: ${label(sender?.name, sender?.phone) || '-'}${group ? ` di grup ${group}` : ''}`,
    `Jam: ${fmtWhen.format(new Date(ts)).replace(/\./g, ':')} WIB`
  ];
  const body = String(preview || '').replace(/\s+/g, ' ').trim();
  if (body) lines.push('', body.length > 300 ? `${body.slice(0, 299)}…` : body);
  return lines.join('\n');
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
