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
$('backup-data').addEventListener('click', (event) => action('backup-data', event.currentTarget));

function showError(id, message = '') {
  $(id).textContent = message;
  $(id).hidden = !message;
}

// ---------- backup folders ----------
// Loaded once, not with the 10-second refresh, so typing is never overwritten.
function renderBackup(data) {
  const group = $('backup-mode').querySelector('[value="group"]');
  group.textContent = data.group ? `Grup WhatsApp (${data.group})` : 'Grup WhatsApp (belum dipilih, atur dengan ,setup backup)';
  group.disabled = !data.group;
  $('backup-mode').value = data.mode;
  $('backup-path').value = data.path || data.defaultPath;
  $('backup-path').placeholder = data.defaultPath || '/home/…/backup';
  $('backup-auth-dir').value = data.authDir;
  $('backup-auth-dir').placeholder = data.defaultAuthDir || '/home/…/auth-backup';
  $('backup-path-row').hidden = data.mode !== 'local';
}
$('backup-mode').addEventListener('change', () => { $('backup-path-row').hidden = $('backup-mode').value !== 'local'; });
$('backup-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('backup-save').disabled = true;
  showError('backup-error');
  try {
    renderBackup(await api('/api/backup', 'PUT', { mode: $('backup-mode').value, path: $('backup-path').value.trim(), authDir: $('backup-auth-dir').value.trim() }));
    toast('Folder backup disimpan.');
    load();
  } catch (error) {
    if (error.message !== 'unauth') showError('backup-error', error.message);
  } finally {
    $('backup-save').disabled = false;
  }
});

// ---------- bot config ----------
function renderConfig({ items }) {
  const box = $('config-list');
  box.textContent = '';
  items.forEach((item) => {
    const row = el(item.type === 'boolean' && item.editable ? 'label' : 'div', 'set-row');
    const text = el('span', 'row-text');
    text.append(el('strong', '', item.label || item.key));
    row.append(text);
    if (!item.editable) {
      text.append(el('small', '', 'Diubah lewat ,setup di WhatsApp.'));
      row.append(el('span', 'row-value', item.value));
      box.append(row);
      return;
    }
    const persist = async (value) => {
      try { await api('/api/config', 'PUT', { key: item.key, value }); toast(`${item.label || item.key} disimpan.`); }
      catch (error) { if (error.message !== 'unauth') toast(error.message); }
    };
    // A switch saves on change like the other switches on this page; values need an explicit save.
    if (item.type === 'boolean') {
      const input = el('input', 'toggle');
      input.type = 'checkbox';
      input.checked = item.value === 'true';
      input.addEventListener('change', () => persist(input.checked ? 'true' : 'false'));
      row.append(input);
      box.append(row);
      return;
    }
    const wrap = el('span', 'row-control');
    const input = el('input', item.type === 'time' ? 'field' : 'field num');
    input.type = item.type === 'time' ? 'time' : 'number';
    if (input.type === 'number') { input.step = 'any'; input.min = '0'; }
    input.value = item.value;
    input.setAttribute('aria-label', item.label || item.key);
    const save = el('button', 'btn ghost sm', 'Simpan');
    save.type = 'button';
    save.addEventListener('click', () => persist(input.value));
    wrap.append(input, save);
    row.append(wrap);
    box.append(row);
  });
}

// ---------- webhooks ----------
const VPN_NAMES = { tailscale: 'Tailscale', netbird: 'NetBird' };
let senders = [];
let editing = null; // the webhook being edited, or null for a new one

// navigator.clipboard needs HTTPS; the Web UI is often opened over plain http on the VPN.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const box = el('textarea', 'sr-only');
    box.value = text;
    document.body.append(box);
    box.select();
    const copied = document.execCommand('copy');
    box.remove();
    if (!copied) { toast('Tidak bisa menyalin otomatis. Pilih link lalu salin manual.'); return; }
  }
  toast('Link disalin.');
}

function hookButton(label, className, onClick) {
  const button = el('button', `btn ${className} sm`, label);
  button.type = 'button';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await onClick(); }
    catch (error) { if (error.message !== 'unauth') toast(`Gagal: ${error.message}`); }
    finally { button.disabled = false; }
  });
  return button;
}

