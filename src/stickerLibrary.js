// Stickers received by the main account, Important workers and the "second" worker, kept for reuse
// in the Web UI (newest first). Unlimited by default; stickers.maxPerAccount trims each account to
// its newest N. Favorites and sticker packs are shared by all accounts and never trimmed.
//
// The same picture is stored once, however often and under whatever author/title it arrives: a
// sticker is recognized by its fingerprint (picture data without the metadata, plus its sound).
// Receiving it again, or sending it from the Web UI, leaves it where it is. A blocked sticker's fingerprint is remembered and it is never stored again. Files are encrypted with the Important vault,
// like the rest of the archive.
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { UserInputError } from './errors.js';
import { atomicWrite } from './storage.js';

export const PACK_NAME_MAX = 60;
const PACK_LIMIT = 500;
const MIN_FREE_BYTES = 1024 ** 3;
const ID_PATTERN = /^[a-f0-9]{32}$/;
const METADATA_CHUNKS = new Set(['EXIF', 'XMP ', 'ICCP', 'VP8X']);
const PICTURE_CACHE_BYTES = 48 * 1024 ** 2;

const sha = (...parts) => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest('hex').slice(0, 32);
};

export function stickerId(buffer) {
  return sha(buffer);
}

export function isStickerId(value) {
  return ID_PATTERN.test(String(value || ''));
}

