// System information for the owner: ,serverinfo, the Web UI dashboard collector, and the
// WhatsApp session (auth) backup used by ,backup auth, the daily scheduler and the dashboard.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AUTH_BACKUP_KEEP, copyAuthBackup, createAuthBackup, listAuthBackups } from '../authBackup.js';
import { ANTICALL_MEDIA_DIR, APP_CONFIG, DATA_DIR, IMPORTANT_ROOT, LOG_DIR, ROOT_DIR, TEMP_DIR } from '../config.js';
import { cleanLeftovers, createStorageUsage } from '../housekeeping.js';
import { UserInputError } from '../errors.js';
import { logger } from '../logger.js';
import { sendText } from '../messaging.js';
import { isBotEnabled, ownerState, ownUserJid, state, workerRuntimes } from '../runtime.js';
import { formatBytes, formatDuration, getDiskInfo, getLoadAverageText } from '../tools.js';

export async function handleServerInfo(jid) {
  const mem = process.memoryUsage();
  const disk = await getDiskInfo(ROOT_DIR);
  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model || 'unknown';
  const cpuSpeed = cpus[0]?.speed ? `${cpus[0].speed} MHz` : 'unknown';
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const networkLines = formatNetworkInterfaces();
  const user = safeUserInfo();
  const diskLines = disk
    ? [
        `Disk source: ${disk.source}`,
        `Disk total: ${formatBytes(disk.size)}`,
        `Disk used: ${formatBytes(disk.used)} (${formatPercent(disk.used, disk.size)})`,
        `Disk free: ${formatBytes(disk.free)} (${formatPercent(disk.free, disk.size)})`
      ]
    : ['Disk: unavailable'];

  await sendText(jid, [
    'Server info:',
    '',
    'System:',
    `Hostname: ${os.hostname()}`,
    `Platform: ${process.platform} ${process.arch}`,
    `OS: ${os.type()} ${os.release()}`,
    `OS version: ${typeof os.version === 'function' ? os.version() : 'unavailable'}`,
    `Machine: ${typeof os.machine === 'function' ? os.machine() : process.arch}`,
    `User: ${user}`,
    `Time: ${new Date().toLocaleString()}`,
    `Timezone offset: UTC${formatTimezoneOffset(new Date().getTimezoneOffset())}`,
    `Uptime OS: ${formatDuration(os.uptime())}`,
    '',
    'CPU:',
    `Model: ${cpuModel}`,
    `Cores: ${cpus.length || 'unknown'}`,
    `Speed: ${cpuSpeed}`,
    `Load avg: ${getLoadAverageText()}`,
    '',
    'Memory:',
    `RAM total: ${formatBytes(totalMem)}`,
    `RAM used: ${formatBytes(usedMem)} (${formatPercent(usedMem, totalMem)})`,
    `RAM free: ${formatBytes(freeMem)} (${formatPercent(freeMem, totalMem)})`,
    `Process RSS: ${formatBytes(mem.rss)}`,
    `Process heap: ${formatBytes(mem.heapUsed)} / ${formatBytes(mem.heapTotal)}`,
    `Process external: ${formatBytes(mem.external)}`,
    '',
    'Storage:',
    ...diskLines,
    '',
    'Runtime:',
    `Bot: ${isBotEnabled() ? 'on' : 'off'}`,
    `PID: ${process.pid}`,
    `Node: ${process.version}`,
    `Exec path: ${process.execPath}`,
    `Working dir: ${process.cwd()}`,
    `Project dir: ${ROOT_DIR}`,
    `Bot uptime: ${formatDuration(process.uptime())}`,
    '',
    'Network:',
    ...networkLines
  ].join('\n'));
}

function safeUserInfo() {
  try {
    const info = os.userInfo();
    return info.username || 'unknown';
  } catch {
    return 'unknown';
  }
}

function formatPercent(value, total) {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return 'unknown';
  return `${((value / total) * 100).toFixed(1)}%`;
}

function formatTimezoneOffset(offsetMinutes) {
  const sign = offsetMinutes <= 0 ? '+' : '-';
  const absolute = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, '0');
  const minutes = String(absolute % 60).padStart(2, '0');
  return `${sign}${hours}:${minutes}`;
}

function formatNetworkInterfaces() {
  const entries = Object.entries(os.networkInterfaces() || {})
    .flatMap(([name, items]) => (items || [])
      .filter((item) => !item.internal)
      .map((item) => `${name}: ${item.family} ${item.address}${item.mac ? `, mac ${item.mac}` : ''}`));
  return entries.length ? entries.slice(0, 12) : ['No external interface found'];
}

export function authBackupDir() {
  // The running config wins: the folder can be changed from the Web UI without a restart.
  if (state.runtimeConfig) return state.runtimeConfig.backupAuthDir();
  const root = String(APP_CONFIG.backup?.root || APP_CONFIG.storage?.root || '').trim();
  return root ? path.join(root, 'auth-backup') : '';
}

