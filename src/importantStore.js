import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { wibDay } from './storage.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MEDIA_ID_RE = /^(\d{4}-\d{2}-\d{2})_([a-f0-9]{24})$/;
const AVATAR_ID_RE = /^[a-f0-9]{40}$/;
const DAY_CACHE_LIMIT = 21;
const SECRET_LIMIT = 50_000;

export function parseImportantMediaLink(value, { hosts, port }) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const match = url.pathname.match(/^\/api\/w\/(\d+)\/media\/([^/]+)$/);
  if (!match || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) return null;
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const linkPort = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (Number(linkPort) !== port || !hosts.some((host) => host?.toLowerCase() === hostname)) return null;
  const workerId = Number(match[1]);
  if (!Number.isSafeInteger(workerId) || workerId < 1 || !MEDIA_ID_RE.test(match[2])) return null;
  return { workerId, mediaId: match[2] };
}

export function canUseImportantMediaLink({ jid, isOwner, isAdmin, isSelfChat, isWorker }) {
  if (!/^\d+(?::\d+)?@(?:s\.whatsapp\.net|lid)$/.test(jid || '')) return false;
  // On a worker account there is no owner self-chat, but a registered bot admin
  // DMing the worker is still privileged, so archive links work for them too.
  if (isWorker) return Boolean(isAdmin);
  return isOwner ? Boolean(isSelfChat) : Boolean(isAdmin);
}

// AES-256-GCM with a master key kept on the bot's own disk (not next to the data),
// so the files on the storage disk cannot be read on their own.
export class ImportantVault {
  constructor(file) {
    this.file = file;
    this.key = null;
  }

  async load() {
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8'));
      const key = Buffer.from(saved.key || '', 'base64');
      if (key.length !== 32) throw new Error('Kunci enkripsi important rusak.');
      this.key = key;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.key = crypto.randomBytes(32);
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(this.file, `${JSON.stringify({ key: this.key.toString('base64'), createdAt: new Date().toISOString() })}\n`, { mode: 0o600, flag: 'wx' });
    }
    return this;
  }

  encrypt(buffer) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(buffer), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  decrypt(buffer) {
    const iv = buffer.subarray(0, 12);
    const tag = buffer.subarray(12, 28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]);
  }

  encryptJson(value) { return this.encrypt(Buffer.from(JSON.stringify(value))); }
  decryptJson(buffer) { return JSON.parse(this.decrypt(buffer).toString('utf8')); }
}

