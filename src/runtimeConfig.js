import { UserInputError } from './errors.js';
import { atomicJson, destinationAlias, prepareLocalPath, STORAGE_FEATURES } from './storage.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_FILE, DEFAULT_APP_CONFIG } from './config.js';

export const CONFIG_KEY_DEFS = {
  'dest.errors': { type: 'destination', label: 'Tujuan error teknis' },
  'storage.root': { type: 'localPath', label: 'Root penyimpanan lokal opsional' },
  'dest.logs': { type: 'destination', label: 'Tujuan mirror logs' },
  'dest.changedmsg': { type: 'destination', label: 'Tujuan pesan terhapus/diedit' },
  'dest.backup': { type: 'destination', label: 'Tujuan backup data' },
  'backup.autoDaily': { type: 'boolean', label: 'Backup otomatis harian' },
  'backup.dailyTimeWib': { type: 'time', label: 'Jam backup otomatis WIB' },
  'backup.root': { type: 'localPath', label: 'Folder induk backup (berisi backup/ dan auth-backup/)' },
  'backup.root2': { type: 'localPath', label: 'Folder induk backup kedua, opsional (kosong = mati)' },
  'backup.partSizeMb': { type: 'positiveNumber', label: 'Ukuran part backup MB' },
  'changedmsg.enabled': { type: 'boolean', label: 'Changed-message logging' },
  'changedmsg.indexMaxItems': { type: 'positiveInteger', label: 'Jumlah index changedmsg' },
  'changedmsg.maxMediaMb': { type: 'positiveNumber', label: 'Batas media changedmsg MB' },
  'web.publicUrl': { type: 'text', label: 'Alamat Web UI di link notifikasi (kosong = nama host:port)' },
  'stickers.maxPerAccount': { type: 'optionalInteger', label: 'Maksimal stiker per akun (off = unlimited)' }
};

const DESTINATION_ALIASES = {
  'dest.errors': ['destinations', 'errors'],
  'dest.logs': ['destinations', 'logs'],
  'dest.changedmsg': ['destinations', 'changedmsg'],
  'dest.backup': ['destinations', 'backup']
};

export const BACKUP_DATA_FOLDER = 'backup';
export const BACKUP_AUTH_FOLDER = 'auth-backup';

// Uses the data and session folders under `root` when they exist, creates the missing ones.
export async function ensureBackupFolders(root) {
  const result = { root, dataDir: path.join(root, BACKUP_DATA_FOLDER), authDir: path.join(root, BACKUP_AUTH_FOLDER), existing: [], created: [] };
  for (const [name, dir] of [[BACKUP_DATA_FOLDER, result.dataDir], [BACKUP_AUTH_FOLDER, result.authDir]]) {
    const exists = await fs.stat(dir).then((info) => info.isDirectory(), () => false);
    if (!exists) await fs.mkdir(dir, { recursive: true });
    (exists ? result.existing : result.created).push(name);
  }
  return result;
}

// Read-only look at what ensureBackupFolders would do, for the Web UI form.
export async function inspectBackupFolders(root) {
  if (!root) return null;
  const check = async (name) => ({ name, exists: await fs.stat(path.join(root, name)).then((info) => info.isDirectory(), () => false) });
  return { root, folders: [await check(BACKUP_DATA_FOLDER), await check(BACKUP_AUTH_FOLDER)] };
}

// Old settings (one folder per kind) become the two roots when they follow the <root>/backup and
// <root>/auth-backup naming; anything else stays and keeps working. Returns true when it changed.
export function migrateBackupRoots(data) {
  const backup = data.backup ||= {};
  const rootOf = (dir, name) => (dir && path.basename(dir) === name ? path.dirname(dir) : '');
  let changed = false;
  if (!backup.root) {
    const current = data.storage?.features?.backup;
    const root = rootOf(current?.mode === 'local' ? current.path : '', BACKUP_DATA_FOLDER) || rootOf(backup.authDir, BACKUP_AUTH_FOLDER);
    if (root) { backup.root = root; changed = true; }
  }
  if (!backup.root2) {
    const root = rootOf(backup.dataDir2, BACKUP_DATA_FOLDER) || rootOf(backup.authDir2, BACKUP_AUTH_FOLDER);
    if (root) { backup.root2 = root; changed = true; }
  }
  const drop = (field, root, name) => {
    if (backup[field] === undefined) return;
    if (!backup[field] || (root && backup[field] === path.join(root, name))) { delete backup[field]; changed = true; }
  };
  drop('authDir', backup.root, BACKUP_AUTH_FOLDER);
  drop('dataDir2', backup.root2, BACKUP_DATA_FOLDER);
  drop('authDir2', backup.root2, BACKUP_AUTH_FOLDER);
  return changed;
}

export class RuntimeConfigStore {
  constructor(filePath = CONFIG_FILE) {
    this.filePath = filePath;
    this.data = structuredClone(DEFAULT_APP_CONFIG);
    this.mutations = Promise.resolve();
  }

