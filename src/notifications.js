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

// Address of the Web UI as the phone reaches it (LAN, Tailscale, NetBird, MagicDNS ...): the
// configured one, else this machine's host name and the Web UI port.
export function webBaseUrl(configured, hostname, port) {
  const text = String(configured || '').trim().replace(/\/+$/, '');
  if (text) return /^https?:\/\//i.test(text) ? text : `http://${text}`;
  return `http://${hostname || 'localhost'}:${port}`;
}

// Link that opens the message in the Web UI.
export function messageLink(base, { workerId, chat, id, ts }) {
  const params = new URLSearchParams({ w: String(workerId), chat: String(chat) });
  if (id) params.set('msg', String(id));
  if (id && ts) params.set('t', String(ts));
  return `${base}/?${params}`;
}

// The WhatsApp message the second worker sends for a match: only the trigger, the worker and a
// link to the message in the Web UI. No names, numbers or message text.
export function formatTriggerAlert({ trigger, worker, link = '' }) {
  const lines = [`🔔 Trigger "${trigger}"`, `Worker ${worker?.id != null ? `#${worker.id}` : '-'}`];
  if (link) lines.push(link);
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
