import fs from 'node:fs/promises';
import path from 'node:path';
import { UserInputError } from './errors.js';

export const STORAGE_FEATURES = ['statussave', 'backup', 'logs', 'changedmsg'];
export const destinationAlias = (feature) => feature === 'statussave' ? 'saved' : feature;
export function safeComponent(value, fallback = 'unknown') {
  const clean = String(value || '').normalize('NFKC').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+|[. ]+$/g, '').trim();
  return [...(clean || fallback)].slice(0, 90).join('');
}
export function wibDay(time = Date.now()) {
  return new Date(Number(time) + 7 * 3600000).toISOString().slice(0, 10);
}
export async function prepareLocalPath(raw) {
  if (!raw || !path.isAbsolute(raw)) throw new UserInputError('Gunakan path server absolut, contoh /home/iro/hdd35/services/Irobot-wa.');
  const dir = path.resolve(raw);
  await fs.mkdir(dir, { recursive: true });
  await fs.access(dir, fs.constants.W_OK);
  const probe = path.join(dir, `.write-check-${process.pid}-${Date.now()}`);
  await fs.writeFile(probe, '', { flag: 'wx' });
  await fs.unlink(probe);
  return dir;
}
// Crash-safe file writes: data goes to a unique temp file that is renamed over the target, so a
// reader (or a restart mid-write) only ever sees the old or the new file, never a truncated one.
// Writes to the same file are queued so two saves can't interleave.
const fileQueues = new Map();
let tempCounter = 0;

export function atomicWrite(file, data) {
  const previous = fileQueues.get(file) || Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${tempCounter += 1}.tmp`;
    try {
      await fs.writeFile(temp, data);
      await fs.rename(temp, file);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  });
  fileQueues.set(file, task);
  task.finally(() => { if (fileQueues.get(file) === task) fileQueues.delete(file); }).catch(() => {});
  return task;
}

export function atomicJson(file, value, { pretty = true } = {}) {
  return atomicWrite(file, `${JSON.stringify(value, null, pretty ? 2 : 0)}\n`);
}

// A JSON file that exists but no longer parses is moved aside (never silently overwritten with
// defaults) so the data can still be recovered by hand. Returns the backup path, or null.
export async function quarantineCorrupt(file) {
  try {
    await fs.access(file);
  } catch {
    return null;
  }
  const backup = `${file}.corrupt-${Date.now()}`;
  await fs.rename(file, backup).catch(() => {});
  return backup;
}
// Keeps contact folders stable after renames; serializes name allocation and writes.
export class LocalArchive {
  constructor() { this.pending = Promise.resolve(); }
  write(root, data) {
    const task = this.pending.then(() => this.writeItem(root, data));
    this.pending = task.catch(() => {});
    return task;
  }
  async writeItem(root, { identity, name, timestamp, id, text, media, metadata = {} }) {
    const mapFile = path.join(root, '.folders.json');
    let map = {};
    try { map = JSON.parse(await fs.readFile(mapFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!map[identity]) {
      const number = String(identity).split('@')[0];
      let folder = safeComponent(name || number);
      if (Object.values(map).some((item) => item.toLowerCase() === folder.toLowerCase())) folder = safeComponent(`${folder} (${number})`);
      map[identity] = folder;
      await atomicJson(mapFile, map);
    }
    const dir = path.join(root, map[identity], wibDay(timestamp));
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date(Number(timestamp) + 7 * 3600000).toISOString().slice(11, 19).replaceAll(':', '-');
    const base = path.join(dir, `${stamp}-${safeComponent(id)}`);
    let mediaPath;
    if (media?.path) {
      const ext = path.extname(media.path).replace(/[^.a-z0-9]/gi, '') || '.bin';
      mediaPath = `${base}${ext}`;
      await fs.copyFile(media.path, `${mediaPath}.tmp`);
      await fs.rename(`${mediaPath}.tmp`, mediaPath);
    }
    if (text) await fs.writeFile(`${base}.txt`, text);
    await atomicJson(`${base}.json`, { ...metadata, identity, timestamp, text, mediaPath });
    return { path: `${base}.json`, mediaPath };
  }
}

// Removes direct entries of dir older than maxAgeMs (leftovers of crashed media jobs).
export async function pruneOldEntries(dir, maxAgeMs, now = Date.now()) {
  let removed = 0;
  let entries = [];
  try { entries = await fs.readdir(dir); } catch { return 0; }
  for (const name of entries) {
    const target = path.join(dir, name);
    try {
      const stat = await fs.stat(target);
      if (now - stat.mtimeMs < maxAgeMs) continue;
      await fs.rm(target, { recursive: true, force: true });
      removed += 1;
    } catch { /* vanished or not ours: skip */ }
  }
  return removed;
}