  async load() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      this.data = deepMerge(DEFAULT_APP_CONFIG, parsed);
      if (migrateBackupRoots(this.data)) await this.save();
    } catch {
      this.data = structuredClone(DEFAULT_APP_CONFIG);
      await this.save();
    }
    return this.snapshot();
  }

  snapshot() {
    return structuredClone(this.data);
  }

  get(key) {
    assertKnownKey(key);
    return getPath(this.data, keyPath(key));
  }

  mutate(fn) {
    const task = this.mutations.then(async () => {
      const previous = this.snapshot();
      try { const result = await fn(); await this.save(); return result; }
      catch (error) { this.data = previous; throw error; }
    });
    this.mutations = task.catch(() => {});
    return task;
  }

  set(key, rawValue) {
    return this.mutate(async () => {
      const def = assertKnownKey(key);
      let value;
      if (['backup.root', 'backup.root2'].includes(key)) {
        // Empty = not set (root) or off (root2); the subfolders are created, never duplicated.
        value = String(rawValue ?? '').trim();
        if (value) {
          this.assertOutsideData(value);
          value = await prepareLocalPath(value);
          await ensureBackupFolders(value);
        }
        // The old per-folder settings are replaced by the root.
        for (const legacy of key === 'backup.root' ? ['authDir'] : ['dataDir2', 'authDir2']) delete this.data.backup?.[legacy];
      } else value = def.type === 'localPath' ? await prepareLocalPath(rawValue) : normalizeConfigValue(def, rawValue);
      setPath(this.data, keyPath(key), value);
      return value;
    });
  }

  // data/ is what the backup packs up, so a backup folder may not be in it.
  assertOutsideData(target) {
    const relative = path.relative(path.dirname(this.filePath), path.resolve(target));
    if (!relative.startsWith('..') && !path.isAbsolute(relative)) throw new UserInputError('Tujuan backup lokal harus di luar data/ agar backup tidak memasukkan arsipnya sendiri.');
  }

  setDestination(key, destination) {
    return this.mutate(async () => {
      const def = assertKnownKey(key);
      if (def.type !== 'destination') throw new UserInputError(`${key} bukan config destination.`);
      const value = normalizeDestinationConfig(destination);
      setPath(this.data, keyPath(key), value);
      return value;
    });
  }

  storageTarget(feature) {
    if (!STORAGE_FEATURES.includes(feature)) throw new UserInputError('Fitur penyimpanan tidak dikenal.');
    const current = this.data.storage?.features?.[feature];
    const root = feature === 'backup' ? this.backupRoot() : '';
    if (root && current?.mode !== 'group') return { mode: 'local', path: path.join(root, BACKUP_DATA_FOLDER) };
    if (current?.mode === 'local') return { mode: 'local', path: current.path };
    return { mode: 'group', destination: this.destination(destinationAlias(feature)) };
  }

  setStorage(feature, mode, value) {
    return this.mutate(async () => {
      if (!STORAGE_FEATURES.includes(feature) || !['local', 'group'].includes(mode)) throw new UserInputError('Pilih fitur dan mode group/local melalui ,setup.');
      // For backup the path is the parent folder: <path>/backup and <path>/auth-backup are used.
      const backupParent = mode === 'local' && feature === 'backup';
      const local = value || (this.data.storage?.root && (backupParent ? this.data.storage.root : path.join(this.data.storage.root, feature)));
      if (backupParent && local) this.assertOutsideData(local);
      const target = mode === 'local' ? { mode, path: await prepareLocalPath(local) } : { mode };
      if (backupParent) {
        await ensureBackupFolders(target.path);
        setPath(this.data, ['backup', 'root'], target.path);
        delete this.data.backup?.authDir;
        target.path = path.join(target.path, BACKUP_DATA_FOLDER);
      }
      if (mode === 'group') setPath(this.data, ['destinations', destinationAlias(feature)], normalizeDestinationConfig(value));
      setPath(this.data, ['storage', 'features', feature], target);
      return this.storageTarget(feature);
    });
  }

  destination(name) {
    return getPath(this.data, ['destinations', name]);
  }

  backupPartSizeBytes() {
    return Math.max(1024 * 1024, Math.floor(numberOr(this.data.backup?.partSizeMb, 45) * 1024 * 1024));
  }

  // Parent folder of the backups: <root>/backup (data) and <root>/auth-backup (sessions).
  backupRoot() {
    return String(this.data.backup?.root || '').trim();
  }

  // Folder for the WhatsApp session archives; an old custom authDir still wins until the root is set.
  backupAuthDir() {
    const legacy = String(this.data.backup?.authDir || '').trim();
    if (legacy) return legacy;
    const root = this.backupRoot() || String(this.data.storage?.root || '').trim();
    return root ? path.join(root, BACKUP_AUTH_FOLDER) : '';
  }

  // Optional second disk: empty = off.
  backupRoot2() {
    return String(this.data.backup?.root2 || '').trim();
  }

  backupDataDir2() {
    const root = this.backupRoot2();
    return String(this.data.backup?.dataDir2 || '').trim() || (root ? path.join(root, BACKUP_DATA_FOLDER) : '');
  }

  backupAuthDir2() {
    const root = this.backupRoot2();
    return String(this.data.backup?.authDir2 || '').trim() || (root ? path.join(root, BACKUP_AUTH_FOLDER) : '');
  }

  isBackupAutoDaily() {
    return this.data.backup?.autoDaily !== false;
  }

  dailyBackupTimeWib() {
    return String(this.data.backup?.dailyTimeWib || '00:00');
  }

  webPublicUrl() {
    return String(this.data.web?.publicUrl || '').trim();
  }

  changedmsgSettings() {
    return {
      enabled: this.data.changedmsg?.enabled !== false,
      indexMaxItems: Math.max(1, Math.floor(numberOr(this.data.changedmsg?.indexMaxItems, 1000))),
      maxMediaBytes: Math.max(1, Math.floor(numberOr(this.data.changedmsg?.maxMediaMb, 25) * 1024 * 1024))
    };
  }

  async save() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await atomicJson(this.filePath, this.data);
  }
}

