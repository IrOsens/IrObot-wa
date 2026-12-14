'use strict';
const HEADERS = { 'x-requested-with': 'iw', 'content-type': 'application/json' };
const REFRESH_MS = 10_000;
const $ = (id) => document.getElementById(id);
const fmtTime = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });
const fmtClock = new Intl.DateTimeFormat('id-ID', { timeStyle: 'medium', timeZone: 'Asia/Jakarta' });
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

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};
const ICONS = {
  ok: '<path d="M20 6 9 17l-5-5"/>',
  warn: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
  bad: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>'
};
function icon(paths) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = paths;
  return svg;
}

function kv(id, rows) {
  const box = $(id);
  box.textContent = '';
  for (const [label, value, tone] of rows) {
    const row = el('div', 'kv-row');
    const dd = el('dd', tone ? `tone-${tone}` : '', value);
    row.append(el('dt', '', label), dd);
    box.append(row);
  }
}

function meter(label, detail, percent, sub) {
  const row = el('div', 'meter');
  const head = el('div', 'meter-head');
  head.append(el('strong', '', label), el('span', '', detail));
  const track = el('div', 'meter-track');
  track.setAttribute('role', 'meter');
  track.setAttribute('aria-label', label);
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', String(percent));
  const fill = el('span', percent >= 90 ? 'bad' : percent >= 80 ? 'warn' : '');
  fill.style.width = `${Math.max(2, percent)}%`;
  track.append(fill);
  row.append(head, track);
  if (sub) row.append(el('small', '', sub));
  return row;
}

const HOUR = 3_600_000;

// What needs attention, worst first. The band at the top says it in one sentence.
function findIssues(data) {
  const issues = [];
  if (!data.bot.enabled) issues.push(['warn', 'Bot sedang di-pause. Command dan otomatisasi berhenti.']);
  for (const account of data.accounts) {
    if (!account.connected) issues.push([account.id === 'me' ? 'bad' : 'warn', `${account.name} tidak terhubung ke WhatsApp.`]);
  }
  for (const disk of data.disks) {
    if (disk.missing) { issues.push(['warn', `Disk ${disk.label} tidak terbaca.`]); continue; }
    const percent = Math.round((disk.used / disk.size) * 100);
    if (percent >= 90) issues.push(['bad', `Disk ${disk.label} ${percent}% penuh, sisa ${bytes(disk.free)}.`]);
    else if (percent >= 80) issues.push(['warn', `Disk ${disk.label} ${percent}% penuh.`]);
  }
  const auth = data.backups.auth;
  if (!auth?.last) issues.push(['warn', 'Belum ada backup sesi WhatsApp. Tekan Backup sesi sekarang.']);
  else if (data.now - auth.last.at > 36 * HOUR) issues.push(['warn', `Backup sesi terakhir ${fmtWhen(auth.last.at)}, lebih dari sehari lalu.`]);
  if (data.ai.ollamaHost && !data.ai.ollamaUp) issues.push(['warn', 'Ollama di PC utama tidak terjangkau, jadi ,ai tidak bisa menjawab.']);
  const errors = data.errors.recent.filter((item) => item.level === 'error' && data.now - Date.parse(item.time) < HOUR).length;
  if (errors) issues.push(['warn', `${errors} error di log dalam satu jam terakhir. Lihat daftar di bawah.`]);
  const rank = { bad: 0, warn: 1 };
  return issues.sort((a, b) => rank[a[0]] - rank[b[0]]);
}

function renderVerdict(data) {
  const issues = findIssues(data);
  const tone = issues.some(([level]) => level === 'bad') ? 'bad' : issues.length ? 'warn' : 'ok';
  $('verdict').className = `verdict tone-${tone}`;
  $('verdict-icon').replaceChildren(icon(ICONS[tone]));
  $('verdict-title').textContent = issues.length ? `${issues.length} hal perlu dicek` : 'Semua berjalan normal';
  const online = data.accounts.filter((account) => account.connected).length;
  $('verdict-sub').textContent = `${data.bot.enabled ? 'Bot aktif' : 'Bot di-pause'} ${duration(data.bot.uptime)}, ${online} dari ${data.accounts.length} akun terhubung.`;
  $('verdict-issues').replaceChildren(...issues.map(([level, text]) => el('li', level, text)));
}

