import { $, ICONS, accountInitials, api, bindLogin, button, confirmDialog, el, formatBytes, icon, onUnauthorized, showPanel, toast } from './ui.js';

const REFRESH_MS = 10_000;
const fmtTime = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });
const fmtClock = new Intl.DateTimeFormat('id-ID', { timeStyle: 'medium', timeZone: 'Asia/Jakarta' });
let current = null;
let timer = null;

onUnauthorized(() => { clearTimeout(timer); showPanel(false); });
const fail = (error) => { if (!error.unauth) toast(`Gagal: ${error.message}`, { error: true }); };

function duration(seconds) {
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [d && `${d} hari`, h && `${h} jam`, `${m} mnt`].filter(Boolean).join(' ');
}

function fmtWhen(ts) {
  return ts ? fmtTime.format(new Date(ts)) : 'belum ada';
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

function meter(label, detail, percent, sub, plain = false) {
  const row = el('div', 'meter');
  const head = el('div', 'meter-head');
  head.append(el('strong', '', label), el('span', '', detail));
  const track = el('div', 'meter-track');
  track.setAttribute('role', 'meter');
  track.setAttribute('aria-label', label);
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', String(percent));
  const fill = el('span', plain ? '' : percent >= 90 ? 'bad' : percent >= 80 ? 'warn' : '');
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
    if (percent >= 90) issues.push(['bad', `Disk ${disk.label} ${percent}% penuh, sisa ${formatBytes(disk.free)}.`]);
    else if (percent >= 80) issues.push(['warn', `Disk ${disk.label} ${percent}% penuh.`]);
  }
  const storage = data.storage || [];
  const biggest = Math.max(1, ...storage.map((item) => item.bytes));
  $('storage').replaceChildren(...storage.map((item) => meter(item.label, `${formatBytes(item.bytes)} · ${item.files} file`, Math.round((item.bytes / biggest) * 100), item.path, true)));
  $('clean-temp').hidden = !storage.some((item) => item.cleanable);

  const auth = data.backups.auth;
  if (!auth?.last) issues.push(['warn', 'Belum ada backup sesi WhatsApp. Tekan Backup sesi sekarang.']);
  else if (data.now - auth.last.at > 36 * HOUR) issues.push(['warn', `Backup sesi terakhir ${fmtWhen(auth.last.at)}, lebih dari sehari lalu.`]);
  const errors = data.errors.recent.filter((item) => item.level === 'error' && data.now - Date.parse(item.time) < HOUR).length;
  if (errors) issues.push(['warn', `${errors} error di log dalam satu jam terakhir. Lihat daftar di bawah.`]);
  const rank = { bad: 0, warn: 1 };
  return issues.sort((a, b) => rank[a[0]] - rank[b[0]]);
}

function renderVerdict(data) {
  const all = findIssues(data);
  const hidden = dismissed();
  for (const text of [...hidden]) if (!all.some(([, issue]) => issue === text)) hidden.delete(text);
  saveDismissed(hidden);
  const issues = all.filter(([, text]) => !hidden.has(text));
  const tone = issues.some(([level]) => level === 'bad') ? 'bad' : issues.length ? 'warn' : 'ok';
  $('verdict').className = `verdict ${tone}`;
  $('verdict-icon').replaceChildren(icon({ ok: ICONS.check, warn: ICONS.warn, bad: ICONS.close }[tone]));
  const muted = all.length - issues.length;
  $('verdict-title').textContent = issues.length ? `${issues.length} hal perlu dicek` : 'Semua berjalan normal';
  const online = data.accounts.filter((account) => account.connected).length;
  $('verdict-sub').textContent = `${data.bot.enabled ? 'Bot aktif' : 'Bot di-pause'} ${duration(data.bot.uptime)} · ${online}/${data.accounts.length} akun terhubung${muted ? ` · ${muted} disembunyikan` : ''}`;
  $('verdict-issues').replaceChildren(...issues.map(([level, text]) => {
    const li = el('li', level);
    const close = el('button', 'verdict-x');
    close.type = 'button';
    close.title = 'Sembunyikan peringatan ini';
    close.setAttribute('aria-label', `Sembunyikan: ${text}`);
    close.append(icon(ICONS.close));
    close.addEventListener('click', () => dismissWarning(text));
    li.append(el('span', '', text), close);
    return li;
  }));
  const hide = $('verdict-hide');
  hide.hidden = issues.length < 2;
  hide.replaceChildren(icon(ICONS.close));
}
$('verdict-hide').addEventListener('click', () => {
  if (!current) return;
  const set = dismissed();
  for (const [, text] of findIssues(current)) set.add(text);
  saveDismissed(set);
  renderVerdict(current);
});