// Reserved non-numeric worker ids. 'me' is the bot's own main account (monitoring).
const RESERVED_WORKER_IDS = new Set(['me']);
const workerKey = (workerId) => {
  if (RESERVED_WORKER_IDS.has(workerId)) return String(workerId);
  const id = Number(workerId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('Worker id tidak valid.');
  return String(id);
};

// Id untuk payload event/purge: id reserved ('me') tetap string, selain itu angka.
const publicWorkerId = (workerId) => (RESERVED_WORKER_IDS.has(workerId) ? String(workerId) : Number(workerId));

export const avatarIdFor = (jid) => crypto.createHash('sha1').update(String(jid)).digest('hex');

// Per worker folder:
//   messages/<YYYY-MM-DD>.log  one encrypted JSON event per line (base64)
//   media/<YYYY-MM-DD>/<id>.bin encrypted media
//   avatars/<sha1>.bin          encrypted profile pictures
//   chats.enc                   encrypted chat + contact index
//   secrets.enc                 encrypted messageSecret per message (to read encrypted edits)
export class ImportantStore extends EventEmitter {
  constructor(root, vault) {
    super();
    this.root = root;
    this.vault = vault;
    this.workers = new Map();
    this.queues = new Map();
  }

  dir(workerId, ...parts) {
    return path.join(this.root, workerKey(workerId), ...parts);
  }

  // Writes for one worker run one at a time so the day files never interleave.
  serial(workerId, task) {
    const key = workerKey(workerId);
    const run = (this.queues.get(key) || Promise.resolve()).then(task);
    this.queues.set(key, run.catch(() => {}));
    return run;
  }

  async state(workerId) {
    const key = workerKey(workerId);
    if (this.workers.has(key)) return this.workers.get(key);
    const value = { chats: {}, contacts: {}, days: new Map(), saveTimer: null, unverified: false };
    try {
      const saved = this.vault.decryptJson(await fs.readFile(this.dir(workerId, 'chats.enc')));
      value.chats = saved.chats || {};
      value.contacts = saved.contacts || {};
    } catch (error) {
      if (error.code !== 'ENOENT') this.emit('warn', { workerId, error: error.message });
      // No index read: the disk may simply not be mounted yet. saveIndex merges with whatever
      // is on disk by then instead of replacing it.
      value.unverified = true;
    }
    this.workers.set(key, value);
    return value;
  }

  async saveIndex(workerId) {
    const value = await this.state(workerId);
    clearTimeout(value.saveTimer);
    value.saveTimer = null;
    const file = this.dir(workerId, 'chats.enc');
    if (value.unverified) {
      try {
        const onDisk = this.vault.decryptJson(await fs.readFile(file));
        value.chats = { ...(onDisk.chats || {}), ...value.chats };
        value.contacts = { ...(onDisk.contacts || {}), ...value.contacts };
        value.unverified = false;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error; // unreadable index on disk: do not replace it
      }
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, this.vault.encryptJson({ chats: value.chats, contacts: value.contacts }));
    await fs.rename(temp, file);
    value.unverified = false;
  }

  scheduleIndexSave(workerId, value) {
    if (value.saveTimer) return;
    value.saveTimer = setTimeout(() => {
      value.saveTimer = null;
      this.serial(workerId, () => this.saveIndex(workerId)).catch((error) => this.emit('warn', { workerId, error: error.message }));
    }, 3000);
    value.saveTimer.unref?.();
  }

  async flush() {
    await Promise.all([...this.workers.keys()].map((key) => this.serial(key, async () => {
      await this.saveIndex(key);
      await this.saveSecrets(key);
    }).catch(() => {})));
  }

  async readDay(workerId, day) {
    const value = await this.state(workerId);
    if (value.days.has(day)) {
      const cached = value.days.get(day);
      value.days.delete(day);
      value.days.set(day, cached);
      return cached;
    }
    let events = [];
    try {
      const text = await fs.readFile(this.dir(workerId, 'messages', `${day}.log`), 'utf8');
      for (const row of text.split('\n')) {
        if (!row) continue;
        try { events.push(this.vault.decryptJson(Buffer.from(row, 'base64'))); } catch { /* skip a damaged line */ }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      events = [];
    }
    value.days.set(day, events);
    while (value.days.size > DAY_CACHE_LIMIT) value.days.delete(value.days.keys().next().value);
    return events;
  }

  async listDays(workerId) {
    try {
      const names = await fs.readdir(this.dir(workerId, 'messages'));
      return names.map((name) => name.replace(/\.log$/, '')).filter((day) => DAY_RE.test(day)).sort();
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  // event: { t: 'msg'|'edit'|'del'|'dfm'|'react'|'mediadel' ('dfm' = deleted for me only,
  // 'mediadel' = its media files were deleted from the archive), id, chat, ts, ... }
  append(workerId, event) {
    return this.serial(workerId, async () => {
      const value = await this.state(workerId);
      const day = wibDay(event.ts);
      const file = this.dir(workerId, 'messages', `${day}.log`);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.appendFile(file, `${this.vault.encryptJson(event).toString('base64')}\n`);
      if (value.days.has(day)) value.days.get(day).push(event);
      this.touchChat(value, event);
      this.scheduleIndexSave(workerId, value);
      this.emit('event', { workerId: publicWorkerId(workerId), event, chat: value.chats[event.chat] || null });
      return event;
    });
  }

  touchChat(value, event) {
    const chat = value.chats[event.chat] || (value.chats[event.chat] = { jid: event.chat, isGroup: event.chat.endsWith('@g.us'), lastTs: 0 });
    if (event.t === 'msg') {
      if (event.ts >= (chat.lastTs || 0)) {
        chat.lastTs = event.ts;
        chat.lastPreview = previewOf(event);
        chat.lastFromMe = Boolean(event.fromMe);
        chat.lastId = event.id;
        chat.lastKind = event.kind === 'text' ? undefined : event.kind;
      }
      chat.count = (chat.count || 0) + 1;
      if (!chat.isGroup && !event.fromMe && event.pushName && !chat.name) chat.pushName = event.pushName;
    }
    // The chat list shows the edited text of the newest message.
    if (event.t === 'edit' && event.text && event.id === chat.lastId) {
      chat.lastPreview = previewOf({ kind: chat.lastKind || 'text', text: event.text });
    }
    if (event.chatName) chat.name = event.chatName;
  }

  // messageSecret of recorded messages, newest last, so later "secretEncryptedMessage" edits can be decrypted.
  async secrets(workerId) {
    const value = await this.state(workerId);
    if (value.secrets) return value.secrets;
    value.secrets = new Map();
    try {
      const saved = this.vault.decryptJson(await fs.readFile(this.dir(workerId, 'secrets.enc')));
      for (const [key, secret] of saved.entries || []) value.secrets.set(key, secret);
    } catch (error) {
      if (error.code !== 'ENOENT') this.emit('warn', { workerId, error: error.message });
    }
    return value.secrets;
  }

  async saveSecret(workerId, chat, id, secret) {
    if (!chat || !id || !secret) return;
    const secrets = await this.secrets(workerId);
    const key = `${chat}|${id}`;
    secrets.delete(key);
    secrets.set(key, Buffer.from(secret).toString('base64'));
    while (secrets.size > SECRET_LIMIT) secrets.delete(secrets.keys().next().value);
    const value = await this.state(workerId);
    if (value.secretTimer) return;
    value.secretTimer = setTimeout(() => {
      value.secretTimer = null;
      this.serial(workerId, () => this.saveSecrets(workerId)).catch((error) => this.emit('warn', { workerId, error: error.message }));
    }, 3000);
    value.secretTimer.unref?.();
  }

  async saveSecrets(workerId) {
    const value = await this.state(workerId);
    clearTimeout(value.secretTimer);
    value.secretTimer = null;
    if (!value.secrets) return;
    const file = this.dir(workerId, 'secrets.enc');
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, this.vault.encryptJson({ entries: [...value.secrets] }));
    await fs.rename(temp, file);
  }

  async secret(workerId, chat, id) {
    const found = (await this.secrets(workerId)).get(`${chat}|${id}`);
    return found ? Buffer.from(found, 'base64') : null;
  }

  async updateChat(workerId, jid, patch) {
    const value = await this.state(workerId);
    const chat = value.chats[jid] || (value.chats[jid] = { jid, isGroup: jid.endsWith('@g.us'), lastTs: 0 });
    Object.assign(chat, patch);
    this.scheduleIndexSave(workerId, value);
    return chat;
  }

  async setContact(workerId, jid, name) {
    if (!jid || !name) return;
    const value = await this.state(workerId);
    if (value.contacts[jid] === name) return;
    value.contacts[jid] = name;
    this.scheduleIndexSave(workerId, value);
  }

  async chat(workerId, jid) {
    return (await this.state(workerId)).chats[jid] || null;
  }

  async chats(workerId) {
    const value = await this.state(workerId);
    return Object.values(value.chats)
      .filter((chat) => chat.lastTs)
      .map((chat) => ({ ...chat, displayName: chat.name || value.contacts[chat.jid] || chat.pushName || '' }))
      .sort((a, b) => b.lastTs - a.lastTs);
  }

  async contacts(workerId) {
    return { ...(await this.state(workerId)).contacts };
  }

  // Newest-first walk over the day files; edits, deletes and reactions come after their
  // message in time, so they are collected first and folded in when the message shows up.
  async messages(workerId, chatJid, {
    before = Infinity, beforeId, beforeChat, anchor, since = -Infinity, limit = 60, matches = () => true
  } = {}) {
    const days = (await this.listDays(workerId)).reverse();
    const mods = new Map();
    const found = [];
    const ids = new Set();
    const firstDay = Number.isFinite(since) ? wibDay(since) : '';
    for (const day of days) {
      if (day < firstDay) break;
      const events = await this.readDay(workerId, day);
      // Changes first: one can be stored before its message, which waits for its media download.
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event.t === 'msg' || (chatJid && event.chat !== chatJid)) continue;
        const key = JSON.stringify([event.chat, event.id]);
        const list = mods.get(key) || [];
        list.push(event);
        mods.set(key, list);
      }
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event.t !== 'msg' || (chatJid && event.chat !== chatJid)) continue;
        const key = JSON.stringify([event.chat, event.id]);
        if (event.ts > before || event.ts < since) continue;
        if (event.ts === before && (!beforeId || event.id > beforeId
          || (event.id === beforeId && (!beforeChat || event.chat >= beforeChat)))) continue;
        if (anchor && event.ts === anchor.ts && event.id > anchor.id) continue;
        if (ids.has(key)) continue;
        ids.add(key);
        const message = applyMods(event, mods.get(key));
        if (matches(message)) found.push(message);
      }
      if (found.length >= limit) break;
    }
    found.sort((a, b) => a.ts - b.ts || (a.id > b.id) - (a.id < b.id) || (a.chat > b.chat) - (a.chat < b.chat));
    return found.slice(-limit);
  }

  // Per chat on/off switch for recording. Off = nothing new is stored for that chat.
  async setLogging(workerId, jid, enabled) {
    return this.updateChat(workerId, jid, { paused: enabled ? undefined : true });
  }

  // Web UI only (WhatsApp itself is not touched): an archived chat leaves the main chat list and
  // keeps being recorded. Returns null for a chat that is not in the list.
  async setArchived(workerId, jid, archived) {
    if (!await this.chat(workerId, jid)) return null;
    return this.updateChat(workerId, jid, { archived: archived ? true : undefined });
  }

  // Per chat on/off switch for keeping media files. Off = messages are still recorded, without files.
  async setMediaSaving(workerId, jid, enabled) {
    return this.updateChat(workerId, jid, { mediaOff: enabled ? undefined : true });
  }

  async isMediaOff(workerId, jid) {
    return Boolean((await this.state(workerId)).chats[jid]?.mediaOff);
  }

  async isPaused(workerId, jid) {
    return Boolean((await this.state(workerId)).chats[jid]?.paused);
  }

  // Whole chat as plain text: "[26/11/2026 14:05] Nama : pesan", media as [stiker], [video], ...
  async exportText(workerId, jid, { meName = '', since, before } = {}) {
    const value = await this.state(workerId);
    const chat = value.chats[jid] || { jid };
    const list = await this.messages(workerId, jid, { limit: Infinity, since, before });
    const nameOf = (message) => {
      if (message.fromMe) return meName || 'Saya';
      const named = value.contacts[message.sender] || message.pushName || value.contacts[message.senderAlt];
      if (named) return named;
      if (!chat.isGroup) return chat.name || value.contacts[jid] || chat.pushName || phoneOf(chat.phone || jid);
      return phoneOf(message.senderAlt || message.sender);
    };
    const title = chat.name || value.contacts[jid] || chat.pushName || phoneOf(chat.phone || jid);
    const rows = [`Chat: ${title}`, `Diekspor: ${exportTime(Date.now())} WIB · ${list.length} pesan`, ''];
    for (const message of list) rows.push(`[${exportTime(message.ts)}] ${nameOf(message)} : ${exportBody(message)}`);
    return { title, text: `${rows.join('\n')}\n` };
  }

  async saveMedia(workerId, ts, buffer) {
    const day = wibDay(ts);
    const id = `${day}_${crypto.randomBytes(12).toString('hex')}`;
    const file = this.dir(workerId, 'media', day, `${id}.bin`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, this.vault.encrypt(buffer));
    return id;
  }

  async readMedia(workerId, mediaId) {
    const match = String(mediaId || '').match(MEDIA_ID_RE);
    if (!match) return null;
    try {
      return this.vault.decrypt(await fs.readFile(this.dir(workerId, 'media', match[1], `${mediaId}.bin`)));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  // Deletes a message's media files from the archive (the message stays, marked "dihapus dari
  // arsip"). Resolves to false when the message has no stored media.
  async removeMedia(workerId, chatJid, messageId) {
    const [message] = await this.messages(workerId, chatJid, { limit: 1, matches: (item) => item.id === messageId });
    const media = message?.media;
    if (!media?.id) return false;
    for (const mediaId of [media.id, media.audioId]) {
      const match = String(mediaId || '').match(MEDIA_ID_RE);
      if (match) await fs.rm(this.dir(workerId, 'media', match[1], `${mediaId}.bin`), { force: true });
    }
    await this.append(workerId, { t: 'mediadel', id: messageId, chat: chatJid, ts: Date.now() });
    return true;
  }

  // removeMedia for every message of one chat, announced as a single event. Resolves to how many
  // messages lost their media. The sticker library has its own files and is not touched.
  removeAllMedia(workerId, chatJid) {
    return this.serial(workerId, async () => {
      const list = await this.messages(workerId, chatJid, { limit: Infinity, matches: (item) => Boolean(item.media?.id) });
      if (!list.length) return 0;
      for (const { media } of list) {
        for (const mediaId of [media.id, media.audioId]) {
          const match = String(mediaId || '').match(MEDIA_ID_RE);
          if (match) await fs.rm(this.dir(workerId, 'media', match[1], `${mediaId}.bin`), { force: true });
        }
      }
      const ts = Date.now();
      const day = wibDay(ts);
      const events = list.map(({ id }) => ({ t: 'mediadel', id, chat: chatJid, ts }));
      const file = this.dir(workerId, 'messages', `${day}.log`);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.appendFile(file, events.map((event) => `${this.vault.encryptJson(event).toString('base64')}\n`).join(''));
      const value = await this.state(workerId);
      const cached = value.days.get(day);
      if (cached) for (const event of events) cached.push(event);
      this.emit('event', { workerId: publicWorkerId(workerId), event: { t: 'mediadel', chat: chatJid, ts }, chat: value.chats[chatJid] || null });
      return list.length;
    });
  }

  async saveAvatar(workerId, jid, buffer) {
    const id = avatarIdFor(jid);
    const file = this.dir(workerId, 'avatars', `${id}.bin`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, this.vault.encrypt(buffer));
    return id;
  }

  async readAvatar(workerId, avatarId) {
    if (!AVATAR_ID_RE.test(String(avatarId || ''))) return null;
    try {
      return this.vault.decrypt(await fs.readFile(this.dir(workerId, 'avatars', `${avatarId}.bin`)));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  // Move a worker's whole log folder to a new id (worker ids are renumbered 1, 2, 3, ...).
  // Pending index/secret writes are flushed first; anything already at the new id is stale
  // (left by a deleted worker) and is replaced.
  renameWorker(fromId, toId) {
    return this.serial(fromId, async () => {
      const key = workerKey(fromId);
      const value = this.workers.get(key);
      if (value) {
        await this.saveIndex(fromId).catch(() => {});
        await this.saveSecrets(fromId).catch(() => {});
        clearTimeout(value.saveTimer);
        clearTimeout(value.secretTimer);
        this.workers.delete(key);
      }
      this.workers.delete(workerKey(toId));
      await fs.rm(this.dir(toId), { recursive: true, force: true, maxRetries: 3 });
      await fs.rename(this.dir(fromId), this.dir(toId)).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    });
  }

  purgeAll(workerId) {
    return this.serial(workerId, async () => {
      const value = await this.state(workerId);
      clearTimeout(value.saveTimer);
      clearTimeout(value.secretTimer);
      this.workers.delete(workerKey(workerId));
      await fs.rm(this.dir(workerId), { recursive: true, force: true, maxRetries: 3 });
      this.emit('purge', { workerId: publicWorkerId(workerId), all: true });
    });
  }

  // Removes day files and media older than `days` days, plus chats with nothing left.
  purgeOlderThan(workerId, days, now = Date.now()) {
    return this.serial(workerId, async () => {
      const cutoffDay = wibDay(now - days * 86_400_000);
      const cutoffTs = Date.parse(`${cutoffDay}T00:00:00+07:00`);
      let removed = 0;
      for (const day of await this.listDays(workerId)) {
        if (day >= cutoffDay) continue;
        await fs.rm(this.dir(workerId, 'messages', `${day}.log`), { force: true });
        removed += 1;
      }
      try {
        for (const day of await fs.readdir(this.dir(workerId, 'media'))) {
          if (DAY_RE.test(day) && day < cutoffDay) await fs.rm(this.dir(workerId, 'media', day), { recursive: true, force: true });
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      const value = await this.state(workerId);
      for (const day of [...value.days.keys()]) if (day < cutoffDay) value.days.delete(day);
      for (const [jid, chat] of Object.entries(value.chats)) {
        if ((chat.lastTs || 0) >= cutoffTs) continue;
        // The chat's switches outlive its messages. One with its log off records nothing new, so it
        // stays listed (name and time only, no message text) to be switched on again; an archived
        // or media-off chat is unlisted (no lastTs) until it writes again.
        const kept = { jid, isGroup: chat.isGroup, lastTs: 0, archived: chat.archived, mediaOff: chat.mediaOff };
        if (chat.paused) value.chats[jid] = { ...kept, lastTs: chat.lastTs || 0, paused: true, name: chat.name, pushName: chat.pushName, phone: chat.phone };
        else if (chat.archived || chat.mediaOff) value.chats[jid] = kept;
        else delete value.chats[jid];
        await fs.rm(this.dir(workerId, 'avatars', `${avatarIdFor(jid)}.bin`), { force: true });
      }
      await this.saveIndex(workerId);
      if (removed) this.emit('purge', { workerId: publicWorkerId(workerId) });
      return removed;
    });
  }

  async usageDetails(workerId, now = Date.now()) {
    const root = this.dir(workerId);
    const cutoff = wibDay(now - 7 * 86_400_000);
    const entries = await fs.readdir(root, { withFileTypes: true }).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    const details = { messages: 0, media: 0, avatars: 0, other: 0, expiring: 0 };
    for (const entry of entries) {
      const target = path.join(root, entry.name);
      const type = ['messages', 'media', 'avatars'].includes(entry.name) ? entry.name : 'other';
      if (entry.isDirectory() && (type === 'messages' || type === 'media')) {
        const names = await fs.readdir(target).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
          return [];
        });
        for (const name of names) {
          const file = path.join(target, name);
          const size = await storageSize(file);
          details[type] += size;
          const day = type === 'messages' ? name.replace(/\.log$/, '') : name;
          if (DAY_RE.test(day) && day < cutoff) details.expiring += size;
        }
      } else {
        details[type] += await storageSize(target);
      }
    }
    return details;
  }

  async usage(workerId) {
    return folderSize(this.dir(workerId));
  }
}

function applyMods(event, mods = []) {
  if (!mods.length) return event;
  const result = { ...event, reactions: { ...(event.reactions || {}) } };
  // mods were collected newest first; apply oldest first.
  for (const mod of [...mods].reverse()) {
    if (mod.t === 'edit' && mod.text == null) {
      // Encrypted edit we could not read: only mark the message as edited.
      result.edited = mod.ts;
    } else if (mod.t === 'edit') {
      result.history = [...(result.history || []), { text: result.text, ts: result.edited || result.ts }];
      result.text = mod.text;
      result.edited = mod.ts;
    }
    if (mod.t === 'del') result.deleted = mod.ts;
    if (mod.t === 'dfm') result.deletedForMe = mod.ts;
    if (mod.t === 'mediadel' && result.media) {
      result.media = { ...result.media, id: undefined, audioId: undefined, sound: undefined, skipped: 'dihapus dari arsip' };
    }
    if (mod.t === 'react') {
      if (mod.emoji) result.reactions[mod.sender || 'unknown'] = mod.emoji;
      else delete result.reactions[mod.sender || 'unknown'];
    }
  }
  return result;
}

const KIND_PREVIEW = {
  image: '📷 Foto', video: '🎥 Video', audio: '🎵 Audio', voice: '🎤 Pesan suara', sticker: '🏷️ Stiker',
  document: '📄 Dokumen', location: '📍 Lokasi', contact: '👤 Kontak', poll: '📊 Polling', other: 'Pesan'
};

export function previewOf(event) {
  const text = String(event.text || '').replace(/\s+/g, ' ').trim();
  if (event.kind === 'text') return text.slice(0, 120);
  const label = `${KIND_PREVIEW[event.kind] || KIND_PREVIEW.other}${event.media?.sound ? ' 🔊' : ''}`;
  return text ? `${label} · ${text}`.slice(0, 120) : label;
}

const EXPORT_LABEL = {
  image: 'gambar', video: 'video', gif: 'gif', audio: 'audio', voice: 'voice note', sticker: 'stiker',
  document: 'dokumen', location: 'lokasi', contact: 'kontak', poll: 'polling', other: 'pesan lain'
};
const exportFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
});
const exportTime = (ts) => exportFormat.format(new Date(ts)).replace(',', '');
const phoneOf = (jid) => {
  const digits = String(jid || '').split('@')[0].split(':')[0];
  return /^\d{8,15}$/.test(digits) && !String(jid).endsWith('@lid') ? `+${digits}` : digits;
};

function exportBody(message) {
  const text = String(message.text || '').replace(/\r?\n/g, '\n  ').trim();
  let body = text;
  if (message.kind !== 'text') {
    const label = message.kind === 'document' && message.media?.fileName ? `dokumen: ${message.media.fileName}` : EXPORT_LABEL[message.kind] || 'pesan lain';
    const own = ['contact', 'poll', 'other'].includes(message.kind) ? '' : text;
    body = `[${label}]${own ? ` ${own}` : ''}`;
    if (message.kind === 'poll' && text) body = `[polling] ${text}`;
    if (message.kind === 'contact' && text) body = `[kontak] ${text}`;
  }
  if (message.deleted) body += ' (dihapus)';
  else if (message.edited) body += ' (diedit)';
  return body;
}

async function folderSize(dir) {
  let total = 0;
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await folderSize(target);
    else total += (await fs.stat(target).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

async function storageSize(target) {
  const stat = await fs.stat(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  return stat?.isDirectory() ? folderSize(target) : stat?.size || 0;
}