export async function runAuthBackup() {
  const dir = authBackupDir();
  if (!dir) throw new UserInputError('Folder backup auth belum diset: isi folder backup di dashboard, atau backup.root / storage.root (,setup root <path>).');
  const keep = Math.max(1, Number(APP_CONFIG.backup?.authKeep) || AUTH_BACKUP_KEEP);
  const result = await createAuthBackup({ rootDir: ROOT_DIR, dir, keep });
  const dir2 = state.runtimeConfig?.backupAuthDir2?.() || '';
  if (dir2) {
    try { await copyAuthBackup({ file: result.file, dir: dir2, keep }); result.second = { dir: dir2, ok: true }; }
    catch (error) {
      result.second = { dir: dir2, ok: false, error: error.message };
      await logger.error('Second auth backup failed', { dir: dir2, error: error.message });
    }
  }
  ownerState.lastAuthBackup = { name: result.name, size: result.size, at: Date.now(), dir, second: result.second || null };
  await logger.info('Auth backup created', { file: result.file, size: result.size, removed: result.removed.length });
  return result;
}

export async function authBackupStatus() {
  const dir = authBackupDir();
  const items = dir ? await listAuthBackups(dir) : [];
  const last = items.at(-1);
  return { dir: dir || null, count: items.length, last: last ? { name: last.name, size: last.size, at: last.time } : null };
}

// The disks the bot writes to: project, storage root (backups), Important archive.
function dashboardDisks() {
  const entries = [['Project', ROOT_DIR], ['Storage', state.runtimeConfig?.get('storage.root')], ['Important', state.important?.store?.root || IMPORTANT_ROOT]];
  const seen = new Set();
  return entries.filter(([, target]) => target && !seen.has(target) && seen.add(target));
}

// What takes room in the bot's own folders (the dashboard's "Isi penyimpanan").
const storageUsage = createStorageUsage(() => [
  ['Log chat (important)', state.important?.store?.root || IMPORTANT_ROOT],
  ['Pesan tersimpan', path.join(DATA_DIR, 'saved-messages')],
  ['Media task', path.join(DATA_DIR, 'task-media')],
  ['Rekaman telepon', ANTICALL_MEDIA_DIR],
  ['File sementara', TEMP_DIR, { cleanable: true }],
  ['Log bot', LOG_DIR]
]);

// Temp leftovers older than an hour (jobs that crashed); what a running job uses is newer.
export async function cleanTempFiles() {
  const removed = await cleanLeftovers([TEMP_DIR], 60 * 60 * 1000);
  await storageUsage({ force: true });
  return removed;
}

export async function collectDashboardStatus() {
  const now = Date.now();
  const mem = process.memoryUsage();
  const disks = await Promise.all(dashboardDisks().map(async ([label, target]) => {
    const disk = await getDiskInfo(target).catch(() => null);
    return disk ? { label, path: target, size: disk.size, used: disk.used, free: disk.free } : { label, path: target, missing: true };
  }));
  const accounts = [{
    id: 'me',
    name: 'Akun utama',
    phone: (ownUserJid() || '').split('@')[0],
    connected: Boolean(ownerState.connected),
    service: 'owner'
  }, ...(state.workerStore?.list() || []).map((worker) => ({
    id: worker.id,
    name: worker.name || `Worker ${worker.id}`,
    phone: worker.phone || '',
    connected: Boolean(workerRuntimes.get(worker.id)?.connection?.connected),
    status: worker.status,
    service: worker.service || null
  }))];
  const [authBackup, recentErrors] = await Promise.all([
    authBackupStatus().catch(() => null),
    recentLogProblems(20).catch(() => [])
  ]);
  return {
    now,
    bot: { enabled: isBotEnabled(), uptime: process.uptime(), pid: process.pid, node: process.version },
    system: {
      rss: mem.rss, heap: mem.heapUsed, load: os.loadavg(), cpus: os.cpus().length,
      totalMem: os.totalmem(), freeMem: os.freemem(), hostUptime: os.uptime()
    },
    disks,
    storage: await storageUsage().catch(() => []),
    accounts,
    backups: { data: ownerState.lastDataBackup || null, auth: authBackup, authSecond: ownerState.lastAuthBackup?.second || null },
    errors: { pending: ownerState.errorReporter?.items?.length || 0, recent: recentErrors },
    tools: Object.fromEntries(Object.entries(ownerState.tools || {}).map(([key, value]) => [key, Boolean(value)]))
  };
}

// Newest warn/error lines of today's log (JSON lines written by src/logger.js).
async function recentLogProblems(limit) {
  const files = (await fs.readdir(LOG_DIR).catch(() => [])).filter((name) => /^bot-\d{4}-\d{2}-\d{2}\.log$/.test(name)).sort();
  const latest = files.at(-1);
  if (!latest) return [];
  const text = await fs.readFile(path.join(LOG_DIR, latest), 'utf8');
  const problems = [];
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0 && problems.length < limit; index -= 1) {
    if (!lines[index].includes('"level":"error"') && !lines[index].includes('"level":"warn"')) continue;
    try {
      const entry = JSON.parse(lines[index]);
      problems.push({ time: entry.time, level: entry.level, message: entry.message, detail: String(entry.meta?.error || '').slice(0, 300) });
    } catch { /* partial line */ }
  }
  return problems;
}
