const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};
// Line icon (24×24, stroked) from constant path markup.
const icon = (paths) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = paths;
  return svg;
};

const state = {
  workers: [],
  workerId: null,
  chats: [],
  contacts: {},
  chatJid: null,
  messages: [],
  hasMore: false,
  loadingOlder: null,
  olderError: false,
  hasNewer: false,
  loadingNewer: null,
  newerError: false,
  lastUserScroll: 0,
  search: '',
  archiveView: false,
  events: null,
  chatLoad: 0,
  chatListLoad: 0,
  history: false,
  replyTo: null,
  file: null,
  sending: false,
  stickers: null,
  stickerTab: null,
  stickersStale: true
};

const TZ = 'Asia/Jakarta';
const fmtTime = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const fmtDay = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ });
const fmtShort = new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: TZ });
const dayKey = (ts) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(ts));

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: { 'X-Requested-With': 'iw', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
  });
  if (response.status === 401 && !path.endsWith('/login') && !options.signal?.aborted) {
    showLogin();
    throw new Error('Belum login');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

// ---------- names, avatars ----------
const numberOf = (jid) => String(jid || '').split('@')[0].split(':')[0];
const prettyNumber = (digits) => digits && /^\d{8,15}$/.test(digits) ? `+${digits}` : digits;

function nameFor(jid, fallback = '') {
  if (!jid) return fallback;
  if (jid === 'me') return 'Kamu';
  const chat = state.chats.find((item) => item.jid === jid);
  return state.contacts[jid] || chat?.displayName || fallback || prettyNumber(chat?.phone || numberOf(jid));
}

function chatTitle(chat) {
  return chat.displayName || prettyNumber(chat.phone || numberOf(chat.jid)) || chat.jid;
}

const COLORS = ['#e17076', '#7bc862', '#65aadd', '#a695e7', '#ee7aae', '#6ec9cb', '#faa774', '#ce9a52', '#3d9be9', '#e5a339'];
function colorFor(seed) {
  let hash = 0;
  for (const char of String(seed)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return COLORS[hash % COLORS.length];
}

function initials(name) {
  const clean = String(name || '').replace(/[^\p{L}\p{N} ]/gu, '').trim();
  if (!clean) return '#';
  const parts = clean.split(/\s+/);
  return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
}

function avatar(url, name, seed, size) {
  const box = el('div', 'avatar');
  if (size) { box.style.width = `${size}px`; box.style.height = `${size}px`; }
  box.style.background = colorFor(seed);
  box.textContent = initials(name);
  if (url) {
    const img = new Image();
    img.alt = '';
    img.loading = 'lazy';
    img.onload = () => { box.textContent = ''; box.append(img); };
    img.src = url;
  }
  return box;
}

// ---------- WhatsApp text formatting (escape first, then add fixed tags only) ----------
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function formatText(text) {
  let html = escapeHtml(text);
  const blocks = [];
  html = html.replace(/```([\s\S]+?)```/g, (_, code) => { blocks.push(code); return `\u0000${blocks.length - 1}\u0000`; });
  html = html.replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
  html = html.replace(/(^|[\s(])\*(?!\s)([^*\n]+?)\*(?=$|[\s).,!?:;])/g, '$1<strong>$2</strong>');
  html = html.replace(/(^|[\s(])_(?!\s)([^_\n]+?)_(?=$|[\s).,!?:;])/g, '$1<em>$2</em>');
  html = html.replace(/(^|[\s(])~(?!\s)([^~\n]+?)~(?=$|[\s).,!?:;])/g, '$1<del>$2</del>');
  html = html.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  html = html.replace(/\u0000(\d+)\u0000/g, (_, index) => `<pre>${blocks[Number(index)]}</pre>`);
  return html;
}

function previewText(chat) {
  const prefix = chat.lastFromMe ? '✓ ' : '';
  return prefix + (chat.lastPreview || '');
}

function listTime(ts) {
  if (!ts) return '';
  const today = dayKey(Date.now());
  const key = dayKey(ts);
  if (key === today) return fmtTime.format(new Date(ts));
  if (key === dayKey(Date.now() - 86_400_000)) return 'Kemarin';
  return fmtShort.format(new Date(ts));
}

function dayLabel(ts) {
  const key = dayKey(ts);
  if (key === dayKey(Date.now())) return 'Hari ini';
  if (key === dayKey(Date.now() - 86_400_000)) return 'Kemarin';
  return fmtDay.format(new Date(ts));
}

function formatBytes(bytes) {
  if (!bytes) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

// ---------- unread markers (per browser) ----------
const seenKey = () => `iw-seen-${state.workerId}`;
const seenMap = () => { try { return JSON.parse(localStorage.getItem(seenKey()) || '{}'); } catch { return {}; } };
function markSeen(jid, ts) {
  const map = seenMap();
  if ((map[jid] || 0) >= ts) return;
  map[jid] = ts;
  localStorage.setItem(seenKey(), JSON.stringify(map));
}

// ---------- login ----------
function showLogin(message = '') {
  state.events?.close();
  state.events = null;
  state.chatLoad += 1;
  state.chatListLoad += 1;
  state.workerId = null;
  state.chatJid = null;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('app').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = message;
  $('login-key').focus();
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.target.querySelector('button');
  button.disabled = true;
  $('login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ key: $('login-key').value }) });
    $('login-key').value = '';
    await boot();
  } catch (error) {
    $('login-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

$('logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

// ---------- workers ----------
// The worker tabs can be folded away with the arrow at their right; the main account's tab
// stays (and so does the open tab). The choice is kept in localStorage so it survives reloads.
function tabsHidden() {
  return $('tabs').classList.contains('workers-hidden');
}
function applyTabsHidden(hidden) {
  const button = $('toggle-tabs');
  $('tabs').classList.toggle('workers-hidden', hidden);
  document.querySelector('.topbar').classList.toggle('tabs-collapsed', hidden);
  button.setAttribute('aria-expanded', String(!hidden));
  const label = hidden ? 'Tampilkan worker' : 'Sembunyikan worker';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.replaceChildren(icon(hidden ? '<path d="m9 18 6-6-6-6"/>' : '<path d="m15 18-6-6 6-6"/>'));
}
applyTabsHidden(localStorage.getItem('iw-tabs-hidden') === '1');
$('toggle-tabs').addEventListener('click', () => {
  const hidden = !tabsHidden();
  localStorage.setItem('iw-tabs-hidden', hidden ? '1' : '0');
  applyTabsHidden(hidden);
});

function renderTabs() {
  const tabs = $('tabs');
  const focused = tabs.contains(document.activeElement) ? document.activeElement.dataset.worker : null;
  tabs.replaceChildren();
  for (const worker of state.workers) {
    const tab = el('button', `tab${worker.id === state.workerId ? ' active' : ''}`);
    tab.append(avatar(worker.hasAvatar ? `/api/w/${worker.id}/avatar` : '', worker.name || worker.phone, `w${worker.id}`));
    tab.append(el('span', '', worker.name || prettyNumber(worker.phone)));
    tab.append(el('span', `dot${worker.status === 'online' ? ' online' : ''}`));
    tab.dataset.worker = worker.id;
    tab.setAttribute('aria-pressed', String(worker.id === state.workerId));
    tab.title = `Worker #${worker.id} · ${prettyNumber(worker.phone)} · ${worker.status}`;
    tab.addEventListener('click', () => selectWorker(worker.id));
    tabs.append(tab);
    if (tab.dataset.worker === focused) tab.focus({ preventScroll: true });
  }
  // Many workers: the row scrolls sideways; keep the open one in view.
  tabs.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// A mouse wheel scrolls the worker row sideways (touch and trackpads already do).
$('tabs').addEventListener('wheel', (event) => {
  const tabs = event.currentTarget;
  if (tabs.scrollWidth <= tabs.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
  tabs.scrollLeft += event.deltaY;
  event.preventDefault();
}, { passive: false });

function renderWorkerCard() {
  const worker = state.workers.find((item) => item.id === state.workerId);
  const card = $('worker-card');
  card.replaceChildren();
  if (!worker) return;
  card.append(avatar(worker.hasAvatar ? `/api/w/${worker.id}/avatar` : '', worker.name || worker.phone, `w${worker.id}`, 40));
  const text = el('div');
  text.append(el('strong', '', worker.name || prettyNumber(worker.phone)));
  text.append(el('small', '', `#${worker.id} · ${prettyNumber(worker.phone)} · ${worker.status === 'online' ? 'online' : worker.status}`));
  card.append(text);
}

async function selectWorker(id) {
  state.workerId = id;
  state.chatJid = null;
  state.chats = [];
  state.contacts = {};
  state.archiveView = false;
  archiveError('');
  renderChats();
  localStorage.setItem('iw-worker', String(id));
  renderTabs();
  renderWorkerCard();
  closeChat();
  loadDeleteForMe(id);
  await loadChats();
}

// ---------- "delete for me" mode ----------
// Per account (each worker and "me" separately), stored on the server. While on, everything
// sent from this composer is deleted for me right after it goes out.
const CHAT_ICON = '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>';
const CHAT_STOP_ICON = '<path d="M20.5 14.9A9 9 0 0 0 9.1 3.5"/><path d="m2 2 20 20"/><path d="M5.6 5.6C3 8.3 2.2 12.5 4 16l-2 6 6-2c3.5 1.8 7.7 1 10.4-1.6"/>';
function renderDeleteForMe(on) {
  const button = $('compose-dfm');
  state.deleteForMe = on;
  button.setAttribute('aria-pressed', String(on));
  button.title = on
    ? 'Mode hapus untuk saya: setiap pesan, media, dan stiker yang dikirim langsung dihapus dari HP ini (lawan chat tetap menerimanya). Klik untuk mode biasa.'
    : 'Mode biasa: pesan tetap ada di HP. Klik untuk mode hapus untuk saya.';
  button.replaceChildren(icon(on ? CHAT_STOP_ICON : CHAT_ICON));
}

async function loadDeleteForMe(workerId) {
  renderDeleteForMe(false);
  try {
    const data = await api(`/api/w/${workerId}/compose-mode`);
    if (workerId === state.workerId) renderDeleteForMe(Boolean(data.deleteForMe));
  } catch {
    // Older server or unavailable: stay in normal mode.
  }
}

$('compose-dfm').addEventListener('click', async () => {
  const workerId = state.workerId;
  const next = !state.deleteForMe;
  const button = $('compose-dfm');
  button.disabled = true;
  try {
    const data = await api(`/api/w/${workerId}/compose-mode`, { method: 'PUT', body: JSON.stringify({ deleteForMe: next }) });
    if (workerId === state.workerId) {
      renderDeleteForMe(Boolean(data.deleteForMe));
      composeStatus(data.deleteForMe ? 'Mode hapus untuk saya aktif untuk akun ini.' : 'Mode biasa aktif untuk akun ini.');
    }
  } catch (error) {
    composeStatus(`❌ ${error.message}`, { error: true });
  } finally {
    button.disabled = false;
  }
});

// ---------- chat list ----------
function chatFeedback(text, retry = false) {
  $('chat-feedback').hidden = !text;
  $('chat-empty').textContent = text;
  $('retry-chats').hidden = !retry;
}

async function loadChats({ initial = false } = {}) {
  if (!state.workerId) return;
  const workerId = state.workerId;
  const request = ++state.chatListLoad;
  if (initial || !state.chats.length) chatFeedback('Memuat daftar chat…');
  try {
    const data = await api(`/api/w/${workerId}/chats`);
    if (request !== state.chatListLoad) return;
    state.chats = data.chats;
    state.contacts = data.contacts || {};
    renderChats();
  } catch (error) {
    if (request === state.chatListLoad) chatFeedback(`Gagal memuat chat. ${error.message}`, true);
  }
}

$('retry-chats').addEventListener('click', () => loadChats({ initial: true }));

// Archived chats live in their own list, opened from the row above the chats. Only this Web UI
// knows about the archive; WhatsApp on the phone is not changed.
const ARCHIVE_ICON = '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>';
const UNARCHIVE_ICON = '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M12 17v-6M9 13.5l3-3 3 3"/>';

function isUnread(chat, seen) {
  return !chat.lastFromMe && chat.lastTs > (seen[chat.jid] || 0) && chat.jid !== state.chatJid;
}

function archiveError(text) {
  $('archive-error').textContent = text;
  $('archive-error').hidden = !text;
}

function renderArchiveToggle(seen) {
  const button = $('archive-toggle');
  const archived = state.chats.filter((chat) => chat.archived);
  if (!archived.length) state.archiveView = false;
  button.hidden = !archived.length;
  if (!archived.length) return;
  const unread = archived.filter((chat) => isUnread(chat, seen)).length;
  button.setAttribute('aria-expanded', String(state.archiveView));
  button.classList.toggle('open', state.archiveView);
  button.replaceChildren(
    icon(state.archiveView ? '<path d="m15 18-6-6 6-6"/>' : ARCHIVE_ICON),
    el('span', '', state.archiveView ? 'Arsip · kembali ke semua chat' : 'Arsip'),
    el('small', '', !state.archiveView && unread ? `${unread} baru · ${archived.length}` : String(archived.length))
  );
}

$('archive-toggle').addEventListener('click', () => {
  state.archiveView = !state.archiveView;
  archiveError('');
  renderChats();
  $('chat-list').scrollTop = 0;
});

async function setArchived(chat, button) {
  const workerId = state.workerId;
  const archived = !chat.archived;
  button.disabled = true;
  archiveError('');
  try {
    await api(`${chatPath(chat.jid)}/archive`, { method: 'PUT', body: JSON.stringify({ archived }) });
    if (workerId !== state.workerId) return;
    const current = state.chats.find((item) => item.jid === chat.jid);
    if (current) current.archived = archived || undefined;
    // The row goes away: keep keyboard focus on the one that takes its place.
    const rows = [...$('chat-list').children];
    const index = rows.findIndex((row) => row.contains(document.activeElement));
    renderChats();
    if (index >= 0) ($('chat-list').children[index] || $('chat-list').lastElementChild)?.querySelector('.chat-item')?.focus({ preventScroll: true });
    loadChats(); // replaces a list request that was still on its way with the old state
  } catch (error) {
    button.disabled = false;
    if (workerId === state.workerId) archiveError(`Gagal ${archived ? 'mengarsipkan' : 'mengeluarkan dari arsip'}. ${error.message}`);
  }
}

function renderChats() {
  const list = $('chat-list');
  const query = state.search.toLowerCase();
  const seen = seenMap();
  renderArchiveToggle(seen);
  // A search from the main list also finds archived chats (marked as such).
  const chats = state.chats.filter((chat) => (state.archiveView ? chat.archived : query || !chat.archived) && (!query
    || chatTitle(chat).toLowerCase().includes(query)
    || String(chat.phone || chat.jid).includes(query)
    || String(chat.lastPreview || '').toLowerCase().includes(query)));
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.jid : null;
  list.replaceChildren();
  chatFeedback(chats.length ? '' : query ? 'Tidak ada chat yang cocok.' : state.chats.length ? 'Semua chat ada di Arsip.' : 'Belum ada chat tercatat untuk worker ini.');
  for (const chat of chats) {
    const unread = isUnread(chat, seen);
    const row = el('li');
    const item = el('button', `chat-item${chat.jid === state.chatJid ? ' active' : ''}${unread ? ' unread' : ''}`);
    item.dataset.jid = chat.jid;
    if (chat.jid === state.chatJid) item.setAttribute('aria-current', 'true');
    item.append(avatar(chat.avatarId ? `/api/w/${state.workerId}/avatar/${chat.avatarId}` : '', chatTitle(chat), chat.jid));
    const body = el('div', 'body');
    const top = el('div', 'row');
    top.append(el('span', 'name', `${chat.isGroup ? '👥 ' : ''}${chatTitle(chat)}`), el('span', 'time', listTime(chat.lastTs)));
    const bottom = el('div', 'row');
    bottom.append(el('span', 'preview', previewText(chat)));
    if (chat.paused) bottom.append(el('span', 'paused-tag', '⏸ log off'));
    if (chat.archived && !state.archiveView) bottom.append(el('span', 'paused-tag', 'Arsip'));
    if (unread) bottom.append(el('span', 'badge', '●'));
    body.append(top, bottom);
    item.append(body);
    item.addEventListener('click', () => openChat(chat.jid));
    const archive = el('button', 'chat-archive');
    archive.type = 'button';
    archive.title = chat.archived ? 'Keluarkan dari arsip' : 'Arsipkan (hanya di Web UI)';
    archive.setAttribute('aria-label', `${chat.archived ? 'Keluarkan dari arsip' : 'Arsipkan'}: ${chatTitle(chat)}`);
    archive.append(icon(chat.archived ? UNARCHIVE_ICON : ARCHIVE_ICON));
    archive.addEventListener('click', () => setArchived(chat, archive));
    row.append(item, archive);
    list.append(row);
    if (chat.jid === focused) item.focus({ preventScroll: true });
  }
}

$('search').addEventListener('input', (event) => {
  state.search = event.target.value.trim();
  renderChats();
});

// ---------- messages ----------
function closeChat() {
  state.chatLoad += 1;
  clearTimeout(messagesTimer);
  $('chat-view').hidden = true;
  $('chat-placeholder').hidden = false;
  $('app').classList.remove('chat-open');
}

$('back').addEventListener('click', () => {
  const jid = state.chatJid;
  state.chatJid = null;
  closeChat();
  renderChats();
  $('chat-list').querySelector(`[data-jid="${CSS.escape(jid)}"]`)?.focus();
});

function chatPath(jid = state.chatJid) {
  return `/api/w/${state.workerId}/chats/${encodeURIComponent(jid)}`;
}

async function openChat(jid, { date = '', anchor = null } = {}) {
  clearTimeout(messagesTimer);
  state.chatLoad += 1;
  const request = state.chatLoad;
  if (state.chatJid !== jid) resetComposer();
  state.chatJid = jid;
  state.messages = [];
  state.hasMore = false;
  state.olderError = false;
  state.hasNewer = false;
  state.newerError = false;
  state.history = Boolean(date || anchor);
  $('history-date').value = date;
  const context = $('history-context');
  context.textContent = date ? `Riwayat sampai ${date} (WIB)` : 'Riwayat di sekitar hasil pencarian';
  context.hidden = !state.history;
  $('chat-placeholder').hidden = true;
  $('chat-view').hidden = false;
  $('app').classList.add('chat-open');
  renderChatHeader();
  renderChats();
  const pane = $('messages');
  pane.replaceChildren(el('div', 'loader', 'Memuat pesan…'));
  pane.focus({ preventScroll: true });
  try {
    await loadMessages({ scroll: 'bottom', date, anchor });
    if (request !== state.chatLoad) return;
    if (state.history) {
      state.hasNewer = true;
      // A search jump also shows what came after the found message, not only what came before.
      if (anchor) await loadNewer({ initial: true });
    }
    if (anchor && request === state.chatLoad && !jumpTo(anchor.id, { smooth: false })) {
      context.textContent = 'Pesan hasil pencarian sudah tidak tersedia.';
    }
  } catch (error) {
    if (request === state.chatLoad) showMessageError(error, () => openChat(jid, { date, anchor }));
  }
}

$('history-form').addEventListener('submit', (event) => {
  event.preventDefault();
  openChat(state.chatJid, { date: $('history-date').value });
});
$('latest').addEventListener('click', () => openChat(state.chatJid));

function showMessageError(error, retry) {
  const box = el('div', 'loader');
  box.setAttribute('role', 'status');
  const button = el('button', 'btn-plain', 'Coba lagi');
  button.addEventListener('click', retry);
  box.append(el('span', '', `Gagal memuat pesan. ${error.message} `), button);
  const pane = $('messages');
  pane.querySelector('.loader')?.remove();
  pane.prepend(box);
}

function renderChatHeader() {
  const chat = state.chats.find((item) => item.jid === state.chatJid) || { jid: state.chatJid };
  const box = $('chat-avatar');
  const fresh = avatar(chat.avatarId ? `/api/w/${state.workerId}/avatar/${chat.avatarId}` : '', chatTitle(chat), chat.jid);
  fresh.id = 'chat-avatar';
  box.replaceWith(fresh);
  $('chat-name').textContent = chatTitle(chat);
  const parts = [];
  if (chat.isGroup) parts.push(chat.members ? `Grup · ${chat.members} anggota` : 'Grup');
  else {
    const number = prettyNumber(chat.phone || numberOf(chat.jid));
    if (number && number !== chatTitle(chat)) parts.push(number);
    if (chat.pushName && chat.pushName !== chatTitle(chat)) parts.push(`~${chat.pushName}`);
  }
  if (chat.count) parts.push(`${chat.count} pesan tercatat`);
  $('chat-sub').textContent = parts.join(' · ');
  $('chat-logging').disabled = false;
  renderLogging(!chat.paused);
  renderGroupAi(chat);
}

// Toggle balas AI per-grup (hanya tab 'me', chat grup).
function renderGroupAi(chat) {
  const isMeGroup = state.workerId === 'me' && chat.isGroup;
  $('chat-ai-wrap').hidden = !isMeGroup;
  $('chat-ai-range').hidden = !(isMeGroup && chat.aiReply);
  if (!isMeGroup) return;
  $('chat-ai').checked = Boolean(chat.aiReply);
  $('chat-ai-min').value = chat.aiMin || '';
  $('chat-ai-max').value = chat.aiMax || '';
}

function renderLogging(on) {
  $('chat-logging').checked = on;
  $('chat-logging-label').textContent = on ? 'Log on' : 'Log off';
  composeStatus(on ? '' : '⏸ Log chat ini dimatikan · pesan baru tidak dicatat', { paused: !on });
}

$('chat-ai').addEventListener('change', async (event) => {
  const enabled = event.target.checked;
  const jid = state.chatJid;
  event.target.disabled = true;
  try {
    const d = await api(`${chatPath(jid)}/aireply`, { method: 'PUT', body: JSON.stringify({ enabled }) });
    const chat = state.chats.find((item) => item.jid === jid);
    if (chat) { chat.aiReply = d.aiReply || undefined; chat.aiMin = d.aiMin || undefined; chat.aiMax = d.aiMax || undefined; }
    $('chat-ai-range').hidden = !enabled;
  } catch (error) {
    event.target.checked = !enabled;
    composeStatus(`Gagal: ${error.message}`, { error: true });
  } finally {
    event.target.disabled = false;
  }
});

$('chat-ai-range-save').addEventListener('click', async () => {
  const jid = state.chatJid;
  const min = Number($('chat-ai-min').value) || undefined;
  const max = Number($('chat-ai-max').value) || undefined;
  try {
    const d = await api(`${chatPath(jid)}/aireply`, { method: 'PUT', body: JSON.stringify({ enabled: true, min, max }) });
    const chat = state.chats.find((item) => item.jid === jid);
    if (chat) { chat.aiMin = d.aiMin || undefined; chat.aiMax = d.aiMax || undefined; }
    if (d.aiMin) { $('chat-ai-min').value = d.aiMin; $('chat-ai-max').value = d.aiMax; }
  } catch (error) {
    composeStatus(`Gagal: ${error.message}`, { error: true });
  }
});

$('chat-logging').addEventListener('change', async (event) => {
  const enabled = event.target.checked;
  const jid = state.chatJid;
  const workerId = state.workerId;
  const request = state.chatLoad;
  event.target.disabled = true;
  renderLogging(enabled);
  try {
    await api(`${chatPath(jid)}/logging`, { method: 'PUT', body: JSON.stringify({ enabled }) });
    if (workerId !== state.workerId) return;
    const chat = state.chats.find((item) => item.jid === jid);
    if (chat) chat.paused = enabled ? undefined : true;
    renderChats();
  } catch (error) {
    if (request === state.chatLoad) {
      renderLogging(!enabled);
      composeStatus(`Gagal menyimpan: ${error.message}`, { error: true });
    }
  } finally {
    if (request === state.chatLoad) event.target.disabled = false;
  }
});

async function loadMessages({ scroll = 'keep', before = null, date = '', anchor = null } = {}) {
  const jid = state.chatJid;
  const request = state.chatLoad;
  const params = new URLSearchParams({ limit: '60' });
  if (date) params.set('to', date);
  if (before) {
    params.set('before', String(before.ts));
    params.set('beforeId', before.id);
  }
  if (anchor) {
    params.set('before', String(anchor.ts));
    params.set('anchor', anchor.id);
  }
  const data = await api(`${chatPath(jid)}/messages?${params}`);
  if (request !== state.chatLoad) return;
  if (before) {
    const known = new Set(state.messages.map((item) => item.id));
    state.messages = [...data.messages.filter((item) => !known.has(item.id)), ...state.messages];
    state.hasMore = data.hasMore;
  } else {
    const first = data.messages[0];
    const older = state.messages.filter((item) => first
      && (item.ts < first.ts || (item.ts === first.ts && item.id < first.id)));
    state.messages = [...older, ...data.messages];
    if (!older.length) state.hasMore = data.hasMore;
  }
  renderMessages(scroll);
  const last = state.messages.at(-1);
  if (last && !state.history) markSeen(jid, last.ts);
}

function renderMessages(scroll) {
  const pane = $('messages');
  const atBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 120;
  const oldHeight = pane.scrollHeight;
  const oldTop = pane.scrollTop;
  pane.replaceChildren();
  if (state.hasMore) {
    const older = el('button', 'loader btn-plain', 'Muat pesan lebih lama');
    older.addEventListener('click', loadOlder);
    pane.append(older);
  }
  if (!state.messages.length) pane.append(el('div', 'loader', state.history ? 'Tidak ada pesan hingga tanggal ini.' : 'Belum ada pesan.'));
  const chat = state.chats.find((item) => item.jid === state.chatJid);
  let lastDay = '';
  let lastSender = '';
  for (const { message, edit, ts } of withEdits(state.messages)) {
    const day = dayKey(ts);
    if (day !== lastDay) {
      pane.append(el('div', 'day', dayLabel(ts)));
      lastDay = day;
      lastSender = '';
    }
    const first = message.sender !== lastSender;
    lastSender = message.sender;
    pane.append(renderMessage(message, { first, group: chat?.isGroup, edit }));
  }
  if (state.history && state.hasNewer) {
    const newer = el('button', 'loader btn-plain', state.loadingNewer === state.chatLoad ? 'Memuat pesan lebih baru…' : 'Muat pesan lebih baru');
    newer.addEventListener('click', () => loadNewer());
    pane.append(newer);
  }
  if (scroll === 'bottom' || (scroll === 'auto' && atBottom)) {
    pane.scrollTop = pane.scrollHeight;
    state.pinnedBottom = true;
  } else if (scroll === 'older') pane.scrollTop = pane.scrollHeight - oldHeight + oldTop;
  else pane.scrollTop = oldTop;
  // Stickers, photos and videos get their height only once loaded. While the view sits at the
  // bottom, keep it there, or a new sticker ends up below the visible area.
  for (const media of pane.querySelectorAll('img, video')) {
    if (media.complete || media.readyState >= 1) continue;
    media.addEventListener(media.tagName === 'VIDEO' ? 'loadedmetadata' : 'load', () => {
      if (state.pinnedBottom) pane.scrollTop = pane.scrollHeight;
    }, { once: true });
  }
}

function mediaUrl(media, extra = '') {
  return `/api/w/${state.workerId}/media/${media.id}${extra}`;
}

function renderMedia(message, bubble) {
  const media = message.media;
  if (!media) return false;
  if (!media.id) {
    bubble.append(el('div', 'missing', `${kindLabel(message.kind)} tidak tersimpan${media.skipped ? ` (${media.skipped})` : ''}`));
    return false;
  }
  const url = mediaUrl(media);
  if (message.kind === 'sticker') {
    const img = el('img', 'sticker');
    img.src = url;
    img.alt = 'Stiker';
    img.loading = 'lazy';
    bubble.append(img);
    bubble.append(stickerMenu(media));
    if (media.audioId || media.sound) {
      // Sound sticker: no separate player. A tap plays the sound once, like WhatsApp.
      const wrap = el(media.audioId ? 'button' : 'div', 'sticker-wrap');
      if (media.audioId) wrap.setAttribute('aria-label', 'Putar atau jeda suara stiker');
      img.replaceWith(wrap);
      wrap.append(img);
      const icon = el('span', 'sticker-sound-icon', media.audioId ? '🔊' : '🔇');
      icon.title = media.audioId ? `Stiker beraudio${media.soundSeconds ? ` · ${media.soundSeconds} dtk` : ''} · klik untuk putar` : 'Audio stiker tidak tersimpan';
      wrap.append(icon);
      if (media.audioId) {
        let audio = null;
        let image = null;
        let frameUrl = '';
        wrap.classList.add('playable');
        // A fresh blob URL makes the browser decode the sticker again from frame one,
        // so the animation starts together with the sound.
        const restartAnimation = async () => {
          image ||= await fetch(url, { credentials: 'same-origin' }).then((response) => (response.ok ? response.blob() : null)).catch(() => null);
          if (!image) return;
          if (frameUrl) URL.revokeObjectURL(frameUrl);
          frameUrl = URL.createObjectURL(image);
          await new Promise((resolve) => {
            img.onload = resolve;
            img.onerror = resolve;
            img.src = frameUrl;
          });
        };
        wrap.addEventListener('click', async () => {
          if (!audio) {
            audio = new Audio(mediaUrl({ id: media.audioId }));
            audio.preload = 'auto';
            audio.loop = false;
            audio.addEventListener('ended', () => wrap.classList.remove('playing'));
            audio.addEventListener('pause', () => wrap.classList.remove('playing'));
          }
          if (!audio.paused) { audio.pause(); return; }
          audio.currentTime = 0;
          await restartAnimation();
          audio.play().then(() => wrap.classList.add('playing')).catch(() => {});
        });
      }
    }
    return true;
  }
  if (message.kind === 'image') {
    const img = el('img', 'media');
    img.src = url;
    img.alt = 'Foto';
    img.loading = 'lazy';
    const button = el('button', 'image-open');
    button.setAttribute('aria-label', 'Buka foto');
    button.addEventListener('click', () => openViewer(url));
    button.append(img);
    bubble.append(button);
    return false;
  }
  if (message.kind === 'video' || message.kind === 'gif') {
    const video = el('video', 'media');
    video.src = url;
    video.preload = 'metadata';
    video.playsInline = true;
    if (message.kind === 'gif') { video.autoplay = true; video.loop = true; video.muted = true; }
    else video.controls = true;
    bubble.append(video);
    return false;
  }
  if (message.kind === 'audio' || message.kind === 'voice') {
    const audio = el('audio');
    audio.src = url;
    audio.controls = true;
    audio.preload = 'none';
    bubble.append(audio);
    return false;
  }
  const name = media.fileName || 'Dokumen';
  const link = el('a', 'doc');
  link.href = mediaUrl(media, `?download=1&name=${encodeURIComponent(name)}`);
  const ext = (name.split('.').pop() || 'file').slice(0, 4);
  const info = el('div');
  info.append(el('strong', '', name), el('small', '', [formatBytes(media.size), media.mimetype].filter(Boolean).join(' · ')));
  link.append(el('span', 'ext', ext), info);
  bubble.append(link);
  return false;
}

// ⋮ in the sticker's corner: sound sticker -> mp4, animated -> gif, static -> png.
function stickerMenu(media) {
  const sound = Boolean(media.audioId);
  const format = sound ? 'MP4 (dengan audio)' : (media.animated ? 'GIF' : 'PNG');
  const wrap = el('div', 'sticker-menu');
  const button = el('button', 'sticker-menu-btn', '⋮');
  button.type = 'button';
  button.title = 'Opsi stiker';
  const menu = el('div', 'sticker-menu-list');
  menu.hidden = true;
  const link = el('a', '', `⬇️ Download ${format}`);
  link.href = `/api/w/${state.workerId}/sticker/${media.id}${sound ? `?audio=${media.audioId}` : ''}`;
  link.download = '';
  link.addEventListener('click', (event) => {
    event.stopPropagation();
    menu.hidden = true;
    link.textContent = '⏳ Menyiapkan…';
    setTimeout(() => { link.textContent = `⬇️ Download ${format}`; }, 4000);
  });
  menu.append(link);
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    document.querySelectorAll('.sticker-menu-list').forEach((item) => { if (item !== menu) item.hidden = true; });
    menu.hidden = !menu.hidden;
  });
  wrap.append(button, menu);
  return wrap;
}
document.addEventListener('click', () => document.querySelectorAll('.sticker-menu-list').forEach((item) => { item.hidden = true; }));

function badge(kind, label, title) {
  const node = el('span', `badge-flag ${kind}`, label);
  node.title = title;
  return node;
}

function kindLabel(kind) {
  return { image: 'Foto', video: 'Video', gif: 'GIF', audio: 'Audio', voice: 'Pesan suara', sticker: 'Stiker', document: 'Dokumen' }[kind] || 'Media';
}

// The original keeps its first text; every edit follows as its own bubble at the time it was made,
// so an edited message shows up below like a new one.
function withEdits(messages) {
  const rows = [];
  for (const message of messages) {
    const history = message.history || [];
    rows.push({ ts: message.ts, message: history.length ? { ...message, text: history[0].text } : message });
    history.forEach((before, index) => {
      const next = history[index + 1];
      const ts = next ? next.ts : message.edited;
      rows.push({ ts, message, edit: { ts, before: before.text, text: next ? next.text : message.text } });
    });
  }
  return rows.sort((a, b) => a.ts - b.ts);
}

function renderEdit(message, { before, text, ts }, { first, group }) {
  const row = el('div', `msg ${message.fromMe ? 'out' : 'in'} edit-copy${first ? ' first' : ''}${message.deletedForMe ? ' dfm' : ''}${message.deleted ? ' changed deleted' : ''}`);
  const bubble = el('div', 'bubble');
  const badges = el('div', 'badges');
  badges.append(badge('edited', '✏️ hasil edit', 'Isi baru dari pesan yang diedit'));
  bubble.append(badges);
  if (group && !message.fromMe && first) {
    const sender = el('div', 'sender', nameFor(message.sender, message.pushName));
    sender.style.color = colorFor(message.sender);
    bubble.append(sender);
  }
  const quote = el('button', 'quoted');
  quote.append(el('strong', '', 'Sebelum diedit'), el('span', '', before || kindLabel(message.kind)));
  quote.addEventListener('click', () => jumpTo(message.id));
  const body = el('div', 'text');
  body.innerHTML = formatText(text || '');
  body.append(el('span', 'meta', fmtTime.format(new Date(ts))));
  bubble.append(quote, body);
  addMessageActions(row, bubble, message);
  row.append(bubble);
  return row;
}

// WhatsApp's limit for deleting for everyone (the server checks it too).
const REVOKE_MAX_AGE_MS = 60 * 60 * 60 * 1000;

// Beside the bubble: reply, and on the account's own recent messages "delete for everyone".
function addMessageActions(row, bubble, message) {
  const reply = el('button', 'reply-btn');
  reply.append(icon('<path d="m9 17-5-5 5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>'));
  reply.type = 'button';
  reply.title = 'Balas';
  reply.setAttribute('aria-label', 'Balas pesan ini');
  reply.addEventListener('click', () => setReply(message));
  row.replyTo = () => setReply(message);
  bubble.append(reply);
  if (!message.fromMe || message.deleted || Date.now() - message.ts > REVOKE_MAX_AGE_MS) return;
  const revoke = el('button', 'reply-btn revoke-btn');
  revoke.append(icon(TRASH_ICON));
  revoke.type = 'button';
  revoke.title = 'Hapus untuk semua orang';
  revoke.setAttribute('aria-label', 'Hapus pesan ini untuk semua orang');
  revoke.addEventListener('click', () => deleteForEveryone(message, revoke));
  bubble.append(revoke);
}

async function deleteForEveryone(message, button) {
  const preview = (message.text || kindLabel(message.kind)).slice(0, 80);
  if (!window.confirm(`Hapus pesan ini untuk semua orang?\n\n"${preview}"\n\nDi arsip web tetap terlihat dengan label deleted.`)) return;
  const request = state.chatLoad;
  button.disabled = true;
  try {
    const { deleted } = await api(`${chatPath()}/delete-message`, { method: 'POST', body: JSON.stringify({ id: message.id }) });
    if (request !== state.chatLoad) return;
    const stored = state.messages.find((item) => item.id === message.id);
    if (stored) stored.deleted = deleted;
    renderMessages('keep');
    composeStatus('Pesan dihapus untuk semua orang.');
  } catch (error) {
    button.disabled = false;
    composeStatus(`❌ ${error.message}`, { error: true });
  }
}

function renderMessage(message, { first, group, edit }) {
  if (edit) return renderEdit(message, edit, { first, group });
  const flags = [
    message.deleted ? 'deleted' : '',
    message.edited ? 'edited' : '',
    message.viewOnce ? 'viewonce' : ''
  ].filter(Boolean);
  const row = el('div', `msg ${message.fromMe ? 'out' : 'in'}${first ? ' first' : ''}${message.deletedForMe ? ' dfm' : ''}${flags.length ? ` changed ${flags.join(' ')}` : ''}`);
  row.dataset.id = message.id;
  const bubble = el('div', 'bubble');
  if (message.deletedForMe) bubble.title = 'Sudah dihapus dari HP akun ini; lawan chat masih menerimanya';
  if (flags.length) {
    const badges = el('div', 'badges');
    if (message.deleted) badges.append(badge('deleted', '🚫 deleted', `Dihapus ${message.fromMe ? 'oleh kamu' : 'oleh pengirim'} · ${fmtTime.format(new Date(message.deleted))}`));
    if (message.edited) badges.append(badge('edited', '✏️ edited', `Diedit · ${fmtTime.format(new Date(message.edited))}`));
    if (message.viewOnce) badges.append(badge('viewonce', '① view once', 'Pesan sekali lihat'));
    bubble.append(badges);
  }
  if (group && !message.fromMe && first) {
    const sender = el('div', 'sender', nameFor(message.sender, message.pushName));
    sender.style.color = colorFor(message.sender);
    bubble.append(sender);
  }
  if (message.forwarded) bubble.append(el('div', 'tag', '↪ Diteruskan'));
  if (message.quoted) {
    const quote = el('button', 'quoted');
    quote.append(el('strong', '', nameFor(message.quoted.sender, 'Pesan')));
    quote.append(el('span', '', message.quoted.text || kindLabel(message.quoted.kind)));
    quote.addEventListener('click', () => jumpTo(message.quoted.id));
    bubble.append(quote);
  }
  const bare = renderMedia(message, bubble);
  if (bare && !message.text) bubble.classList.add('bare');
  if (message.kind === 'location' && message.location) {
    const box = el('div', 'location');
    const link = el('a');
    link.href = `https://maps.google.com/?q=${message.location.lat},${message.location.lng}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = `📍 ${message.location.name || `${message.location.lat.toFixed(5)}, ${message.location.lng.toFixed(5)}`}`;
    box.append(link);
    bubble.append(box);
  }
  if (message.kind === 'contact' && message.contacts?.length) {
    for (const contact of message.contacts) bubble.append(el('div', 'contact-card', `👤 ${contact.name}${contact.phone ? ` · ${prettyNumber(contact.phone)}` : ''}`));
  }
  const showText = message.text && !(message.kind === 'contact');
  if (showText) {
    const text = el('div', 'text');
    if (message.kind === 'poll') {
      text.append(el('strong', '', `📊 ${message.text}`));
      const list = el('ul', 'poll');
      for (const option of message.poll || []) list.append(el('li', '', option));
      text.append(list);
    } else {
      text.innerHTML = formatText(message.text);
    }
    bubble.append(text);
  }
  if (message.edited && !message.history?.length) {
    bubble.append(el('div', 'tag', 'Pesan ini diedit, tapi isi barunya tidak bisa dibaca.'));
  }
  const meta = el('span', 'meta');
  meta.append(document.createTextNode(fmtTime.format(new Date(message.ts))));
  if (showText) bubble.querySelector('.text').append(meta);
  else bubble.append(meta);
  addMessageActions(row, bubble, message);
  row.append(bubble);
  const reactions = Object.entries(message.reactions || {});
  if (reactions.length) {
    const box = el('div', 'reactions');
    for (const [who, emoji] of reactions.slice(0, 4)) {
      const chip = el('span', `reaction${who === 'me' ? ' mine' : ''}`);
      chip.append(el('b', '', emoji), el('small', '', nameFor(who)));
      box.append(chip);
    }
    if (reactions.length > 4) box.append(el('span', 'reaction more', `+${reactions.length - 4}`));
    box.title = reactions.map(([who, emoji]) => `${emoji} ${nameFor(who)}`).join('\n');
    row.append(box);
  }
  return row;
}

function jumpTo(id, { smooth = true } = {}) {
  const target = $('messages').querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (!target) return false;
  target.scrollIntoView({ block: 'center', behavior: !smooth || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  target.classList.remove('flash');
  void target.offsetWidth;
  target.classList.add('flash');
  return true;
}

// History view: the page right after the newest loaded message. Reaching the end returns to live mode.
async function loadNewer({ initial = false } = {}) {
  if (!state.history || !state.hasNewer || state.loadingNewer === state.chatLoad || !state.messages.length) return;
  const request = state.chatLoad;
  const jid = state.chatJid;
  const last = state.messages.at(-1);
  state.newerError = false;
  state.loadingNewer = request;
  try {
    const params = new URLSearchParams({ limit: '60', after: String(last.ts), afterId: last.id });
    const data = await api(`${chatPath(jid)}/messages?${params}`);
    if (request !== state.chatLoad) return;
    const known = new Set(state.messages.map((item) => item.id));
    state.messages = [...state.messages, ...data.messages.filter((item) => !known.has(item.id))];
    state.hasNewer = data.hasNewer;
    if (!state.hasNewer) {
      // Caught up with the newest message: live updates resume.
      state.history = false;
      $('history-context').hidden = true;
      $('history-date').value = '';
      const newest = state.messages.at(-1);
      if (newest) markSeen(jid, newest.ts);
    }
    state.loadingNewer = null;
    renderMessages(initial ? 'none' : 'keep');
  } catch (error) {
    if (request === state.chatLoad) {
      state.newerError = true;
      showMessageError(error, () => loadNewer());
    }
  } finally {
    if (state.loadingNewer === request) state.loadingNewer = null;
  }
}

async function loadOlder() {
  if (!state.hasMore || state.loadingOlder === state.chatLoad || !state.messages.length) return;
  const request = state.chatLoad;
  state.olderError = false;
  state.loadingOlder = request;
  try {
    await loadMessages({ before: state.messages[0], scroll: 'older' });
  } catch (error) {
    if (request === state.chatLoad) {
      state.olderError = true;
      showMessageError(error, loadOlder);
    }
  } finally {
    if (state.loadingOlder === request) state.loadingOlder = null;
  }
}

// Newer pages load only on a scroll the user makes, not on the jump/scroll the app does itself.
for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) {
  $('messages').addEventListener(type, () => { state.lastUserScroll = Date.now(); }, { passive: true });
}
$('messages').addEventListener('scroll', (event) => {
  const pane = event.target;
  state.pinnedBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80;
  if (pane.scrollTop <= 80 && !state.olderError) loadOlder();
  if (state.history && state.hasNewer && !state.newerError && Date.now() - state.lastUserScroll < 1500
    && pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80) loadNewer();
}, { passive: true });

function openViewer(url) {
  $('viewer-image').src = url;
  $('viewer').showModal();
}
$('viewer').addEventListener('close', () => $('viewer-image').removeAttribute('src'));

// ---------- search, gallery and export ----------
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => $(button.dataset.close).close());
}

function formParams(form) {
  const params = new URLSearchParams();
  for (const [key, value] of new FormData(form)) if (value.trim()) params.set(key, value.trim());
  return params;
}

const collectionRequests = new Map();

async function loadCollection(id, url, query, render, { empty, cursor } = {}) {
  const dialog = $(id === 'search' ? 'search-dialog' : id);
  const results = $(`${id}-results`);
  const feedback = $(`${id}-feedback`);
  const status = feedback.querySelector('p');
  const button = feedback.querySelector('button');
  const params = new URLSearchParams(query);
  const controller = new AbortController();
  collectionRequests.get(id)?.abort();
  collectionRequests.set(id, controller);
  if (cursor) {
    params.set('before', cursor.ts);
    params.set('beforeId', cursor.id);
    params.set('beforeChat', cursor.chat);
  } else {
    results.replaceChildren();
  }
  status.textContent = 'Memuat…';
  button.hidden = true;
  const action = (label, next) => {
    button.textContent = label;
    button.onclick = () => loadCollection(id, url, query, render, { empty, cursor: next });
    button.hidden = false;
  };
  try {
    const data = await api(`${url}?${params}`, { signal: controller.signal });
    if (controller.signal.aborted || !dialog.open) return;
    results.append(...data.messages.map(render));
    status.textContent = results.children.length ? `${results.children.length} ditampilkan` : empty;
    if (data.hasMore) action('Muat lebih banyak', data.messages.at(-1));
  } catch (error) {
    if (controller.signal.aborted || !dialog.open) return;
    status.textContent = `Gagal memuat. ${error.message}`;
    action('Coba lagi', cursor);
  }
}

function searchResult(message) {
  const chat = state.chats.find((item) => item.jid === message.chat) || { jid: message.chat };
  const button = el('button', 'result-item');
  const text = message.text || message.media?.fileName || kindLabel(message.kind);
  const worker = state.workers.find((item) => item.id === state.workerId);
  const who = message.fromMe ? `${worker ? workerName(worker) : 'Worker'} (worker)`
    : chat.isGroup ? nameFor(message.sender, message.pushName) : chatTitle(chat);
  button.append(el('strong', '', chatTitle(chat)), el('span', '', `${who}: ${text.slice(0, 200)}`),
    el('small', '', `${dayLabel(message.ts)} · ${fmtTime.format(message.ts)} WIB · ${message.fromMe ? 'Keluar' : 'Masuk'}${message.edited ? ' · Diedit' : ''}${message.deleted ? ' · Dihapus' : ''}`));
  button.addEventListener('click', () => {
    $('search-dialog').close();
    openChat(message.chat, { anchor: message });
  });
  return button;
}

$('open-search').addEventListener('click', () => {
  if (!state.workerId) return;
  $('search-results').replaceChildren();
  $('search-feedback').querySelector('p').textContent = 'Gunakan kata kunci atau filter untuk mencari pesan worker ini.';
  $('search-feedback').querySelector('button').hidden = true;
  // Suggestions for "Orang tertentu": saved contacts and private chats of this worker.
  const names = new Set([...Object.values(state.contacts), ...state.chats.filter((chat) => !chat.isGroup).map((chat) => chat.displayName)]
    .map((name) => String(name || '').trim()).filter(Boolean));
  $('sender-options').replaceChildren(...[...names].sort((a, b) => a.localeCompare(b, 'id')).slice(0, 500)
    .map((name) => Object.assign(document.createElement('option'), { value: name })));
  $('search-dialog').showModal();
});
$('search-dialog').addEventListener('close', () => collectionRequests.get('search')?.abort());
$('message-search').addEventListener('submit', (event) => {
  event.preventDefault();
  loadCollection('search', `/api/w/${state.workerId}/chats/search`, formParams(event.currentTarget), searchResult,
    { empty: 'Tidak ada pesan yang cocok.' });
});

function galleryTile(message) {
  const tile = el('article', 'media-tile');
  const content = el('div', message.kind === 'sticker' ? 'bubble bare' : '');
  renderMedia(message, content);
  const video = content.querySelector('video');
  if (video) {
    video.preload = 'none';
    video.autoplay = false;
    video.controls = true;
  }
  const jump = el('button', 'btn-plain', 'Buka pesan');
  jump.addEventListener('click', () => {
    $('gallery').close();
    openChat(message.chat, { anchor: message });
  });
  tile.append(content, el('small', '', `${kindLabel(message.kind)} · ${dayLabel(message.ts)}`), jump);
  return tile;
}

function selectGalleryTab(kind) {
  for (const button of $('gallery-tabs').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.kind === kind));
  }
  loadCollection('gallery', `${chatPath()}/media`, new URLSearchParams({ kind }), galleryTile,
    { empty: 'Belum ada media tersimpan untuk kategori ini.' });
}

$('open-gallery').addEventListener('click', () => {
  $('gallery').showModal();
  selectGalleryTab('');
});
$('gallery-tabs').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-kind]');
  if (button) selectGalleryTab(button.dataset.kind);
});
$('gallery').addEventListener('close', () => {
  collectionRequests.get('gallery')?.abort();
  $('gallery-results').replaceChildren();
});

function displayError(id, message = '') {
  $(id).textContent = message;
  $(id).hidden = !message;
}

$('export-chat').addEventListener('click', () => {
  displayError('export-error');
  $('export-form').reset();
  $('export-dialog').showModal();
});
$('export-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"], .action-button');
  const params = formParams(form);
  const url = `${chatPath()}/export?${params}`;
  displayError('export-error');
  button.disabled = true;
  try {
    const response = await fetch(url);
    if (response.status === 401) { showLogin(); return; }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${response.status}`);
    }
    const blob = await response.blob();
    if (!$('export-dialog').open) return;
    const link = el('a');
    const filename = response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    link.download = filename ? decodeURIComponent(filename) : `chat.${params.get('format')}`;
    link.href = URL.createObjectURL(blob);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
    $('export-dialog').close();
  } catch (error) {
    displayError('export-error', `Gagal mengekspor. ${error.message}`);
  } finally {
    button.disabled = false;
  }
});

// ---------- settings ----------
for (const id of ['theme', 'text-size', 'density']) {
  const control = $(id);
  const saved = localStorage.getItem(`iw-${id}`);
  if (Array.from(control.options).some((option) => option.value === saved)) control.value = saved;
  const apply = () => {
    const root = document.documentElement;
    if (id === 'theme' && control.value === 'system') root.removeAttribute('data-theme');
    else root.setAttribute(`data-${id}`, control.value);
  };
  apply();
  control.addEventListener('change', () => {
    localStorage.setItem(`iw-${id}`, control.value);
    apply();
  });
}

async function loadSettings(workerId) {
  $('retention').disabled = true;
  $('settings-usage').textContent = 'Menghitung penyimpanan…';
  try {
    const data = await api(`/api/w/${workerId}/settings`);
    if (workerId !== state.workerId || !$('settings').open) return;
    const { messages, media, avatars, other, expiring } = data.breakdown;
    const bytes = (value) => formatBytes(value) || '0 B';
    $('retention').checked = data.retention7d;
    $('settings-usage').textContent = `Total ${bytes(data.usage)} · Log ${bytes(messages)} · Media ${bytes(media)} · Foto profil ${bytes(avatars)} · Lainnya ${bytes(other)}. Log dan media yang melewati batas retensi 7 hari: ${bytes(expiring)}.`;
    $('retention').disabled = false;
  } catch (error) {
    $('settings-usage').textContent = `Gagal memuat penyimpanan. ${error.message}`;
  }
}

let purgeTarget = null;
function workerName(worker) {
  return worker.name || prettyNumber(worker.phone) || `Worker #${worker.id}`;
}

$('open-settings').addEventListener('click', () => {
  const worker = state.workers.find((item) => item.id === state.workerId);
  if (!worker) return;
  displayError('settings-error');
  $('settings-title').textContent = `Pengaturan · ${workerName(worker)}`;
  $('settings').showModal();
  loadSettings(worker.id);
  loadServices();
  loadNotify();
});

// ---------- notifications ----------
// Which accounts notify (off / every message / trigger words only) and the trigger words live on
// the server (src/notifications.js); it sends a "notify" event per message to show. While the page
// is hidden that becomes a system notification (permission needed), otherwise a toast.
const NOTIFY_MODES = [['off', 'Mati'], ['all', 'Semua pesan'], ['triggers', 'Hanya trigger word']];
const baseTitle = document.title;
let unseenNotify = 0;

function notifySupported() {
  return 'Notification' in window && window.isSecureContext;
}

function renderNotifyPermission() {
  const button = $('notify-permission');
  const text = $('notify-permission-text');
  if (!notifySupported()) {
    text.textContent = 'Browser ini tidak mendukung notifikasi (butuh HTTPS). Notifikasi hanya muncul di halaman.';
    button.hidden = true;
    return;
  }
  const permission = Notification.permission;
  text.textContent = permission === 'granted' ? 'Notifikasi browser aktif.'
    : permission === 'denied' ? 'Notifikasi diblokir. Izinkan lewat pengaturan situs di browser.'
      : 'Notifikasi browser belum diizinkan.';
  button.hidden = permission !== 'default';
}

$('notify-permission').addEventListener('click', async () => {
  if (!notifySupported()) return;
  await Notification.requestPermission().catch(() => {});
  renderNotifyPermission();
});

async function loadNotify() {
  renderNotifyPermission();
  $('notify-status').textContent = 'Memuat…';
  try {
    renderNotify(await api('/api/notify-settings'));
  } catch (error) {
    $('notify-status').textContent = `Gagal memuat notifikasi. ${error.message}`;
  }
}

function renderNotify({ accounts = [], triggers = [], second = null }) {
  $('notify-status').textContent = second
    ? `Trigger word juga dikirim ke WhatsApp akun utama oleh worker #${second.id} (second).`
    : 'Belum ada worker second yang terhubung: trigger word hanya muncul di browser.';
  const list = $('notify-list');
  list.replaceChildren();
  for (const account of accounts) {
    const row = el('label', 'service-row');
    const name = el('span', '', `${account.name} `);
    if (account.id !== 'me') name.append(el('small', '', `#${account.id}${account.service === 'second' ? ' · second' : ''}`));
    const select = el('select');
    select.setAttribute('aria-label', `Notifikasi ${account.name}`);
    for (const [value, label] of NOTIFY_MODES) select.append(new Option(label, value));
    select.value = account.mode;
    select.addEventListener('change', () => saveNotify({ accounts: { [account.id]: select.value } }, select));
    row.append(name, select);
    list.append(row);
  }
  $('notify-triggers').value = triggers.join('\n');
}

async function saveNotify(body, control) {
  if (control) control.disabled = true;
  displayError('settings-error');
  try {
    renderNotify(await api('/api/notify-settings', { method: 'PUT', body: JSON.stringify(body) }));
    if (body.triggers != null) $('notify-status').textContent = 'Trigger disimpan.';
  } catch (error) {
    displayError('settings-error', error.message);
    loadNotify();
  } finally {
    if (control) control.disabled = false;
  }
}

$('notify-triggers-save').addEventListener('click', () => saveNotify({ triggers: $('notify-triggers').value }, $('notify-triggers-save')));

function showIncomingNotify(payload) {
  const visible = document.visibilityState === 'visible';
  if (visible && payload.workerId === state.workerId && payload.chat === state.chatJid) return; // already on screen
  const title = payload.trigger ? `🔔 ${payload.trigger} · ${payload.chatName}` : payload.chatName;
  const body = `${payload.sender ? `${payload.sender}: ` : ''}${payload.preview || ''}`;
  if (visible) {
    showToast(title, body, payload);
    return;
  }
  unseenNotify += 1;
  document.title = `(${unseenNotify}) ${baseTitle}`;
  if (!notifySupported() || Notification.permission !== 'granted') return;
  const options = {
    body,
    tag: `${payload.workerId}|${payload.chat}`,
    renotify: true,
    icon: '/icon-192.png',
    data: { w: String(payload.workerId), chat: payload.chat }
  };
  const fallback = () => {
    const note = new Notification(title, options);
    note.onclick = () => { window.focus(); openFromNotify(payload.workerId, payload.chat); note.close(); };
  };
  if (navigator.serviceWorker?.controller) navigator.serviceWorker.ready.then((reg) => reg.showNotification(title, options)).catch(fallback);
  else fallback();
}

function showToast(title, body, payload) {
  const box = $('toasts');
  const toast = el('button', `toast${payload.trigger ? ' trigger' : ''}`);
  toast.type = 'button';
  toast.append(el('strong', '', title), el('span', '', body));
  toast.addEventListener('click', () => { toast.remove(); openFromNotify(payload.workerId, payload.chat); });
  box.append(toast);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(() => toast.remove(), payload.trigger ? 12_000 : 6000);
}

async function openFromNotify(workerId, chat) {
  const id = workerId === 'me' ? 'me' : Number(workerId);
  if (!state.workers.some((item) => item.id === id)) return;
  if (state.workerId !== id) await selectWorker(id);
  await openChat(chat);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  unseenNotify = 0;
  document.title = baseTitle;
});
navigator.serviceWorker?.addEventListener('message', (event) => {
  if (event.data?.type === 'open-chat') openFromNotify(event.data.w, event.data.chat);
});

// ---------- worker service switch ----------
async function loadServices() {
  const list = $('service-list');
  $('service-status').textContent = 'Memuat worker…';
  list.replaceChildren();
  try {
    const data = await api('/api/worker-services');
    renderServices(data);
  } catch (error) {
    $('service-status').textContent = `Gagal memuat service. ${error.message}`;
  }
}

function renderServices({ services = [], workers = [] }) {
  const list = $('service-list');
  list.replaceChildren();
  $('service-status').textContent = workers.length ? '' : 'Belum ada worker. Tambah lewat ,jadibot.';
  for (const worker of workers) {
    const row = el('div', 'service-row');
    const name = el('span', '', `${worker.name || prettyNumber(worker.phone)} `);
    name.append(el('small', '', `#${worker.id}`));
    const defaults = defaultCommandsToggle(worker);
    const select = el('select');
    select.setAttribute('aria-label', `Service worker #${worker.id}`);
    select.append(new Option('Tanpa service', ''));
    for (const service of services) select.append(new Option(service.name, service.name));
    select.value = worker.service || '';
    select.addEventListener('change', () => changeService(worker, select));
    const remove = el('button', 'icon-btn');
    remove.type = 'button';
    remove.title = `Hapus worker #${worker.id}`;
    remove.setAttribute('aria-label', `Hapus worker ${worker.name || prettyNumber(worker.phone)}`);
    remove.append(icon(TRASH_ICON));
    remove.addEventListener('click', (event) => { event.preventDefault(); openDeleteWorker(worker); });
    row.append(name, defaults, select, remove);
    list.append(row);
  }
}

// "Cmd default": lets a worker with a service (and people in chats it opened with ,allow here on)
// use the default commands (,s, ,sb, ,m, ,dl …). A worker without a service always has them.
function defaultCommandsToggle(worker) {
  const label = el('label', 'default-cmd');
  const box = el('input');
  box.type = 'checkbox';
  box.checked = Boolean(worker.defaultCommands);
  // The "second" service has no commands at all.
  const locked = () => !worker.service || worker.service === 'second';
  box.disabled = locked();
  label.title = worker.service === 'second' ? 'Service second tidak punya command.' : worker.service
    ? 'Command default (,s, ,sb, ,m, ,dl, ,ai …) untuk worker ini dan chat yang dibuka dengan ,allow here on.'
    : 'Worker tanpa service selalu memakai command default.';
  label.append(box, el('span', '', 'Cmd default'));
  box.addEventListener('change', async () => {
    const enabled = box.checked;
    box.disabled = true;
    displayError('settings-error');
    try {
      await api(`/api/worker-services/${worker.id}`, { method: 'PUT', body: JSON.stringify({ defaultCommands: enabled }) });
      worker.defaultCommands = enabled;
      $('service-status').textContent = `Command default ${workerName(worker)} ${enabled ? 'aktif' : 'mati'}.`;
    } catch (error) {
      box.checked = !enabled;
      displayError('settings-error', error.message);
    } finally {
      box.disabled = locked();
    }
  });
  return label;
}

async function changeService(worker, select) {
  const previous = worker.service || '';
  const next = select.value;
  select.disabled = true;
  displayError('settings-error');
  try {
    await api(`/api/worker-services/${worker.id}`, { method: 'PUT', body: JSON.stringify({ service: next || null }) });
    worker.service = next || null;
    const records = (name) => name === 'important';
    const message = next === 'second'
      ? `${workerName(worker)} sekarang hanya mengumpulkan stiker dan mengirim notifikasi. Log lama tetap tersimpan.`
      : records(next) && !records(previous)
      ? `${workerName(worker)} mulai dicatat lagi.`
      : records(previous) && !records(next) ? `${workerName(worker)} berhenti dicatat. Log lama tetap tersimpan.` : 'Service disimpan.';
    // Re-read: the "Cmd default" box depends on the service.
    await loadServices();
    $('service-status').textContent = message;
    await refreshWorkers();
    loadNotify();
  } catch (error) {
    select.value = previous;
    displayError('settings-error', error.message);
  } finally {
    select.disabled = false;
  }
}

// The tab list holds only workers that are recorded; after a service change it is re-read, and
// if the open worker left it, the first remaining tab is opened.
async function refreshWorkers() {
  const data = await api('/api/workers');
  state.workers = data.workers;
  renderTabs();
  if (state.workers.some((item) => item.id === state.workerId)) { renderWorkerCard(); return; }
  if (state.workers.length) {
    const first = state.workers[0];
    $('settings-title').textContent = `Pengaturan · ${workerName(first)}`;
    await selectWorker(first.id);
    loadSettings(first.id);
  }
}

$('retention').addEventListener('change', async (event) => {
  const control = event.target;
  const enabled = control.checked;
  const workerId = state.workerId;
  control.disabled = true;
  displayError('settings-error');
  try {
    await api(`/api/w/${workerId}/retention`, { method: 'PUT', body: JSON.stringify({ enabled }) });
    if (enabled) await loadChats();
    await loadSettings(workerId);
  } catch (error) {
    control.checked = !enabled;
    control.disabled = false;
    displayError('settings-error', error.message);
  }
});

// Delete one worker (trash icon in "Service worker"): its WhatsApp session, chat log, media and
// stickers. Confirmed by typing the worker's name. The server then renumbers the rest 1, 2, 3, ...
function openDeleteWorker(worker) {
  purgeTarget = { id: worker.id, name: workerName(worker) };
  $('purge-description').textContent = `Worker ${purgeTarget.name} (#${worker.id}) dihapus permanen: sesi WhatsApp, semua pesan, media, foto profil, dan stikernya. Nomor worker lain diurutkan ulang.`;
  $('purge-name').textContent = purgeTarget.name;
  $('purge-confirm').value = '';
  $('purge-submit').disabled = true;
  displayError('purge-error');
  $('purge-dialog').showModal();
}
$('purge-confirm').addEventListener('input', () => {
  $('purge-submit').disabled = $('purge-confirm').value !== purgeTarget?.name;
});
$('purge-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const target = purgeTarget;
  if (!target || $('purge-confirm').value !== target.name || $('purge-submit').disabled) return;
  $('purge-submit').disabled = true;
  $('purge-confirm').disabled = true;
  try {
    await api(`/api/worker-services/${target.id}`, { method: 'DELETE' });
    $('purge-dialog').close();
    purgeTarget = null;
    // Ids were renumbered on the server: reload both lists and reopen a tab that still exists.
    await loadServices();
    const data = await api('/api/workers');
    state.workers = data.workers;
    const next = state.workers.find((item) => item.id === 'me' && state.workerId === 'me') || state.workers[0];
    if (next) {
      $('settings-title').textContent = `Pengaturan · ${workerName(next)}`;
      await selectWorker(next.id);
      loadSettings(next.id);
    }
  } catch (error) {
    displayError('purge-error', error.message);
    $('purge-submit').disabled = false;
  } finally {
    $('purge-confirm').disabled = false;
  }
});

// ---------- live ----------
let chatsTimer = null;
let messagesTimer = null;

function connectionStatus(text, { lastUpdate = false, retry = false } = {}) {
  $('live').textContent = text;
  $('reconnect').hidden = !retry;
  if (lastUpdate) $('last-live').textContent = `Terakhir ${fmtTime.format(Date.now())} WIB`;
}

function connectEvents() {
  state.events?.close();
  connectionStatus('Menghubungkan…');
  const source = new EventSource('/api/events');
  state.events = source;
  let opened = false;
  const connected = () => connectionStatus('Terhubung', { lastUpdate: true });
  source.onopen = () => {
    connected();
    loadChats();
    if (opened) refreshLiveMessages();
    opened = true;
  };
  source.onerror = () => {
    connectionStatus(navigator.onLine && source.readyState !== EventSource.CLOSED ? 'Menghubungkan ulang…' : 'Terputus', { retry: true });
    if (navigator.onLine) api('/api/workers').catch(() => {});
  };
  source.addEventListener('heartbeat', connected);
  // A new sticker came in (or one was used / favorited): refresh the panel if it is open.
  source.addEventListener('stickers', () => {
    connected();
    state.stickersStale = true;
    if (!$('sticker-panel').hidden) loadStickers().catch(() => {});
  });
  source.addEventListener('notify', (event) => {
    connected();
    showIncomingNotify(JSON.parse(event.data));
  });
  source.addEventListener('message', (event) => {
    connected();
    const payload = JSON.parse(event.data);
    if (payload.workerId !== state.workerId) return;
    clearTimeout(chatsTimer);
    chatsTimer = setTimeout(() => loadChats(), 400);
    if (payload.event?.chat === state.chatJid) {
      clearTimeout(messagesTimer);
      messagesTimer = setTimeout(refreshLiveMessages, 250);
    }
  });
  source.addEventListener('purge', async (event) => {
    connected();
    const payload = JSON.parse(event.data);
    if (payload.workerId !== state.workerId) return;
    const workerId = state.workerId;
    const request = state.chatLoad;
    await loadChats();
    if (workerId === state.workerId && request === state.chatLoad && state.chatJid) {
      if (state.chats.some((chat) => chat.jid === state.chatJid)) openChat(state.chatJid);
      else {
        state.chatJid = null;
        closeChat();
      }
    }
    if (workerId === state.workerId && $('settings').open) loadSettings(workerId);
  });
}

function followSent() {
  state.followSentUntil = Date.now() + 15_000;
}

async function refreshLiveMessages() {
  if (!state.chatJid || state.history) return;
  const request = state.chatLoad;
  try {
    // Right after a send from here, the new message (recorded a moment later) is always shown.
    await loadMessages({ scroll: Date.now() < (state.followSentUntil || 0) ? 'bottom' : 'auto' });
  } catch (error) {
    if (request === state.chatLoad) showMessageError(error, refreshLiveMessages);
  }
}
$('reconnect').addEventListener('click', () => {
  connectEvents();
  refreshLiveMessages();
});
window.addEventListener('offline', () => connectionStatus('Terputus', { retry: true }));
window.addEventListener('online', () => { if (state.events) $('reconnect').click(); });

async function boot() {
  const data = await api('/api/workers');
  state.workers = data.workers;
  $('login').hidden = true;
  $('app').hidden = false;
  if (!state.workers.length) {
    $('tabs').replaceChildren(el('span', '', 'Belum ada worker dengan service important.'));
    $('open-search').disabled = true;
    $('open-settings').disabled = true;
    chatFeedback('Belum ada worker untuk ditampilkan.');
    connectionStatus('Tidak ada worker');
    return;
  }
  $('open-search').disabled = false;
  $('open-settings').disabled = false;
  $('last-live').textContent = '';
  const saved = Number(localStorage.getItem('iw-worker'));
  const link = new URLSearchParams(location.search);
  if (link.get('w') && link.get('chat')) {
    history.replaceState(null, '', location.pathname);
    await selectWorker(state.workers.some((item) => item.id === saved) ? saved : state.workers[0].id);
    await openFromNotify(link.get('w'), link.get('chat'));
  } else {
    await selectWorker(state.workers.some((item) => item.id === saved) ? saved : state.workers[0].id);
  }
  connectEvents();
}

setInterval(() => {
  if ($('app').hidden) return;
  api('/api/workers').then((data) => { state.workers = data.workers; renderTabs(); renderWorkerCard(); }).catch(() => {});
}, 60_000);

boot().catch((error) => showLogin(error.message === 'Belum login' ? '' : error.message));

// ---------- composer ----------
// Plain text/media goes out from the account of this tab ('me' = main account, or the worker).
// A command (",s", ",stimpa" …) is not sent: it runs on the server and only its result is sent;
// the bot's progress/instruction messages show in the "Log bot" box here instead.
function composeStatus(text, { error = false, paused = false } = {}) {
  const box = $('compose-status');
  box.textContent = text || '';
  box.hidden = !text;
  box.classList.toggle('error', error);
  box.classList.toggle('paused', paused);
}

function setReply(message) {
  state.replyTo = message;
  $('compose-reply').hidden = false;
  $('compose-reply-name').textContent = message.fromMe ? 'Kamu' : nameFor(message.sender, message.pushName);
  $('compose-reply-text').textContent = message.text || kindLabel(message.kind);
  $('compose-text').focus();
}

function clearReply() {
  state.replyTo = null;
  $('compose-reply').hidden = true;
}

function clearFile() {
  state.file = null;
  $('compose-input-file').value = '';
  $('compose-file').hidden = true;
}

function resetComposer() {
  clearReply();
  clearFile();
  $('compose-text').value = '';
  autoGrow();
  $('compose-log').hidden = true;
  composeStatus('');
  closeStickers();
}

// Instruction media (the stimpa canvas) comes back here instead of going to the chat: download it,
// edit it, then send the result with 📎 while the session is open.
function showComposeLog(lines, errors, media = []) {
  const all = [...lines];
  for (const error of errors) if (!all.includes(error)) all.push(error);
  $('compose-log-body').textContent = all.join('\n\n');
  const box = $('compose-log-media');
  box.textContent = '';
  media.forEach((item, index) => {
    const url = `data:${item.mimetype};base64,${item.data}`;
    const figure = el('figure', 'compose-log-figure');
    const img = el('img');
    img.src = url;
    img.alt = item.caption || 'Gambar dari bot';
    const link = el('a', 'btn-plain', 'Unduh gambar');
    link.href = url;
    link.download = `irobot-${index + 1}.${(item.mimetype.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
    figure.append(img, el('figcaption', '', 'Unduh, edit, lalu kirim hasilnya lewat 📎 di sini (tanpa crop).'), link);
    box.append(figure);
  });
  $('compose-log').hidden = !all.length && !media.length;
  $('compose-log').classList.toggle('error', errors.length > 0);
}

// Measured only while visible: on a hidden chat view scrollHeight is 0, which used to pin the
// box at its padding height (text cut off and covered by the status line below).
function autoGrow() {
  const box = $('compose-text');
  box.style.height = '';
  if (!box.offsetParent || !box.value) return;
  box.style.height = `${Math.min(box.scrollHeight + 2, 160)}px`;
}

async function sendCompose() {
  if (state.sending || !state.chatJid) return;
  const text = $('compose-text').value.trim();
  const file = state.file;
  if (!text && !file) return;
  const path = chatPath();
  const quotedId = state.replyTo?.id || null;
  const isCommand = /^,\S/.test(text);
  state.sending = true;
  $('compose-send').disabled = true;
  composeStatus(isCommand ? '⏳ Menjalankan command…' : '⏳ Mengirim…');
  try {
    const result = file
      ? await api(`${path}/send-media`, {
        method: 'POST',
        body: file,
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name || 'file'),
          'X-Caption': encodeURIComponent(text),
          ...(quotedId ? { 'X-Quoted-Id': encodeURIComponent(quotedId) } : {})
        }
      })
      : await api(`${path}/send`, { method: 'POST', body: JSON.stringify({ text, quotedId }) });
    $('compose-text').value = '';
    autoGrow();
    clearReply();
    clearFile();
    showComposeLog(result.log || [], result.errors || [], result.media || []);
    if (!result.ok) composeStatus(`❌ Gagal: ${(result.errors || [])[0] || 'command gagal'}. Tidak ada yang terkirim.`, { error: true });
    else if (result.session) composeStatus(result.sent?.length ? `✅ Diterima sesi ${result.session}, ${result.sent.length} hasil terkirim.` : `✅ Diterima sesi ${result.session}. Tidak dikirim ke chat.`);
    else if (result.command) composeStatus(result.sent?.length ? `✅ ${result.sent.length} hasil terkirim.` : '✅ Selesai (tidak ada hasil untuk dikirim).');
    else composeStatus(result.deletedForMe ? 'Terkirim dan dihapus untuk saya.' : '');
    followSent();
    refreshLiveMessages().catch(() => {});
  } catch (error) {
    composeStatus(`❌ ${error.message}`, { error: true });
  } finally {
    state.sending = false;
    $('compose-send').disabled = false;
  }
}

$('compose-form').addEventListener('submit', (event) => { event.preventDefault(); sendCompose(); });
$('compose-text').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendCompose(); }
  if (event.key === 'Escape') clearReply();
});
$('compose-text').addEventListener('input', autoGrow);
$('compose-input-file').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (file.size > 64 * 1024 * 1024) { composeStatus('File terlalu besar (maks 64 MB).', { error: true }); clearFile(); return; }
  state.file = file;
  $('compose-file-name').textContent = `📎 ${file.name} · ${formatBytes(file.size)}`;
  $('compose-file').hidden = false;
  $('compose-text').focus();
});
$('compose-reply-cancel').addEventListener('click', clearReply);
$('compose-file-cancel').addEventListener('click', clearFile);
$('compose-log-close').addEventListener('click', () => { $('compose-log').hidden = true; });

// ---------- sticker library ----------
// Stickers received by each Important account (newest 50, the "second" worker 100) plus shared favorites. Any of
// them can be sent from the open tab's account; sending one moves it back to the top of its list.
const STAR = '<path d="M11.5 2.8a.6.6 0 0 1 1 0l2.6 5.3 5.8.8a.6.6 0 0 1 .3 1l-4.2 4.1 1 5.8a.6.6 0 0 1-.8.6L12 17.7l-5.2 2.7a.6.6 0 0 1-.8-.6l1-5.8-4.2-4.1a.6.6 0 0 1 .3-1l5.8-.8Z"/>';

const TRASH_ICON = '<path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>';

async function loadStickers() {
  state.stickers = await api('/api/stickers');
  state.stickersStale = false;
  const tabs = ['favorites', 'gif', ...state.stickers.accounts.map((account) => String(account.id))];
  if (!tabs.includes(state.stickerTab)) state.stickerTab = tabs.includes(String(state.workerId)) ? String(state.workerId) : 'favorites';
  renderStickers();
}

function stickerTabItems(tab) {
  if (tab === 'favorites') return state.stickers.favorites;
  return state.stickers.accounts.find((account) => String(account.id) === tab)?.items || [];
}

function renderStickers() {
  const data = state.stickers;
  if (!data) return;
  const tabs = $('sticker-tabs');
  tabs.replaceChildren();
  const addTab = (key, label, count) => {
    const button = el('button', 'sticker-tab');
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(state.stickerTab === key));
    if (key === 'favorites') button.append(icon(STAR));
    button.append(el('span', '', label));
    if (count !== null) button.append(el('small', '', String(count)));
    button.addEventListener('click', () => { state.stickerTab = key; renderStickers(); });
    tabs.append(button);
  };
  addTab('favorites', 'Favorit', data.favorites.length);
  addTab('gif', 'Cari GIF', null);
  for (const account of data.accounts) addTab(String(account.id), account.name, account.items.length);

  const searching = state.stickerTab === 'gif';
  $('gif-form').hidden = !searching;
  $('sticker-grid').classList.toggle('gif-results', searching);
  if (searching) {
    stopStickerPreview();
    renderGifs();
    return;
  }
  const items = stickerTabItems(state.stickerTab);
  const account = data.accounts.find((item) => String(item.id) === state.stickerTab);
  $('sticker-hint').textContent = state.stickerTab === 'favorites'
    ? 'Favorit tidak ikut terhapus. Tekan bintang pada stiker untuk menambah atau melepasnya.'
    : `Stiker yang diterima ${account?.name || 'akun ini'}: ${items.length} dari ${account?.limit || 50}. Yang terlama terhapus saat ada stiker baru, kecuali yang difavoritkan. Tekan ikon sampah dua kali untuk menghapus dari daftar.`;
  const grid = $('sticker-grid');
  if (!items.length) {
    grid.replaceChildren(el('p', 'sticker-empty', state.stickerTab === 'favorites'
      ? 'Belum ada favorit.'
      : 'Belum ada stiker masuk di akun ini.'));
    return;
  }
  stopStickerPreview();
  grid.replaceChildren(...items.map((item) => {
    const cell = el('div', `sticker-cell${item.favorite ? ' is-favorite' : ''}`);
    const send = el('button', 'sticker-send');
    send.type = 'button';
    send.title = `Kirim stiker${item.sound ? ' (bersuara)' : ''}${item.from ? `, dari ${item.from}` : ''}`;
    const img = el('img');
    img.src = `/api/stickers/${item.id}`;
    img.alt = item.from ? `Stiker dari ${item.from}` : 'Stiker';
    img.loading = 'lazy';
    img.decoding = 'async';
    send.append(img);
    send.addEventListener('click', () => sendSticker(item, send));
    const star = el('button', 'sticker-star');
    star.type = 'button';
    star.setAttribute('aria-pressed', String(Boolean(item.favorite)));
    star.setAttribute('aria-label', item.favorite ? 'Lepas dari favorit' : 'Jadikan favorit');
    star.title = star.getAttribute('aria-label');
    star.append(icon(STAR));
    star.addEventListener('click', () => toggleFavorite(item));
    cell.append(send, star);
    if (account) cell.append(stickerDeleteButton(item, account));
    if (item.sound) cell.append(soundPreviewButton(item));
    return cell;
  }));
}

// Trash on an account's tab: the first press arms it, a second within 3 s removes the sticker from
// that account's list (it sits next to "send", so one stray tap must not delete).
function stickerDeleteButton(item, account) {
  const button = el('button', 'sticker-delete');
  button.type = 'button';
  button.append(icon(TRASH_ICON));
  let timer = null;
  const arm = (on) => {
    clearTimeout(timer);
    timer = on ? setTimeout(() => arm(false), 3000) : null;
    button.classList.toggle('armed', on);
    button.title = on ? 'Tekan lagi untuk menghapus' : `Hapus dari daftar ${account.name}`;
    button.setAttribute('aria-label', button.title);
  };
  arm(false);
  button.addEventListener('click', async () => {
    if (!timer) { arm(true); return; }
    arm(false);
    button.disabled = true;
    try {
      await api(`/api/stickers/${item.id}?account=${encodeURIComponent(account.id)}`, { method: 'DELETE' });
      composeStatus(`Stiker dihapus dari daftar ${account.name}.${item.favorite ? ' Tetap ada di Favorit.' : ''}`);
      await loadStickers();
    } catch (error) {
      button.disabled = false;
      composeStatus(`❌ ${error.message}`, { error: true });
    }
  });
  return button;
}

// ♪ on a sound sticker: plays its audio here without sending it. One preview at a time; pressing
// the playing one again stops it.
const stickerPreview = { audio: null, button: null };
function stopStickerPreview() {
  stickerPreview.audio?.pause();
  if (stickerPreview.button) {
    stickerPreview.button.textContent = '♪';
    stickerPreview.button.classList.remove('playing');
    stickerPreview.button.setAttribute('aria-label', 'Putar suara stiker');
  }
  stickerPreview.audio = null;
  stickerPreview.button = null;
}

function soundPreviewButton(item) {
  const button = el('button', 'sticker-sound', '♪');
  button.type = 'button';
  button.title = 'Dengar suaranya (tidak dikirim)';
  button.setAttribute('aria-label', 'Putar suara stiker');
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    const same = stickerPreview.button === button;
    stopStickerPreview();
    if (same) return;
    const audio = new Audio(`/api/stickers/${item.id}/audio`);
    stickerPreview.audio = audio;
    stickerPreview.button = button;
    button.textContent = '■';
    button.classList.add('playing');
    button.setAttribute('aria-label', 'Hentikan suara stiker');
    audio.addEventListener('ended', () => { if (stickerPreview.audio === audio) stopStickerPreview(); });
    audio.play().catch(() => {
      if (stickerPreview.audio === audio) stopStickerPreview();
      composeStatus('❌ Suara stiker tidak bisa diputar di browser ini.', { error: true });
    });
  });
  return button;
}

// "Cari GIF": one search over KLIPY and GIPHY. A click sends the result as a sticker or a GIF.
const gifs = { query: '', page: 0, items: [], more: false, loading: false, message: '', run: 0 };

function renderGifs() {
  $('sticker-hint').textContent = 'Klik hasil untuk langsung mengirimnya ke chat ini.';
  const grid = $('sticker-grid');
  const cells = gifs.items.map((item) => {
    const cell = el('div', 'sticker-cell');
    const button = el('button', 'sticker-send');
    button.type = 'button';
    button.title = item.title || 'Kirim GIF';
    const img = el('img');
    img.src = `/api/gifs/${item.id}/preview`;
    img.alt = item.title || 'GIF';
    img.loading = 'lazy';
    img.decoding = 'async';
    button.append(img);
    button.addEventListener('click', () => sendGif(item, button));
    cell.append(button, el('span', 'gif-provider', item.provider));
    return cell;
  });
  if (gifs.message) cells.push(el('p', 'sticker-empty', gifs.message));
  if (gifs.more && !gifs.loading) {
    const more = el('button', 'btn gif-more', 'Muat lagi');
    more.type = 'button';
    more.addEventListener('click', () => searchGifs(gifs.page + 1));
    cells.push(more);
  }
  if (!cells.length) cells.push(el('p', 'sticker-empty', 'Ketik kata kunci, misalnya "kucing kaget".'));
  grid.replaceChildren(...cells);
}

async function searchGifs(page = 1) {
  const run = ++gifs.run; // a newer search makes this answer stale
  if (page === 1) {
    gifs.query = $('gif-query').value.trim();
    gifs.items = [];
    gifs.more = false;
  }
  if (!gifs.query) return;
  gifs.loading = true;
  gifs.message = 'Mencari…';
  renderStickers();
  try {
    const data = await api(`/api/gifs?${new URLSearchParams({ q: gifs.query, page })}`);
    if (run !== gifs.run) return;
    const known = new Set(gifs.items.map((item) => item.id));
    gifs.items.push(...data.items.filter((item) => !known.has(item.id)));
    gifs.page = page;
    gifs.more = data.more;
    gifs.message = !data.configured
      ? 'Belum ada API key. Isi KLIPY_API_KEY dan/atau GIPHY_API_KEY di .env, lalu restart bot.'
      : data.failed.length ? `${data.failed.join(', ')} sedang tidak bisa dihubungi.` : (gifs.items.length ? '' : 'Tidak ada hasil.');
  } catch (error) {
    if (run !== gifs.run) return;
    gifs.message = error.message;
  }
  gifs.loading = false;
  renderStickers();
}

async function sendGif(item, button) {
  if (state.sending || !state.chatJid) return;
  const as = $('gif-as').value;
  state.sending = true;
  button.disabled = true;
  composeStatus(as === 'sticker' ? '⏳ Membuat stiker…' : '⏳ Mengirim GIF…');
  try {
    await api(`${chatPath()}/send-gif`, { method: 'POST', body: JSON.stringify({ id: item.id, as, quotedId: state.replyTo?.id || null }) });
    clearReply();
    composeStatus(`${as === 'sticker' ? 'Stiker' : 'GIF'} terkirim.${state.deleteForMe ? ' Dihapus untuk saya.' : ''}`);
    followSent();
    refreshLiveMessages().catch(() => {});
  } catch (error) {
    composeStatus(`❌ ${error.message}`, { error: true });
  } finally {
    state.sending = false;
    button.disabled = false;
  }
}

$('gif-form').addEventListener('submit', (event) => { event.preventDefault(); searchGifs(); });

async function openStickers() {
  $('sticker-panel').hidden = false;
  $('compose-sticker').setAttribute('aria-expanded', 'true');
  $('compose-sticker').classList.add('active');
  if (!state.stickers || state.stickersStale) {
    $('sticker-grid').replaceChildren(el('p', 'sticker-empty', 'Memuat stiker…'));
    try { await loadStickers(); }
    catch (error) { $('sticker-grid').replaceChildren(el('p', 'sticker-empty', `Stiker tidak bisa dimuat: ${error.message}`)); }
  } else {
    renderStickers();
  }
}

function closeStickers() {
  stopStickerPreview();
  $('sticker-panel').hidden = true;
  $('compose-sticker').setAttribute('aria-expanded', 'false');
  $('compose-sticker').classList.remove('active');
}

async function sendSticker(item, button) {
  if (state.sending || !state.chatJid) return;
  state.sending = true;
  button.disabled = true;
  composeStatus('⏳ Mengirim stiker…');
  try {
    await api(`${chatPath()}/send-sticker`, {
      method: 'POST',
      body: JSON.stringify({ sticker: item.id, from: state.stickerTab, quotedId: state.replyTo?.id || null })
    });
    clearReply();
    const suffix = state.deleteForMe ? ' Dihapus untuk saya.' : '';
    composeStatus((item.sound ? 'Stiker bersuara terkirim (tanpa balasan kutipan).' : 'Stiker terkirim.') + suffix);
    followSent();
    refreshLiveMessages().catch(() => {});
  } catch (error) {
    composeStatus(`❌ ${error.message}`, { error: true });
  } finally {
    state.sending = false;
    button.disabled = false;
  }
}

async function toggleFavorite(item) {
  try {
    await api(`/api/stickers/${item.id}/favorite`, { method: 'PUT', body: JSON.stringify({ favorite: !item.favorite }) });
    await loadStickers();
  } catch (error) {
    composeStatus(`❌ ${error.message}`, { error: true });
  }
}

$('compose-sticker').addEventListener('click', () => {
  if ($('sticker-panel').hidden) openStickers();
  else closeStickers();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('sticker-panel').hidden) closeStickers();
});

// Touch: swipe a message to the right to reply to it, like the WhatsApp app.
(() => {
  const pane = $('messages');
  const THRESHOLD = 56;
  let drag = null;
  pane.addEventListener('touchstart', (event) => {
    const row = event.target.closest('.msg');
    drag = row?.replyTo && event.touches.length === 1
      ? { row, x: event.touches[0].clientX, y: event.touches[0].clientY, dx: 0, active: false }
      : null;
  }, { passive: true });
  pane.addEventListener('touchmove', (event) => {
    if (!drag) return;
    const dx = event.touches[0].clientX - drag.x;
    const dy = event.touches[0].clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
      if (dx < 12) return;
      drag.active = true;
      drag.row.classList.add('swiping');
    }
    drag.dx = Math.max(0, Math.min(dx - 12, 80));
    drag.row.style.transform = `translateX(${drag.dx}px)`;
    drag.row.classList.toggle('swipe-ready', drag.dx >= THRESHOLD);
  }, { passive: true });
  const finish = () => {
    if (!drag) return;
    const { row, dx, active } = drag;
    drag = null;
    if (!active) return;
    row.classList.remove('swiping', 'swipe-ready');
    row.style.transform = '';
    if (dx >= THRESHOLD) row.replyTo();
  };
  pane.addEventListener('touchend', finish);
  pane.addEventListener('touchcancel', finish);
})();
