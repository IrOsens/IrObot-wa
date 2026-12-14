// Stickers received by the main account and Important workers, kept for reuse in the Web UI.
// Each account keeps its newest STICKER_LIBRARY_LIMIT stickers (newest first); a sticker sent from
// the Web UI moves back to the top. Favorites are one shared list that is never trimmed.
// Files are named by content hash (the same sticker is stored once) and encrypted with the
// Important vault, like the rest of the archive.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from './storage.js';

export const STICKER_LIBRARY_LIMIT = 50;
const ID_PATTERN = /^[a-f0-9]{32}$/;

export function stickerId(buffer) {
  return createHash('sha256').update(buffer).digest('hex').slice(0, 32);
}

export function isStickerId(value) {
  return ID_PATTERN.test(String(value || ''));
}

const accountKey = (account) => String(account);

export class StickerLibrary extends EventEmitter {
  constructor(root, vault, { limit = STICKER_LIBRARY_LIMIT } = {}) {
    super();
    this.root = root;
    this.vault = vault;
    this.limit = limit;
    this.data = null;
    this.chain = Promise.resolve();
  }

  get indexFile() { return path.join(this.root, 'index.enc'); }
  file(id, audio = false) { return path.join(this.root, 'files', `${id}${audio ? '.audio' : ''}.enc`); }

  async load() {
    if (this.data) return this.data;
    try {
      const saved = this.vault.decryptJson(await fs.readFile(this.indexFile));
      this.data = { accounts: saved.accounts || {}, favorites: saved.favorites || [] };
    } catch (error) {
      if (error.code !== 'ENOENT') this.emit('warn', { error: error.message });
      this.data = { accounts: {}, favorites: [] };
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

  referenced(data, id) {
    return data.favorites.some((item) => item.id === id)
      || Object.values(data.accounts).some((items) => items.some((item) => item.id === id));
  }

  async removeFilesIfUnused(data, ids) {
    for (const id of ids) {
      if (this.referenced(data, id)) continue;
      await fs.rm(this.file(id), { force: true });
      await fs.rm(this.file(id, true), { force: true });
    }
  }

  // A received sticker: stored (once) and put at the top of that account's list.
  add(account, buffer, { animated = false, audio = null, audioSeconds = null, from = '', at = Date.now() } = {}) {
    if (!buffer?.length) return Promise.resolve(null);
    const id = stickerId(buffer);
    return this.serial(async (data) => {
      await fs.mkdir(path.join(this.root, 'files'), { recursive: true });
      if (!await fs.access(this.file(id)).then(() => true, () => false)) await atomicWrite(this.file(id), this.vault.encrypt(buffer));
      if (audio?.length && !await fs.access(this.file(id, true)).then(() => true, () => false)) await atomicWrite(this.file(id, true), this.vault.encrypt(audio));
      const key = accountKey(account);
      const list = data.accounts[key] || [];
      const old = list.find((item) => item.id === id);
      const entry = {
        id,
        animated: Boolean(animated || old?.animated),
        sound: Boolean(audio?.length || old?.sound),
        audioSeconds: audioSeconds || old?.audioSeconds || undefined,
        from: from || old?.from || '',
        at
      };
      const next = [entry, ...list.filter((item) => item.id !== id)];
      const dropped = next.splice(this.limit).map((item) => item.id);
      data.accounts[key] = next;
      await this.save(data);
      await this.removeFilesIfUnused(data, dropped);
      this.emit('change', { account: key });
      return { entry, dropped };
    });
  }

  // Sent from the Web UI: back to the top of its list (and of favorites, if it is one).
  use(account, id) {
    return this.serial(async (data) => {
      const at = Date.now();
      const key = accountKey(account);
      const list = data.accounts[key] || [];
      const found = list.find((item) => item.id === id);
      if (found) data.accounts[key] = [{ ...found, at }, ...list.filter((item) => item.id !== id)];
      const favorite = data.favorites.find((item) => item.id === id);
      if (favorite) data.favorites = [{ ...favorite, at }, ...data.favorites.filter((item) => item.id !== id)];
      if (!found && !favorite) return false;
      await this.save(data);
      this.emit('change', { account: key });
      return true;
    });
  }

  setFavorite(id, on) {
    return this.serial(async (data) => {
      const existing = data.favorites.find((item) => item.id === id);
      if (on && !existing) {
        const source = Object.values(data.accounts).flat().find((item) => item.id === id);
        if (!source) throw new Error('Stiker tidak ditemukan.');
        data.favorites = [{ ...source, at: Date.now() }, ...data.favorites];
      } else if (!on && existing) {
        data.favorites = data.favorites.filter((item) => item.id !== id);
      } else {
        return on;
      }
      await this.save(data);
      if (!on) await this.removeFilesIfUnused(data, [id]);
      this.emit('change', { account: 'favorites' });
      return on;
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
      await this.save(data);
      await this.removeFilesIfUnused(data, stale);
      this.emit('change', { account: toKey });
    });
  }

  // Drops an account's list (worker removed or its archive purged). Favorites stay.
  clearAccount(account) {
    return this.serial(async (data) => {
      const key = accountKey(account);
      const ids = (data.accounts[key] || []).map((item) => item.id);
      if (!ids.length) return 0;
      delete data.accounts[key];
      await this.save(data);
      await this.removeFilesIfUnused(data, ids);
      this.emit('change', { account: key });
      return ids.length;
    });
  }

  async list() {
    const data = await this.load();
    const favorites = new Set(data.favorites.map((item) => item.id));
    const mark = (item) => ({ ...item, favorite: favorites.has(item.id) });
    return {
      accounts: Object.fromEntries(Object.entries(data.accounts).map(([key, items]) => [key, items.map(mark)])),
      favorites: data.favorites.map(mark)
    };
  }

  async find(id) {
    const data = await this.load();
    return data.favorites.find((item) => item.id === id)
      || Object.values(data.accounts).flat().find((item) => item.id === id)
      || null;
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