export function configKeyList() {
  return Object.entries(CONFIG_KEY_DEFS).map(([key, def]) => ({ key, ...def }));
}

export function formatConfigValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (value.jid) return `${value.savedName || value.title || value.input || value.jid} (${shortJid(value.jid)})`;
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value ?? '-');
}

export function normalizeDestinationConfig(value) {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) throw new UserInputError('Destination wajib diisi.');
    return text;
  }
  if (!value || typeof value !== 'object') throw new UserInputError('Destination tidak valid.');
  const jid = String(value.jid || '').trim();
  if (!jid) throw new UserInputError('Destination JID wajib diisi.');
  return {
    jid,
    savedName: String(value.savedName || value.title || value.input || jid).trim() || jid,
    input: String(value.input || '').trim() || undefined,
    type: String(value.type || (jid.endsWith('@g.us') ? 'group' : 'user')),
    updatedAt: value.updatedAt || new Date().toISOString(),
    updatedBy: value.updatedBy || null
  };
}

function assertKnownKey(key) {
  const clean = String(key || '').trim();
  const def = CONFIG_KEY_DEFS[clean];
  if (!def) throw new UserInputError(`Config "${key}" tidak bisa diubah. Ketik ,config untuk daftar key.`);
  return def;
}

function keyPath(key) {
  if (DESTINATION_ALIASES[key]) return DESTINATION_ALIASES[key];
  return String(key).split('.');
}

function normalizeConfigValue(def, rawValue) {
  if (def.type === 'destination') return normalizeDestinationConfig(rawValue);
  if (def.type === 'boolean') return parseBoolean(rawValue);
  if (def.type === 'time') return parseTime(rawValue);
  if (def.type === 'positiveInteger') return parsePositiveInteger(rawValue);
  if (def.type === 'optionalInteger') return parseOptionalInteger(rawValue);
  if (def.type === 'positiveNumber') return parsePositiveNumber(rawValue);
  return rawValue;
}

function parseBoolean(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (['true', 'on', 'yes', '1', 'aktif'].includes(text)) return true;
  if (['false', 'off', 'no', '0', 'nonaktif'].includes(text)) return false;
  throw new UserInputError('Nilai boolean harus true/false atau on/off.');
}

function parseTime(value) {
  const text = String(value ?? '').trim();
  const match = text.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) throw new UserInputError('Format jam harus HH:mm, contoh 00:00.');
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) throw new UserInputError('Jam WIB tidak valid.');
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function parsePositiveInteger(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new UserInputError('Nilai harus integer positif.');
  return number;
}

// Empty (or off / 0 / unlimited) = no limit, stored as null.
function parseOptionalInteger(value) {
  const text = String(value ?? '').trim().toLowerCase();
  return ['', '0', 'off', 'unlimited'].includes(text) ? null : parsePositiveInteger(text);
}

function parsePositiveNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new UserInputError('Nilai harus angka positif.');
  return number;
}

function numberOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function getPath(source, pathParts) {
  let cursor = source;
  for (const part of pathParts) {
    if (!cursor || typeof cursor !== 'object') return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

function setPath(source, pathParts, value) {
  let cursor = source;
  for (const part of pathParts.slice(0, -1)) {
    if (!cursor[part] || typeof cursor[part] !== 'object' || Array.isArray(cursor[part])) cursor[part] = {};
    cursor = cursor[part];
  }
  cursor[pathParts[pathParts.length - 1]] = value;
}

function deepMerge(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return structuredClone(base);
  const result = structuredClone(base);
  for (const [key, value] of Object.entries(override)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && result[key] && typeof result[key] === 'object' && !Array.isArray(result[key])) {
      result[key] = deepMerge(result[key], value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

function shortJid(jid) {
  const text = String(jid || '');
  if (text.length <= 22) return text;
  return `${text.slice(0, 12)}...${text.slice(-8)}`;
}