function render(data) {
  current = data;
  $('updated').textContent = `Diperbarui ${fmtClock.format(new Date(data.now))}`;
  renderVerdict(data);

  $('accounts').replaceChildren(...data.accounts.map((account) => {
    const li = el('li', `account ${account.connected ? 'online' : 'offline'}`);
    const initials = (account.name || '?').split(/\s+/).map((word) => word[0]).join('').slice(0, 2).toUpperCase();
    const text = el('span', 'row-text');
    text.append(el('strong', '', account.name), el('small', '', [account.phone ? `+${account.phone}` : '', account.id === 'me' ? 'akun utama' : `worker ${account.id}, ${account.service || 'tanpa layanan'}`].filter(Boolean).join(', ')));
    li.append(el('span', 'avatar-sm', initials), text, el('span', `pill ${account.connected ? 'ok' : 'bad'}`, account.connected ? 'Online' : 'Offline'));
    return li;
  }));

  kv('bot', [
    ['Status', data.bot.enabled ? 'Aktif' : 'Di-pause', data.bot.enabled ? 'ok' : 'warn'],
    ['Berjalan', duration(data.bot.uptime)],
    ['Node.js', data.bot.node],
    ['PID', String(data.bot.pid)]
  ]);
  $('toggle-bot').textContent = data.bot.enabled ? 'Pause bot' : 'Lanjutkan bot';

  const usedMem = data.system.totalMem - data.system.freeMem;
  const load = data.system.load[0] / Math.max(1, data.system.cpus);
  $('system').replaceChildren(
    meter('RAM server', `${bytes(usedMem)} dari ${bytes(data.system.totalMem)}`, Math.round((usedMem / data.system.totalMem) * 100), `Bot memakai ${bytes(data.system.rss)}`),
    meter('Beban CPU', `${Math.round(load * 100)}%`, Math.min(100, Math.round(load * 100)), `Rata-rata 1, 5, 15 menit: ${data.system.load.map((n) => n.toFixed(2)).join(', ')} di ${data.system.cpus} CPU`),
    (() => { const row = el('dl', 'kv'); const inner = el('div', 'kv-row'); inner.append(el('dt', '', 'Server menyala'), el('dd', '', duration(data.system.hostUptime))); row.append(inner); return row; })()
  );

  $('disks').replaceChildren(...data.disks.map((disk) => {
    if (disk.missing) return meter(disk.label, 'tidak terbaca', 0, disk.path);
    return meter(disk.label, `sisa ${bytes(disk.free)} dari ${bytes(disk.size)}`, Math.round((disk.used / disk.size) * 100), disk.path);
  }));

  const auth = data.backups.auth;
  kv('backups', [
    ['Backup data', data.backups.data ? `${fmtWhen(data.backups.data.at)}, ${data.backups.data.files.length} file` : 'belum sejak bot menyala'],
    ['Backup sesi', auth?.last ? `${fmtWhen(auth.last.at)}, ${bytes(auth.last.size)}` : 'belum ada', auth?.last ? '' : 'warn'],
    ['Salinan sesi', auth ? `${auth.count} arsip` : '-'],
    ['Folder', auth?.dir || 'belum diset']
  ]);

  kv('ai', [
    ['Balas otomatis', data.ai.afk === null ? 'tidak tersedia' : data.ai.afk ? 'Aktif' : 'Mati', data.ai.afk ? 'ok' : ''],
    ['Ollama', data.ai.ollamaUp ? 'Terhubung' : 'Tidak terjangkau', data.ai.ollamaUp ? 'ok' : 'warn'],
    ['Model', data.ai.ollamaModel || '-'],
    ['Host', data.ai.ollamaHost || '-']
  ]);

  $('tools').replaceChildren(...Object.entries(data.tools).map(([name, ok]) => {
    const chip = el('li', `chip ${ok ? 'ok' : 'off'}`);
    chip.append(icon(ok ? ICONS.ok : '<path d="M18 6 6 18M6 6l12 12"/>'), document.createTextNode(name));
    chip.title = ok ? `${name} terpasang` : `${name} tidak ditemukan`;
    return chip;
  }));

  $('error-count').textContent = data.errors.pending ? `${data.errors.pending} belum terkirim ke grup error` : '';
  const list = $('errors');
  if (!data.errors.recent.length) {
    list.replaceChildren(el('li', 'empty-note', 'Tidak ada error atau peringatan di log hari ini.'));
    return;
  }
  list.replaceChildren(...data.errors.recent.map((item) => {
    const li = el('li', `problem level-${item.level}`);
    const head = el('div', 'problem-head');
    head.append(el('span', `pill ${item.level === 'error' ? 'bad' : 'warn'}`, item.level === 'error' ? 'Error' : 'Peringatan'), el('time', '', fmtWhen(item.time)));
    li.append(head, el('p', '', item.message));
    if (item.detail) li.append(el('small', '', item.detail));
    return li;
  }));
}

async function load() {
  clearTimeout(timer);
  try {
    render(await api('/api/status'));
    showPanel();
  } catch (error) {
    if (error.message === 'unauth') return;
    $('updated').textContent = `Gagal memuat: ${error.message}`;
    if (!current) {
      $('verdict').className = 'verdict tone-bad';
      $('verdict-title').textContent = 'Server bot tidak menjawab';
      $('verdict-sub').textContent = 'Coba lagi beberapa detik lagi. Kalau tetap gagal, cek service irobot-wa di server.';
    }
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
  if (pausing && !window.confirm('Pause bot? Command dan otomatisasi berhenti sampai dilanjutkan.')) return;
  action(pausing ? 'pause' : 'resume', event.currentTarget);
});
$('refresh').addEventListener('click', () => load());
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
