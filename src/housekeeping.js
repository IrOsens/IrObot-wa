// Storage upkeep for the Web UI dashboard: how much room each part of the bot's data takes, and a
// manual cleanup of leftovers (temp files of crashed jobs). Nothing the owner saved is deleted here.
import fs from 'node:fs/promises';
import path from 'node:path';
import { pruneOldEntries } from './storage.js';

const CACHE_MS = 60_000;
const MAX_ENTRIES = 200_000; // a runaway folder must not stall the dashboard

// Total bytes and file count under target (symlinks are not followed). A missing folder is 0.
export async function dirSize(target, budget = { left: MAX_ENTRIES }) {
  let bytes = 0;
  let files = 0;
  let entries;
  try { entries = await fs.readdir(target, { withFileTypes: true }); } catch { return { bytes: 0, files: 0 }; }
  for (const entry of entries) {
    if (budget.left <= 0) break;
    budget.left -= 1;
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) {
      const inner = await dirSize(full, budget);
      bytes += inner.bytes;
      files += inner.files;
    } else if (entry.isFile()) {
      try { bytes += (await fs.stat(full)).size; files += 1; } catch { /* vanished */ }
    }
  }
  return { bytes, files };
}

// targets: [[label, path, { cleanable }]] -> [{ label, path, bytes, files, cleanable }], biggest first.
// Cached for a minute: the dashboard polls.
export function createStorageUsage(targets, { now = Date.now } = {}) {
  let cache = null;
  return async function usage({ force = false } = {}) {
    if (!force && cache && now() - cache.at < CACHE_MS) return cache.value;
    const list = typeof targets === 'function' ? targets() : targets;
    const value = await Promise.all(list.map(async ([label, target, options = {}]) => ({
      label, path: target, cleanable: Boolean(options.cleanable), ...(await dirSize(target))
    })));
    value.sort((a, b) => b.bytes - a.bytes);
    cache = { at: now(), value };
    return value;
  };
}

// Removes leftovers older than maxAgeMs from every folder; returns how many entries went.
export async function cleanLeftovers(dirs, maxAgeMs, now = Date.now()) {
  let removed = 0;
  for (const dir of dirs) removed += await pruneOldEntries(dir, maxAgeMs, now);
  return removed;
}