// What makes two stickers "the same": the WebP picture chunks (not author, title or file size),
// and the sound if it has one.
export function stickerFingerprint(buffer, audio = null) {
  const sound = audio?.length ? `:${sha(audio)}` : '';
  if (buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WEBP') return sha(buffer) + sound;
  const picture = [];
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const type = buffer.toString('latin1', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (!METADATA_CHUNKS.has(type)) picture.push(type, buffer.subarray(offset + 8, offset + 8 + size));
    offset += 8 + size + (size & 1);
  }
  return (picture.length ? sha(...picture) : sha(buffer)) + sound;
}

const accountKey = (account) => String(account);
const emptyData = () => ({ accounts: {}, favorites: [], packs: [], tags: {}, prints: {}, blocked: [] });
const exists = (file) => fs.access(file).then(() => true, () => false);

export class StickerLibrary extends EventEmitter {
  // retag(buffer) rewrites a sticker's author/title (EXIF) to the bot's current settings and
  // tagStamp() names those settings. Stickers are retagged once when stored, so sending from the
  // Web UI needs no work; one stored under older settings is retagged when it is next sent.
  // limit: a number, or a function returning one; null/0 = unlimited. New stickers are skipped
  // while the disk has less than minFreeBytes left.
  constructor(root, vault, { limit = null, retag = null, tagStamp = () => '', minFreeBytes = MIN_FREE_BYTES } = {}) {
    super();
    this.root = root;
    this.vault = vault;
    this.limit = limit;
    this.retag = retag;
    this.tagStamp = tagStamp;
    this.minFreeBytes = minFreeBytes;
    this.data = null;
    this.byPrint = new Map();
    this.bytes = null;
    this.chain = Promise.resolve();
    // Decrypted pictures for the Web UI grid, least recently used first.
    this.pictures = new Map();
    this.pictureBytes = 0;
  }

  forgetPicture(id) {
    const cached = this.pictures.get(id);
    if (!cached) return;
    this.pictures.delete(id);
    this.pictureBytes -= cached.length;
  }

  rememberPicture(id, buffer) {
    this.forgetPicture(id);
    if (buffer.length > PICTURE_CACHE_BYTES / 8) return;
    this.pictures.set(id, buffer);
    this.pictureBytes += buffer.length;
    while (this.pictureBytes > PICTURE_CACHE_BYTES) this.forgetPicture(this.pictures.keys().next().value);
  }

  // Stickers kept per account; Infinity when unlimited.
  currentLimit() {
    const value = Number(typeof this.limit === 'function' ? this.limit() : this.limit);
    return Number.isInteger(value) && value > 0 ? value : Infinity;
  }

  get indexFile() { return path.join(this.root, 'index.enc'); }
  file(id, audio = false) { return path.join(this.root, 'files', `${id}${audio ? '.audio' : ''}.enc`); }

  // A missing index is never cached: it can mean the disk is not mounted yet, and a cached empty
  // index would overwrite the real one on the first save after the disk comes back. Any other read
  // error throws instead of starting from empty, so a damaged index is not replaced either.
  async load() {
    if (this.data) return this.data;
    let saved;
    try {
      saved = this.vault.decryptJson(await fs.readFile(this.indexFile));
    } catch (error) {
      if (error.code === 'ENOENT') {
        this.byPrint = new Map();
        return emptyData();
      }
      this.emit('warn', { error: error.message });
      throw error;
    }
    const data = Object.fromEntries(Object.entries(emptyData()).map(([key, empty]) => [key, saved[key] || empty]));
    if (!this.data) {
      this.byPrint = new Map(Object.entries(data.prints).map(([id, print]) => [print, id]));
      this.data = data;
    }
    return this.data;
  }

  // One change at a time: the index is read, changed and written as a whole.
  serial(task) {
    const run = this.chain.then(async () => task(await this.load()));
    this.chain = run.catch(() => {});
    return run;
  }

  async save(data) {
    await atomicWrite(this.indexFile, this.vault.encryptJson(data));
  }

  // Every list a sticker can be in.
  lists(data) {
    return [...Object.values(data.accounts), data.favorites, ...data.packs.map((pack) => pack.items)];
  }

  entryOf(data, id) {
    for (const items of this.lists(data)) {
      const found = items.find((item) => item.id === id);
      if (found) return found;
    }
    return null;
  }

  async removeFilesIfUnused(data, ids) {
    const used = new Set(this.lists(data).flat().map((item) => item.id));
    const unused = [...new Set(ids)].filter((id) => !used.has(id));
    for (const id of unused) {
      if (this.byPrint.get(data.prints[id]) === id) this.byPrint.delete(data.prints[id]);
      delete data.tags[id];
      delete data.prints[id];
      this.forgetPicture(id);
      await fs.rm(this.file(id), { force: true });
      await fs.rm(this.file(id, true), { force: true });
    }
    if (unused.length) this.bytes = null;
    return unused.length;
  }

  async saveAndClean(data, ids, account) {
    await this.save(data); // the index first: a crash in between leaves a spare file, not a broken sticker
    const removed = await this.removeFilesIfUnused(data, ids);
    if (removed) await this.save(data);
    this.emit('change', { account });
    return removed;
  }

  // Once, at startup: stickers stored before fingerprints existed get one, and stored copies of the
  // same picture are merged into a single sticker. The old index is kept as index.enc.before-dedupe.
  prepare() {
    return this.serial(async (data) => {
      const ids = [...new Set(this.lists(data).flat().map((item) => item.id))];
      const missing = ids.filter((id) => !data.prints[id]);
      if (!missing.length) return 0;
      const sound = new Set(this.lists(data).flat().filter((item) => item.sound).map((item) => item.id));
      for (const id of missing) {
        try {
          const buffer = this.vault.decrypt(await fs.readFile(this.file(id)));
          const audio = sound.has(id) ? await fs.readFile(this.file(id, true)).then((raw) => this.vault.decrypt(raw), () => null) : null;
          data.prints[id] = stickerFingerprint(buffer, audio);
        } catch (error) {
          this.emit('warn', { error: `fingerprint ${id.slice(0, 8)}: ${error.message}` });
        }
      }
      const backup = `${this.indexFile}.before-dedupe`;
      if (!await exists(backup)) await fs.copyFile(this.indexFile, backup);
      // The copy that is already a favorite (or in a pack) stays.
      const order = [data.favorites, ...data.packs.map((pack) => pack.items), ...Object.values(data.accounts)].flat();
      const keep = new Map();
      for (const { id } of order) if (data.prints[id] && !keep.has(data.prints[id])) keep.set(data.prints[id], id);
      const animated = new Set(order.filter((item) => item.animated).map((item) => data.prints[item.id]));
      const merge = (items) => {
        const seen = new Set();
        return items.flatMap((item) => {
          const print = data.prints[item.id];
          const id = keep.get(print) || item.id;
          if (seen.has(id)) return [];
          seen.add(id);
          return [{ ...item, id, animated: Boolean(item.animated || animated.has(print)) }];
        });
      };
      data.favorites = merge(data.favorites);
      for (const pack of data.packs) pack.items = merge(pack.items);
      for (const key of Object.keys(data.accounts)) data.accounts[key] = merge(data.accounts[key]);
      this.byPrint = keep;
      return this.saveAndClean(data, ids, 'all');
    });
  }

  async hasRoom() {
    if (!this.minFreeBytes) return true;
    const { bavail, bsize } = await fs.statfs(this.root);
    return bavail * bsize >= this.minFreeBytes;
  }

  // A received sticker, put at the top of that account's list. One that is already in the library
  // (any account, any author/title) is not stored again and keeps its position: in the account's
  // list if it is there, and in "all" always. Resolves to null when it was not kept (disk full, blocked).
  add(account, buffer, { animated = false, audio = null, audioSeconds = null, from = '', at = Date.now() } = {}) {
    if (!buffer?.length) return Promise.resolve(null);
    return this.serial(async (data) => {
      const tagged = await this.applyTag(buffer);
      const print = stickerFingerprint(tagged.buffer, audio);
      if (data.blocked.includes(print)) return null;
      let id = this.byPrint.get(print);
      if (!id) {
        id = stickerId(buffer);
        if (data.prints[id]) id = sha(buffer, print); // same file, other sound
        await fs.mkdir(path.join(this.root, 'files'), { recursive: true });
        if (!await this.hasRoom()) {
          this.emit('warn', { error: 'Stiker baru tidak disimpan: ruang disk hampir habis.' });
          return null;
        }
        this.forgetPicture(id);
        await atomicWrite(this.file(id), this.vault.encrypt(tagged.buffer));
        if (audio?.length) await atomicWrite(this.file(id, true), this.vault.encrypt(audio));
        if (tagged.stamp !== null) data.tags[id] = tagged.stamp;
        data.prints[id] = print;
        this.byPrint.set(print, id);
        this.bytes = null;
      }
      const key = accountKey(account);
      const list = data.accounts[key] || [];
      const present = list.find((item) => item.id === id);
      if (present) {
        if (animated && !present.animated) {
          present.animated = true;
          await this.saveAndClean(data, [], key);
        }
        return { entry: present, dropped: [] };
      }
      const known = this.lists(data).flat().filter((item) => item.id === id);
      const old = known[0];
      const entry = {
        id,
        animated: Boolean(animated || old?.animated),
        sound: Boolean(audio?.length),
        audioSeconds: audioSeconds || old?.audioSeconds || undefined,
        from: from || old?.from || '',
        at: known.length ? Math.max(...known.map((item) => item.at || 0)) : at
      };
      const next = [entry, ...list];
      const dropped = next.splice(this.currentLimit()).map((item) => item.id);
      data.accounts[key] = next;
      await this.saveAndClean(data, dropped, key);
      return { entry, dropped };
    });
  }

  // Blocked: deleted everywhere, and its fingerprint remembered so the same picture (whatever its
  // author/title) is never stored again. Resolves to how many stickers were deleted.
  block(ids) {
    return this.serial(async (data) => {
      const blocked = new Set(data.blocked);
      for (const id of ids) if (data.prints[id]) blocked.add(data.prints[id]);
      data.blocked = [...blocked];
      const wanted = new Set(ids);
      const gone = new Set();
      const without = (items = []) => items.filter((item) => {
        if (!wanted.has(item.id)) return true;
        gone.add(item.id);
        return false;
      });
      for (const key of Object.keys(data.accounts)) data.accounts[key] = without(data.accounts[key]);
      data.favorites = without(data.favorites);
      for (const pack of data.packs) pack.items = without(pack.items);
      await this.saveAndClean(data, [...wanted], 'all');
      return gone.size;
    });
  }

  // Blocks a sticker by its bytes (one seen in a chat, maybe never collected): the fingerprint is
  // remembered, and the copy in the library, if any, is deleted everywhere. Resolves to how many were deleted.
  blockMedia(buffer, audio = null) {
    if (!buffer?.length) return Promise.resolve(0);
    return this.serial(async (data) => {
      const tagged = await this.applyTag(buffer);
      const prints = new Set([stickerFingerprint(buffer, audio), stickerFingerprint(tagged.buffer, audio)]);
      data.blocked = [...new Set([...data.blocked, ...prints])];
      const ids = Object.keys(data.prints).filter((id) => prints.has(data.prints[id]));
      const wanted = new Set(ids);
      const without = (items = []) => items.filter((item) => !wanted.has(item.id));
      for (const key of Object.keys(data.accounts)) data.accounts[key] = without(data.accounts[key]);
      data.favorites = without(data.favorites);
      for (const pack of data.packs) pack.items = without(pack.items);
      await this.saveAndClean(data, ids, 'all');
      return ids.length;
    });
  }

  // Adds ids to the front of items, keeping their order; ones already there stay where they are.
  withAdded(data, items, ids) {
    const present = new Set(items.map((item) => item.id));
    const at = Date.now();
    const added = [...new Set(ids)].filter((id) => !present.has(id))
      .flatMap((id) => { const source = this.entryOf(data, id); return source ? [{ ...source, at }] : []; });
    return { items: [...added, ...items], count: added.length };
  }

  // Each bulk change answers with how many stickers it changed.
  setFavorites(ids, on) {
    return this.serial(async (data) => {
      const wanted = new Set(ids);
      const before = data.favorites.length;
      if (on) data.favorites = this.withAdded(data, data.favorites, ids).items;
      else data.favorites = data.favorites.filter((item) => !wanted.has(item.id));
      const count = Math.abs(data.favorites.length - before);
      if (count) await this.saveAndClean(data, on ? [] : ids, 'favorites');
      return count;
    });
  }

  // Off one account's list (favorites and packs keep theirs), or with account null off everything.
  remove(account, ids) {
    return this.serial(async (data) => {
      const wanted = new Set(ids);
      const gone = new Set();
      const without = (items = []) => items.filter((item) => {
        if (!wanted.has(item.id)) return true;
        gone.add(item.id);
        return false;
      });
      const keys = account === null ? Object.keys(data.accounts) : [accountKey(account)].filter((key) => Object.hasOwn(data.accounts, key));
      for (const key of keys) data.accounts[key] = without(data.accounts[key]);
      if (account === null) {
        data.favorites = without(data.favorites);
        for (const pack of data.packs) pack.items = without(pack.items);
      }
      if (gone.size) await this.saveAndClean(data, [...gone], account === null ? 'all' : accountKey(account));
      return gone.size;
    });
  }

  // ---- sticker packs ----
  packName(data, name, ownId = null) {
    const clean = String(name ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) throw new UserInputError('Nama pack wajib diisi.');
    if (clean.length > PACK_NAME_MAX) throw new UserInputError(`Nama pack maksimal ${PACK_NAME_MAX} karakter.`);
    if (data.packs.some((pack) => pack.id !== ownId && pack.name.toLowerCase() === clean.toLowerCase())) throw new UserInputError(`Pack "${clean}" sudah ada.`);
    return clean;
  }

  findPack(data, id) {
    const pack = data.packs.find((item) => item.id === id);
    if (!pack) throw new UserInputError('Pack tidak ditemukan.');
    return pack;
  }

  createPack(name, ids = []) {
    return this.serial(async (data) => {
      const clean = this.packName(data, name);
      if (data.packs.length >= PACK_LIMIT) throw new UserInputError(`Maksimal ${PACK_LIMIT} pack.`);
      const { items, count } = this.withAdded(data, [], ids);
      const pack = { id: randomBytes(6).toString('hex'), name: clean, createdAt: Date.now(), items };
      data.packs = [...data.packs, pack];
      await this.saveAndClean(data, [], 'packs');
      return { id: pack.id, name: clean, count };
    });
  }

  renamePack(id, name) {
    return this.serial(async (data) => {
      const pack = this.findPack(data, id);
      pack.name = this.packName(data, name, id);
      await this.saveAndClean(data, [], 'packs');
      return { id, name: pack.name };
    });
  }

  // The pack goes, its stickers stay wherever else they are. One that is nowhere else any more
  // (its account list was trimmed or cleaned) is deleted with it.
  removePack(id) {
    return this.serial(async (data) => {
      const pack = this.findPack(data, id);
      data.packs = data.packs.filter((item) => item !== pack);
      await this.saveAndClean(data, pack.items.map((item) => item.id), 'packs');
      return pack.items.length;
    });
  }

  addToPack(id, ids) {
    return this.serial(async (data) => {
      const pack = this.findPack(data, id);
      const { items, count } = this.withAdded(data, pack.items, ids);
      pack.items = items;
      if (count) await this.saveAndClean(data, [], 'packs');
      return count;
    });
  }

  removeFromPack(id, ids) {
    return this.serial(async (data) => {
      const pack = this.findPack(data, id);
      const wanted = new Set(ids);
      const before = pack.items.length;
      pack.items = pack.items.filter((item) => !wanted.has(item.id));
      const count = before - pack.items.length;
      if (count) await this.saveAndClean(data, ids, 'packs');
      return count;
    });
  }

  // ---- limit ----
  // How many stickers would be deleted for good by this limit (favorites and packs keep theirs).
  async countOverLimit(limit) {
    const data = await this.load();
    const max = Number(limit) > 0 ? Number(limit) : Infinity;
    const kept = new Set([
      ...data.favorites, ...data.packs.flatMap((pack) => pack.items),
      ...Object.values(data.accounts).flatMap((items) => items.slice(0, max))
    ].map((item) => item.id));
    return new Set(Object.values(data.accounts).flat().map((item) => item.id).filter((id) => !kept.has(id))).size;
  }

  // Trims every account to the current limit.
  applyLimit() {
    return this.serial(async (data) => {
      const max = this.currentLimit();
      const dropped = [];
      for (const [key, items] of Object.entries(data.accounts)) {
        dropped.push(...items.slice(max).map((item) => item.id));
        data.accounts[key] = items.slice(0, max);
      }
      return dropped.length ? this.saveAndClean(data, dropped, 'all') : 0;
    });
  }

  // Moves an account's list to a new key (worker ids are renumbered 1, 2, 3, ...).
  renameAccount(from, to) {
    return this.serial(async (data) => {
      const fromKey = accountKey(from);
      const toKey = accountKey(to);
      if (fromKey === toKey) return;
      const items = data.accounts[fromKey];
      const stale = (data.accounts[toKey] || []).map((item) => item.id);
      delete data.accounts[fromKey];
      if (items) data.accounts[toKey] = items;
      else delete data.accounts[toKey];
      await this.saveAndClean(data, stale, toKey);
    });
  }

  // Drops an account's list (worker removed or its archive purged). Favorites and packs stay.
  clearAccount(account) {
    return this.serial(async (data) => {
      const key = accountKey(account);
      const ids = (data.accounts[key] || []).map((item) => item.id);
      if (!ids.length) return 0;
      delete data.accounts[key];
      await this.saveAndClean(data, ids, key);
      return ids.length;
    });
  }

  async list() {
    const data = await this.load();
    return { accounts: data.accounts, favorites: data.favorites, packs: data.packs };
  }

  // For the Web UI: every sticker once, and each tab as a list of ids. "all" is every sticker there
  // is, newest activity first.
  async view() {
    const data = await this.load();
    const items = {};
    for (const entry of [...Object.values(data.accounts), ...data.packs.map((pack) => pack.items), data.favorites].flat()) {
      const { id, ...meta } = entry;
      const known = items[id];
      if (!known) items[id] = { ...meta, favorite: false, packs: [] };
      else known.at = Math.max(known.at || 0, entry.at || 0);
    }
    const ids = (list) => list.map((item) => item.id);
    for (const id of ids(data.favorites)) items[id].favorite = true;
    for (const pack of data.packs) for (const id of ids(pack.items)) items[id].packs.push(pack.id);
    return {
      items,
      all: Object.keys(items).sort((a, b) => (items[b].at || 0) - (items[a].at || 0)),
      accounts: Object.fromEntries(Object.entries(data.accounts).map(([key, list]) => [key, ids(list)])),
      favorites: ids(data.favorites),
      packs: data.packs.map((pack) => ({ id: pack.id, name: pack.name, ids: ids(pack.items) })),
      limit: Number.isFinite(this.currentLimit()) ? this.currentLimit() : null,
      bytes: await this.totalBytes()
    };
  }

  async totalBytes() {
    if (this.bytes !== null) return this.bytes;
    const dir = path.join(this.root, 'files');
    const names = await fs.readdir(dir).catch(() => []);
    const sizes = await Promise.all(names.map((name) => fs.stat(path.join(dir, name)).then((stat) => stat.size, () => 0)));
    this.bytes = sizes.reduce((sum, size) => sum + size, 0);
    return this.bytes;
  }

  async find(id) {
    return this.entryOf(await this.load(), id);
  }

  // { buffer, stamp }: stamp is null when the sticker could not be retagged (kept as received).
  async applyTag(buffer) {
    if (!this.retag) return { buffer, stamp: null };
    try {
      const out = await this.retag(buffer);
      return out?.length ? { buffer: Buffer.from(out), stamp: this.tagStamp() } : { buffer, stamp: null };
    } catch (error) {
      this.emit('warn', { error: `retag: ${error.message}` });
      return { buffer, stamp: null };
    }
  }

  // The stored file, retagged first if it was stored under other settings (then saved that way).
  retagIfStale(id) {
    if (!this.retag || !isStickerId(id)) return Promise.resolve(false);
    return this.serial(async (data) => {
      if (data.tags[id] === this.tagStamp()) return false;
      let raw;
      try { raw = this.vault.decrypt(await fs.readFile(this.file(id))); } catch { return false; }
      const tagged = await this.applyTag(raw);
      if (tagged.stamp === null) return false;
      this.forgetPicture(id);
      await atomicWrite(this.file(id), this.vault.encrypt(tagged.buffer));
      data.tags[id] = tagged.stamp;
      await this.save(data);
      return true;
    });
  }

  // Background pass after startup: retag every stored sticker not yet on the current settings.
  async retagAll() {
    const data = await this.load();
    const ids = new Set(this.lists(data).flat().map((item) => item.id));
    let changed = 0;
    for (const id of ids) if (await this.retagIfStale(id)) changed += 1;
    return changed;
  }

  // For sending: like read(), but retagged to the current settings first.
  async readForSend(id) {
    await this.retagIfStale(id);
    return this.read(id);
  }

  // Only the picture, for showing it in the Web UI: no sound file is read, and recently shown
  // pictures come from memory instead of being read from disk and decrypted again.
  async readPicture(id) {
    if (!isStickerId(id)) return null;
    const cached = this.pictures.get(id);
    if (cached) {
      this.pictures.delete(id);
      this.pictures.set(id, cached);
      return cached;
    }
    if (!await this.find(id)) return null;
    try {
      const buffer = this.vault.decrypt(await fs.readFile(this.file(id)));
      this.rememberPicture(id, buffer);
      return buffer;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async read(id) {
    if (!isStickerId(id)) return null;
    const entry = await this.find(id);
    if (!entry) return null;
    try {
      const buffer = this.vault.decrypt(await fs.readFile(this.file(id)));
      const audio = entry.sound
        ? await fs.readFile(this.file(id, true)).then((raw) => this.vault.decrypt(raw), () => null)
        : null;
      return { ...entry, buffer, audio };
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
}
