import fs from 'node:fs/promises';
import path from 'node:path';
import { runTool } from './tools.js';

export const AUTH_BACKUP_KEEP = 14;
const PREFIX = 'auth-';
const SUFFIX = '.tar.gz';

// WhatsApp login sessions (owner auth/ + every worker's auth/) packed into one tar.gz, so a dead
// disk or a broken session file doesn't mean scanning every QR again. Restore by extracting the
// archive into the project folder while the bot is stopped.
export function authBackupName(now = new Date()) {
  const wib = new Date(now.getTime() + 7 * 3600 * 1000).toISOString();
  return `${PREFIX}${wib.slice(0, 10).replace(/-/g, '')}-${wib.slice(11, 16).replace(':', '')}${SUFFIX}`;
}

// Relative paths (from the project root) that hold login state and exist right now.
export async function authBackupSources(rootDir) {
  const sources = [];
  const exists = (rel) => fs.access(path.join(rootDir, rel)).then(() => true, () => false);
  if (await exists('auth')) sources.push('auth');
  if (await exists('data/workers.json')) sources.push('data/workers.json');
  let workers = [];
  try { workers = await fs.readdir(path.join(rootDir, 'workers'), { withFileTypes: true }); } catch { /* no workers */ }
  for (const entry of workers) {
    if (!entry.isDirectory() || entry.name === 'archive') continue;
    const rel = path.join('workers', entry.name, 'auth');
    if (await exists(rel)) sources.push(rel);
  }
  return sources;
}

export async function listAuthBackups(dir) {
  let names = [];
  try { names = await fs.readdir(dir); } catch { return []; }
  const items = [];
  for (const name of names.filter((n) => n.startsWith(PREFIX) && n.endsWith(SUFFIX)).sort()) {
    const stat = await fs.stat(path.join(dir, name)).catch(() => null);
    if (stat) items.push({ name, file: path.join(dir, name), size: stat.size, time: stat.mtimeMs });
  }
  return items;
}

export async function pruneAuthBackups(dir, keep = AUTH_BACKUP_KEEP) {
  const items = await listAuthBackups(dir);
  const stale = items.slice(0, Math.max(0, items.length - keep));
  for (const item of stale) await fs.rm(item.file, { force: true });
  return stale.map((item) => item.name);
}

export async function createAuthBackup({ rootDir, dir, keep = AUTH_BACKUP_KEEP, now = new Date(), run = runTool }) {
  if (!dir) throw new Error('Folder backup auth belum diset.');
  const sources = await authBackupSources(rootDir);
  if (!sources.length) throw new Error('Tidak ada folder auth untuk di-backup.');
  await fs.mkdir(dir, { recursive: true });
  const name = authBackupName(now);
  const target = path.join(dir, name);
  const temp = `${target}.${process.pid}.tmp`;
  try {
    // Baileys rewrites key files while connected; a file changing mid-read is fine (the next
    // backup catches up), so those warnings must not fail the whole archive.
    await run('tar', ['--warning=no-file-changed', '--ignore-failed-read', '-czf', temp, '-C', rootDir, ...sources], { timeout: 120_000 })
      .catch((error) => { if (error?.code !== 1) throw error; });
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  const stat = await fs.stat(target);
  const removed = await pruneAuthBackups(dir, keep);
  return { name, file: target, size: stat.size, sources, removed };
}

// A second copy of an auth archive in another folder (another disk): same name, same pruning.
export async function copyAuthBackup({ file, dir, keep = AUTH_BACKUP_KEEP }) {
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, path.basename(file));
  const temp = `${target}.${process.pid}.tmp`;
  try {
    await fs.copyFile(file, temp);
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  await pruneAuthBackups(dir, keep);
  return target;
}