function render(data) {
  current = data;
  $('updated').textContent = `Diperbarui ${fmtClock.format(new Date(data.now))}`;
  renderVerdict(data);

  const initials = accountInitials(data.accounts.map((account) => account.name));
  $('accounts').replaceChildren(...data.accounts.map((account, index) => {
    const li = el('li', `account ${account.connected ? 'online' : 'offline'}`);
    const text = el('span', 'row-text');
    text.append(el('strong', '', account.name), el('small', '', [account.phone ? `+${account.phone}` : '', account.id === 'me' ? 'akun utama' : `worker ${account.id}, ${account.service || 'tanpa layanan'}`].filter(Boolean).join(', ')));
    li.append(el('span', 'avatar-sm', initials[index]), text, el('span', `pill ${account.connected ? 'ok' : 'bad'}`, account.connected ? 'Online' : 'Offline'));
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
    meter('RAM server', `${formatBytes(usedMem)} dari ${formatBytes(data.system.totalMem)}`, Math.round((usedMem / data.system.totalMem) * 100), `Bot memakai ${formatBytes(data.system.rss)}`),
    meter('Beban CPU', `${Math.round(load * 100)}%`, Math.min(100, Math.round(load * 100)), `Rata-rata 1, 5, 15 menit: ${data.system.load.map((n) => n.toFixed(2)).join(', ')} di ${data.system.cpus} CPU`),
    (() => { const row = el('dl', 'kv'); const inner = el('div', 'kv-row'); inner.append(el('dt', '', 'Server menyala'), el('dd', '', duration(data.system.hostUptime))); row.append(inner); return row; })()
  );

  $('disks').replaceChildren(...data.disks.map((disk) => {
    if (disk.missing) return meter(disk.label, 'tidak terbaca', 0, disk.path);
    return meter(disk.label, `sisa ${formatBytes(disk.free)} dari ${formatBytes(disk.size)}`, Math.round((disk.used / disk.size) * 100), disk.path);
  }));

  const auth = data.backups.auth;
  kv('backups', [
    ['Backup data', data.backups.data ? `${fmtWhen(data.backups.data.at)}, ${data.backups.data.files.length} file` : 'belum sejak bot menyala'],
    ['Backup sesi', auth?.last ? `${fmtWhen(auth.last.at)}, ${formatBytes(auth.last.size)}` : 'belum ada', auth?.last ? '' : 'warn'],
    ['Salinan sesi', auth ? `${auth.count} arsip` : '-'],
    ['Folder', auth?.dir || 'belum diset'],
    ...secondRow('Salinan kedua (data)', data.backups.data?.second),
    ...secondRow('Salinan kedua (sesi)', data.backups.authSecond)
  ]);

  $('tools').replaceChildren(...Object.entries(data.tools).map(([name, ok]) => {
    const chip = el('li', `chip ${ok ? 'ok' : 'off'}`);
    chip.append(icon(ok ? ICONS.check : ICONS.close), document.createTextNode(name));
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
    showPanel(true);
  } catch (error) {
    if (error.unauth) return;
    $('updated').textContent = `Gagal memuat: ${error.message}`;
    if (!current) {
      $('verdict').className = 'verdict bad';
      $('verdict-title').textContent = 'Server bot tidak menjawab';
      $('verdict-sub').textContent = 'Coba lagi beberapa detik lagi. Kalau tetap gagal, cek service irobot-wa di server.';
    }
    showPanel(true);
  }
  timer = setTimeout(load, REFRESH_MS);
}

function secondRow(label, second) {
  if (!second) return [];
  return [[label, second.ok ? second.dir : `GAGAL: ${second.error}`, second.ok ? '' : 'bad']];
}

async function action(name, control) {
  control.disabled = true;
  try {
    const result = await api('/api/status/action', { method: 'POST', body: { action: name } });
    toast(result.message || 'Selesai.');
    await load();
  } catch (error) {
    fail(error);
  } finally {
    control.disabled = false;
  }
}

$('toggle-bot').addEventListener('click', async () => {
  const pausing = current?.bot.enabled;
  if (pausing && !await confirmDialog({ title: 'Pause bot?', text: 'Command dan otomatisasi berhenti sampai dilanjutkan.', action: 'Pause bot' })) return;
  action(pausing ? 'pause' : 'resume', $('toggle-bot'));
});
$('refresh').addEventListener('click', () => load());
$('clean-temp').addEventListener('click', (event) => action('clean-temp', event.currentTarget));
$('backup-auth').addEventListener('click', (event) => action('backup-auth', event.currentTarget));
$('backup-data').addEventListener('click', (event) => action('backup-data', event.currentTarget));

function showError(id, message = '') {
  $(id).textContent = message;
  $(id).hidden = !message;
}

// ---------- backup folders ----------
// Loaded once, not with the 10-second refresh, so typing is never overwritten.
function folderCheck(id, check) {
  const note = $(id);
  const missing = check?.folders.filter((folder) => !folder.exists).map((folder) => `${folder.name}/`) || [];
  note.hidden = !check;
  if (!check) return;
  note.className = `field-hint ${missing.length ? 'warn' : 'ok'}`;
  note.textContent = missing.length === check.folders.length
    ? `Folder belum ada: ${missing.join(' dan ')} akan dibuat saat disimpan.`
    : missing.length ? `Sudah ada dan dipakai: ${check.folders.filter((folder) => folder.exists).map((folder) => `${folder.name}/`).join(', ')}. Akan dibuat: ${missing.join(', ')}.`
      : 'Folder backup/ dan auth-backup/ sudah ada, dipakai apa adanya.';
}
function renderBackup(data) {
  const group = $('backup-mode').querySelector('[value="group"]');
  group.textContent = data.group ? `Grup WhatsApp (${data.group})` : 'Grup WhatsApp (belum dipilih, atur dengan ,setup backup)';
  group.disabled = !data.group;
  $('backup-mode').value = data.mode;
  $('backup-root').value = data.root || '';
  $('backup-root2').value = data.root2 || '';
  folderCheck('backup-check', data.check);
  folderCheck('backup-check2', data.check2);
  const legacy = $('backup-legacy');
  legacy.hidden = !data.legacy?.length;
  legacy.textContent = data.legacy?.length ? `Masih memakai folder lama: ${data.legacy.join(', ')}. Isi folder backup di atas untuk menggantinya.` : '';
  $('backup-root').labels[0].querySelector('small').textContent = data.mode === 'group'
    ? 'Dipakai untuk arsip sesi WhatsApp (data dikirim ke grup). Sama: backup/ dan auth-backup/ dipakai kalau sudah ada, kalau belum dibuat.'
    : 'Satu path induk. Di dalamnya dipakai backup/ (data) dan auth-backup/ (sesi WhatsApp): kalau sudah ada dipakai, kalau belum dibuat.';
}
$('backup-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('backup-save').disabled = true;
  showError('backup-error');
  try {
    renderBackup(await api('/api/backup', {
      method: 'PUT',
      body: { mode: $('backup-mode').value, root: $('backup-root').value.trim(), root2: $('backup-root2').value.trim() }
    }));
    toast('Folder backup disimpan.');
    load();
  } catch (error) {
    if (!error.unauth) showError('backup-error', error.message);
  } finally {
    $('backup-save').disabled = false;
  }
});

// ---------- dismissible warnings ----------
// A dismissed warning stays hidden by its exact text, so it comes back when the text changes
// (a different disk percentage, another account). Entries for warnings that are gone are dropped.
const DISMISS_KEY = 'iw-dismissed-warnings';
const dismissed = () => { try { return new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]')); } catch { return new Set(); } };
function saveDismissed(set) { localStorage.setItem(DISMISS_KEY, JSON.stringify([...set].slice(-100))); }
function dismissWarning(text) { const set = dismissed(); set.add(text); saveDismissed(set); if (current) renderVerdict(current); }

// ---------- bot config ----------
function renderConfig({ items }) {
  const box = $('config-list');
  box.textContent = '';
  items.forEach((item) => {
    const row = el(item.type === 'boolean' && item.editable ? 'label' : 'div', 'set-row');
    const text = el('span', 'row-text');
    text.append(el('strong', '', item.label || item.key));
    row.append(text);
    // Lowering this one can delete stickers, so it is only changed where that is confirmed.
    if (item.key === 'stickers.maxPerAccount') {
      const link = el('a', 'set-row link-row');
      link.href = '/stickers';
      text.append(el('small', '', 'Diubah di halaman Stiker.'));
      link.append(text, el('span', 'row-value', item.value === '-' ? 'Unlimited' : item.value), el('span', 'chevron', '›'));
      box.append(link);
      return;
    }
    if (!item.editable) {
      text.append(el('small', '', 'Diubah lewat ,setup di WhatsApp.'));
      row.append(el('span', 'row-value', item.value));
      box.append(row);
      return;
    }
    const persist = async (value) => {
      try { await api('/api/config', { method: 'PUT', body: { key: item.key, value } }); toast(`${item.label || item.key} disimpan.`); }
      catch (error) { fail(error); }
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
    const save = button('Simpan', 'btn ghost sm', () => persist(input.value));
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
    if (!copied) { toast('Tidak bisa menyalin otomatis. Pilih link lalu salin manual.', { error: true }); return; }
  }
  toast('Link disalin.');
}

function hookButton(label, className, onClick) {
  const node = button(label, `btn ${className} sm`, async () => {
    node.disabled = true;
    try { await onClick(); }
    catch (error) { fail(error); }
    finally { node.disabled = false; }
  });
  return node;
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
      try { renderWebhooks(await api(path, { method: 'PUT', body: { enabled: toggle.checked } })); }
      catch (error) { toggle.checked = hook.enabled; toggle.disabled = false; fail(error); }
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
    if (hook.enabled) actions.append(hookButton('Kirim tes', 'ghost', async () => { await api(`${path}/test`, { method: 'POST', body: {} }); toast('Pesan tes terkirim.'); }));
    actions.append(
      hookButton('Ubah', 'ghost', () => openHookForm(hook)),
      hookButton('Buat ulang link', 'ghost', async () => {
        if (!await confirmDialog({ title: `Buat ulang link "${hook.name}"?`, text: 'Link lama langsung berhenti berfungsi.', action: 'Buat ulang', danger: true })) return;
        renderWebhooks(await api(`${path}/regenerate`, { method: 'POST', body: {} }));
        toast('Link baru dibuat.');
      }),
      hookButton('Hapus', 'danger-ghost', async () => {
        if (!await confirmDialog({ title: `Hapus webhook "${hook.name}"?`, text: 'Link-nya langsung berhenti berfungsi.', action: 'Hapus', danger: true })) return;
        renderWebhooks(await api(path, { method: 'DELETE' }));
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
    if (request !== groupRequest || error.unauth) return;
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
  if (!hook && !$('hook-sender').value) $('hook-sender').selectedIndex = 0;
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
    renderWebhooks(editing ? await api(`/api/webhooks/${editing.id}`, { method: 'PUT', body }) : await api('/api/webhooks', { method: 'POST', body }));
    toast(editing ? 'Webhook disimpan.' : 'Webhook dibuat.');
    closeHookForm();
  } catch (error) {
    if (!error.unauth) showError('hook-error', error.message);
  } finally {
    $('hook-save').disabled = false;
  }
});

// ---------- AI models (Claude + Ollama connections) ----------
function renderAi(data) {
  $('ai-count').textContent = data.connections.length ? String(data.connections.length) : '';
  const select = $('ai-default');
  select.replaceChildren(
    ...data.claude.map((model) => new Option(model.name, model.id)),
    ...data.connections.flatMap((item) => item.models.filter((model) => model.enabled).map((model) => new Option(`${model.name} (${item.name})`, model.id)))
  );
  select.value = data.defaultModel;
  if (!data.connections.length) { $('ai-list').replaceChildren(el('p', 'empty-note', 'Belum ada koneksi Ollama. Hanya model Claude yang tersedia.')); return; }
  $('ai-list').replaceChildren(...data.connections.map((item) => {
    const box = el('div', 'service-row');
    const title = el('span', 'row-text');
    title.append(el('strong', '', item.name), el('small', '', `${item.baseUrl}${item.hasKey ? ' · pakai API key' : ''}`));
    const actions = el('div', 'row-actions');
    actions.append(
      hookButton('Tes & muat model', 'ghost', async () => {
        const result = await api(`/api/ai-providers/${item.id}/refresh`, { method: 'POST', body: {} });
        renderAi(result);
        toast(result.message);
      }),
      hookButton('Hapus', 'ghost danger', async () => {
        if (!await confirmDialog({ title: `Hapus koneksi ${item.name}?`, text: 'Model dari koneksi ini hilang dari pilihan asisten.', action: 'Hapus', danger: true })) return;
        renderAi(await api(`/api/ai-providers/${item.id}`, { method: 'DELETE' }));
      })
    );
    box.append(title, actions);
    const models = el('div', 'ai-models');
    for (const model of item.models) {
      const label = el('label', 'ai-model');
      const toggle = el('input');
      toggle.type = 'checkbox';
      toggle.className = 'toggle';
      toggle.checked = model.enabled;
      toggle.addEventListener('change', async () => {
        toggle.disabled = true;
        try { renderAi(await api(`/api/ai-providers/${item.id}/models`, { method: 'PUT', body: { name: model.name, enabled: toggle.checked } })); }
        catch (error) { toggle.checked = !toggle.checked; fail(error); }
        finally { toggle.disabled = false; }
      });
      label.append(toggle, el('span', '', model.name), ...(model.vision ? [el('small', 'ai-vision', 'gambar')] : []));
      models.append(label);
    }
    if (!item.models.length) models.append(el('p', 'empty-note', 'Belum ada model. Tekan "Tes & muat model" atau tambah nama model.'));
    const add = el('input', 'field');
    add.placeholder = 'Tambah nama model, mis. llava:13b (Enter)';
    add.maxLength = 120;
    add.addEventListener('keydown', async (event) => {
      if (event.key !== 'Enter' || !add.value.trim()) return;
      event.preventDefault();
      try { renderAi(await api(`/api/ai-providers/${item.id}/models`, { method: 'POST', body: { name: add.value.trim() } })); }
      catch (error) { fail(error); }
    });
    const wrap = el('div', 'rows pad');
    wrap.append(models, add);
    const row = el('div');
    row.append(box, wrap);
    return row;
  }));
}

$('ai-default').addEventListener('change', async () => {
  try { renderAi(await api('/api/ai-providers/default', { method: 'PUT', body: { model: $('ai-default').value } })); toast('Model bawaan disimpan.'); }
  catch (error) { fail(error); load(); }
});
$('ai-add').addEventListener('click', () => {
  showError('ai-error');
  $('ai-form').hidden = false;
  $('ai-add').hidden = true;
  $('ai-name').focus();
});
$('ai-cancel').addEventListener('click', () => { $('ai-form').hidden = true; $('ai-add').hidden = false; $('ai-check-result').hidden = true; });
// Optional: test the address and key before saving anything. "Hubungkan" also works without it.
$('ai-check').addEventListener('click', async () => {
  const button = $('ai-check');
  const result = $('ai-check-result');
  button.disabled = true;
  showError('ai-error');
  result.hidden = false;
  result.textContent = 'Memeriksa koneksi…';
  try {
    const data = await api('/api/ai-providers/check', { method: 'POST', body: { baseUrl: $('ai-url').value.trim(), apiKey: $('ai-key').value.trim() } });
    const list = data.models.length ? `: ${data.models.join(', ')}${data.count > data.models.length ? ', …' : ''}` : '';
    result.textContent = `✓ Terhubung. ${data.count} model ditemukan${list}.`;
  } catch (error) {
    result.hidden = true;
    if (!error.unauth) showError('ai-error', error.message);
  } finally {
    button.disabled = false;
  }
});
$('ai-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('ai-save').disabled = true;
  showError('ai-error');
  try {
    const result = await api('/api/ai-providers', { method: 'POST', body: { name: $('ai-name').value.trim(), baseUrl: $('ai-url').value.trim(), apiKey: $('ai-key').value.trim() } });
    renderAi(result);
    toast(result.warning ? `Koneksi disimpan, tapi: ${result.warning}` : 'Terhubung ke Ollama.', { error: Boolean(result.warning) });
    $('ai-form').reset();
    $('ai-check-result').hidden = true;
    $('ai-form').hidden = true;
    $('ai-add').hidden = false;
  } catch (error) {
    if (!error.unauth) showError('ai-error', error.message);
  } finally {
    $('ai-save').disabled = false;
  }
});

async function loadForms() {
  try {
    const [backup, hooks, config, ai] = await Promise.all([api('/api/backup'), api('/api/webhooks'), api('/api/config'), api('/api/ai-providers')]);
    renderBackup(backup);
    renderWebhooks(hooks);
    renderConfig(config);
    renderAi(ai);
  } catch (error) {
    if (!error.unauth) toast(`Pengaturan tidak bisa dimuat: ${error.message}`, { error: true });
  }
}
$('restart-bot').addEventListener('click', async () => {
  const control = $('restart-bot');
  if (!await confirmDialog({ title: 'Restart bot sekarang?', text: 'Bot berhenti beberapa detik, lalu menyala lagi sendiri.', action: 'Restart bot', danger: true })) return;
  control.disabled = true;
  try {
    await api('/api/control/restart', { method: 'POST', body: {} });
    toast('Bot sedang restart…');
    setTimeout(load, 8000);
  } catch (error) {
    fail(error);
  } finally {
    control.disabled = false;
  }
});

bindLogin(async () => { await load(); loadForms(); });
load();
loadForms();
