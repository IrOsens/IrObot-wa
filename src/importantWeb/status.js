'use strict';
const HEADERS = { 'x-requested-with': 'iw', 'content-type': 'application/json' };
const REFRESH_MS = 10_000;
const $ = (id) => document.getElementById(id);
const fmtTime = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });
let current = null;
let timer = null;

async function api(path, method = 'GET', body) {
  const res = await fetch(path, { method, headers: HEADERS, credentials: 'same-origin', body: body ? JSON.stringify(body) : undefined });
  if (res.status === 401) { showLogin(); throw new Error('unauth'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

function showLogin() { clearTimeout(timer); $('login').hidden = false; $('panel').hidden = true; }
function showPanel() { $('login').hidden = true; $('panel').hidden = false; }

function toast(message) {
  const box = $('saved');
  box.textContent = message;
  box.hidden = false;
  setTimeout(() => { box.hidden = true; }, 3000);
}

function bytes(value) {
  if (!Number.isFinite(value)) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function duration(seconds) {
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [d && `${d}h`, h && `${h}j`, `${m}m`].filter(Boolean).join(' ');
}

function fmtWhen(ts) {
  return ts ? fmtTime.format(new Date(ts)) : 'belum ada';
}

function kv(id, rows) {
  const box = $(id);
  box.textContent = '';
  for (const [label, value, tone] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    if (tone) dd.className = tone;
    box.append(dt, dd);
  }
}

function render(data) {
  current = data;
  $('updated').textContent = `Diperbarui ${fmtTime.format(new Date(data.now))} · otomatis tiap 10 detik`;
  kv('bot', [
    ['Status', data.bot.enabled ? 'Aktif' : 'Di-pause', data.bot.enabled ? 'ok' : 'warn'],
    ['Uptime', duration(data.bot.uptime)],
    ['Node', data.bot.node],
    ['PID', String(data.bot.pid)]
  ]);
  $('toggle-bot').textContent = data.bot.enabled ? 'Pause bot' : 'Resume bot';

  const usedMem = data.system.totalMem - data.system.freeMem;
  kv('system', [
    ['Memori bot', `${bytes(data.system.rss)} (heap ${bytes(data.system.heap)})`],
    ['RAM server', `${bytes(usedMem)} / ${bytes(data.system.totalMem)}`],
    ['Load', `${data.system.load.map((n) => n.toFixed(2)).join(' · ')} (${data.system.cpus} CPU)`],
    ['Uptime server', duration(data.system.hostUptime)]
  ]);

  const disks = $('disks');
  disks.textContent = '';
  for (const disk of data.disks) {
    const row = document.createElement('div');
    row.className = 'disk';
    const head = document.createElement('div');
    head.className = 'disk-head';
    const name = document.createElement('strong');
    name.textContent = disk.label;
    const info = document.createElement('span');
    info.textContent = disk.missing ? 'tidak terbaca' : `${bytes(disk.used)} / ${bytes(disk.size)} · sisa ${bytes(disk.free)}`;
    head.append(name, info);
    const bar = document.createElement('div');
    bar.className = 'bar';
    const fill = document.createElement('span');
    const percent = disk.missing ? 0 : Math.round((disk.used / disk.size) * 100);
    fill.style.width = `${percent}%`;
    if (percent >= 90) fill.className = 'danger';
    else if (percent >= 75) fill.className = 'warn';
    bar.append(fill);
    const where = document.createElement('small');
    where.className = 'muted';
    where.textContent = disk.path;
    row.append(head, bar, where);
    disks.append(row);
  }

  const auth = data.backups.auth;
  kv('backups', [
    ['Data terakhir', data.backups.data ? `${fmtWhen(data.backups.data.at)} (${data.backups.data.files.length} file)` : 'belum sejak bot nyala'],
    ['Auth terakhir', auth?.last ? `${fmtWhen(auth.last.at)} · ${bytes(auth.last.size)}` : 'belum ada', auth?.last ? '' : 'warn'],
    ['Salinan auth', auth ? `${auth.count} di ${auth.dir || '(folder belum diset)'}` : '-']
  ]);

  kv('ai', [
    ['AFK (Codex)', data.ai.afk === null ? 'tidak tersedia' : data.ai.afk ? 'AKTIF' : 'nonaktif', data.ai.afk ? 'ok' : ''],
    ['Ollama', data.ai.ollamaUp ? 'terhubung' : 'tidak terjangkau', data.ai.ollamaUp ? 'ok' : 'warn'],
    ['Model', data.ai.ollamaModel || '-'],
    ['Host', data.ai.ollamaHost || '-']
  ]);

  const tools = $('tools');
  tools.textContent = '';
  for (const [name, ok] of Object.entries(data.tools)) {
    const chip = document.createElement('span');
    chip.className = `chip ${ok ? 'ok' : 'off'}`;
    chip.textContent = `${ok ? '✓' : '✗'} ${name}`;
    tools.append(chip);
  }

  const accounts = $('accounts');
  accounts.textContent = '';
  for (const account of data.accounts) {
    const card = document.createElement('div');
    card.className = `account ${account.connected ? 'online' : 'offline'}`;
    const title = document.createElement('strong');
    title.textContent = account.name;
    const phone = document.createElement('span');
    phone.textContent = account.phone ? `+${account.phone}` : '-';
    const meta = document.createElement('small');
    meta.textContent = [account.connected ? '● online' : '○ offline', account.service, account.status].filter(Boolean).join(' · ');
    card.append(title, phone, meta);
    accounts.append(card);
  }

  $('error-count').textContent = data.errors.pending ? `(${data.errors.pending} belum terkirim ke grup error)` : '';
  const list = $('errors');
  list.textContent = '';
  if (!data.errors.recent.length) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'Tidak ada error/peringatan di log hari ini.';
    list.append(empty);
  }
  for (const item of data.errors.recent) {
    const li = document.createElement('li');
    li.className = item.level;
    const head = document.createElement('div');
    head.textContent = `${fmtWhen(item.time)} · ${item.level.toUpperCase()} · ${item.message}`;
    li.append(head);
    if (item.detail) {
      const detail = document.createElement('small');
      detail.textContent = item.detail;
      li.append(detail);
    }
    list.append(li);
  }
}

async function load() {
  clearTimeout(timer);
  try {
    render(await api('/api/status'));
    showPanel();
  } catch (error) {
    if (error.message === 'unauth') return;
    $('updated').textContent = `Gagal memuat: ${error.message}`;
    showPanel();
  }
  timer = setTimeout(load, REFRESH_MS);
}

async function action(name, button) {
  button.disabled = true;
  try {
    const result = await api('/api/status/action', 'POST', { action: name });
    toast(result.message || 'Selesai.');
    await load();
  } catch (error) {
    if (error.message !== 'unauth') toast(`Gagal: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

$('toggle-bot').addEventListener('click', (event) => {
  const pausing = current?.bot.enabled;
  if (pausing && !window.confirm('Pause bot? Command dan otomatisasi berhenti sampai di-resume.')) return;
  action(pausing ? 'pause' : 'resume', event.currentTarget);
});
$('backup-auth').addEventListener('click', (event) => action('backup-auth', event.currentTarget));
$('restart-bot').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  if (!window.confirm('Restart bot sekarang?')) return;
  button.disabled = true;
  try {
    await api('/api/control/restart', 'POST', {});
    toast('Bot sedang restart…');
    setTimeout(load, 8000);
  } catch (error) {
    if (error.message !== 'unauth') toast(`Gagal: ${error.message}`);
  } finally {
    button.disabled = false;
  }
});

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  try {
    const res = await fetch('/api/login', { method: 'POST', headers: HEADERS, credentials: 'same-origin', body: JSON.stringify({ key: $('login-key').value }) });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      $('login-error').textContent = data.error || 'Gagal masuk.';
      return;
    }
    await load();
  } catch {
    $('login-error').textContent = 'Tidak bisa terhubung ke server.';
  }
});

load();