function renderWebhooks(data) {
  senders = data.senders;
  $('hook-count').textContent = data.hooks.length ? String(data.hooks.length) : '';
  if (!data.hooks.length) {
    $('hook-list').replaceChildren(el('p', 'empty-note', 'Belum ada webhook.'));
    return;
  }
  $('hook-list').replaceChildren(...data.hooks.map((hook) => {
    const path = `/api/webhooks/${hook.id}`;
    const box = el('article', 'hook');
    const head = el('div', 'hook-head');
    const text = el('div', 'row-text');
    const sender = senders.find((item) => item.id === hook.sender);
    const target = hook.target === 'me' ? 'Saya (akun utama)' : hook.targetName || hook.target;
    text.append(el('strong', '', hook.name), el('small', '', `${sender?.name || 'Akun pengirim sudah dihapus'} → ${target}`));
    const toggle = el('input', 'toggle');
    toggle.type = 'checkbox';
    toggle.checked = hook.enabled;
    toggle.setAttribute('aria-label', `Aktifkan webhook ${hook.name}`);
    toggle.addEventListener('change', async () => {
      toggle.disabled = true;
      try { renderWebhooks(await api(path, 'PUT', { enabled: toggle.checked })); }
      catch (error) { toggle.checked = hook.enabled; toggle.disabled = false; if (error.message !== 'unauth') toast(`Gagal: ${error.message}`); }
    });
    head.append(text);
    if (hook.enabled && !sender?.online) head.append(el('span', 'pill bad', 'Pengirim offline'));
    head.append(toggle);
    box.append(head);
    for (const { kind, url } of hook.urls) {
      const row = el('div', 'hook-link');
      const code = el('code', '', url);
      code.title = url;
      row.append(el('small', '', VPN_NAMES[kind] || kind), code, hookButton('Salin', 'ghost', () => copyText(url)));
      box.append(row);
    }
    if (hook.enabled && !hook.urls.length) box.append(el('p', 'empty-note', 'Link muncul setelah Tailscale atau NetBird di server tersambung.'));
    const actions = el('div', 'hook-actions');
    if (hook.enabled) actions.append(hookButton('Kirim tes', 'ghost', async () => { await api(`${path}/test`, 'POST', {}); toast('Pesan tes terkirim.'); }));
    actions.append(
      hookButton('Ubah', 'ghost', () => openHookForm(hook)),
      hookButton('Buat ulang link', 'ghost', async () => {
        if (!window.confirm(`Buat ulang link "${hook.name}"? Link lama langsung berhenti berfungsi.`)) return;
        renderWebhooks(await api(`${path}/regenerate`, 'POST', {}));
        toast('Link baru dibuat.');
      }),
      hookButton('Hapus', 'danger-ghost', async () => {
        if (!window.confirm(`Hapus webhook "${hook.name}"? Link-nya langsung berhenti berfungsi.`)) return;
        renderWebhooks(await api(path, 'DELETE'));
        if (editing?.id === hook.id) closeHookForm();
        toast('Webhook dihapus.');
      })
    );
    box.append(actions);
    return box;
  }));
}

let groupRequest = 0;
async function loadHookGroups() {
  const kind = $('hook-target-kind').value;
  $('hook-phone-row').hidden = kind !== 'phone';
  $('hook-group-row').hidden = kind !== 'group';
  const request = ++groupRequest;
  if (kind !== 'group') return;
  const select = $('hook-group');
  select.replaceChildren(new Option('Memuat grup…', ''));
  showError('hook-error');
  try {
    const { groups } = await api(`/api/webhooks/groups?sender=${encodeURIComponent($('hook-sender').value)}`);
    if (request !== groupRequest) return;
    select.replaceChildren(new Option(groups.length ? 'Pilih grup' : 'Akun ini tidak punya grup', ''), ...groups.map((group) => new Option(group.name, group.id)));
    if (groups.some((group) => group.id === editing?.target)) select.value = editing.target;
  } catch (error) {
    if (request !== groupRequest || error.message === 'unauth') return;
    select.replaceChildren(new Option('Grup tidak bisa dimuat', ''));
    showError('hook-error', error.message);
  }
}

function openHookForm(hook = null) {
  editing = hook;
  showError('hook-error');
  $('hook-name').value = hook?.name || '';
  $('hook-sender').replaceChildren(...senders.map((item) => new Option(`${item.name}${item.online ? '' : ' · offline'}`, item.id)));
  $('hook-sender').value = hook?.sender || 'second';
  const target = hook?.target || 'me';
  $('hook-target-kind').value = target === 'me' ? 'me' : target.endsWith('@g.us') ? 'group' : 'phone';
  $('hook-phone').value = $('hook-target-kind').value === 'phone' ? hook.targetName || '' : '';
  $('hook-form').hidden = false;
  $('hook-add').hidden = true;
  loadHookGroups();
  $('hook-name').focus();
}

function closeHookForm() {
  editing = null;
  $('hook-form').hidden = true;
  $('hook-add').hidden = false;
}

$('hook-add').addEventListener('click', () => openHookForm());
$('hook-cancel').addEventListener('click', closeHookForm);
$('hook-sender').addEventListener('change', loadHookGroups);
$('hook-target-kind').addEventListener('change', loadHookGroups);
$('hook-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const kind = $('hook-target-kind').value;
  // An untouched number keeps the stored chat as it is.
  const phone = $('hook-phone').value.trim();
  const target = kind === 'me' ? 'me' : kind === 'group' ? $('hook-group').value : phone && phone === editing?.targetName ? editing.target : phone;
  if (!target) { showError('hook-error', kind === 'group' ? 'Pilih grup tujuan.' : 'Isi nomor tujuan.'); return; }
  $('hook-save').disabled = true;
  showError('hook-error');
  try {
    const body = { name: $('hook-name').value.trim(), sender: $('hook-sender').value, target };
    renderWebhooks(editing ? await api(`/api/webhooks/${editing.id}`, 'PUT', body) : await api('/api/webhooks', 'POST', body));
    toast(editing ? 'Webhook disimpan.' : 'Webhook dibuat.');
    closeHookForm();
  } catch (error) {
    if (error.message !== 'unauth') showError('hook-error', error.message);
  } finally {
    $('hook-save').disabled = false;
  }
});

async function loadForms() {
  try {
    const [backup, hooks, config] = await Promise.all([api('/api/backup'), api('/api/webhooks'), api('/api/config')]);
    renderBackup(backup);
    renderWebhooks(hooks);
    renderConfig(config);
  } catch (error) {
    if (error.message !== 'unauth') toast(`Pengaturan tidak bisa dimuat: ${error.message}`);
  }
}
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
    loadForms();
  } catch {
    $('login-error').textContent = 'Tidak bisa terhubung ke server.';
  }
});

load();
loadForms();
