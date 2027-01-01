import { $, ICONS, api, bindLogin, button, confirmDialog, el, formatBytes, icon, iconButton, onUnauthorized, openMenu, toast } from './ui.js';
import { createStickerPanel } from './sticker-ui.js';
import { createAssistant } from './assistant.js';
import { createStats } from './stats.js';
import { mergeLatest } from './merge.js';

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
  files: [],
  sending: false
};

const TZ = 'Asia/Jakarta';
const fmtTime = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const fmtDay = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ });
const fmtShort = new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: TZ });
const dayKey = (ts) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(ts));

onUnauthorized(() => showLogin());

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

const loadedAvatars = new Set();
function avatar(url, name, seed, size) {
  const box = el('div', 'avatar');
  if (size) { box.style.width = `${size}px`; box.style.height = `${size}px`; }
  box.style.background = colorFor(seed);
  box.textContent = initials(name);
  if (url) {
    const img = new Image();
    img.alt = '';
    // A picture that loaded before is shown at once, so a re-rendered avatar does not flash initials.
    if (loadedAvatars.has(url)) { box.textContent = ''; box.append(img); img.src = url; return box; }
    img.onload = () => { loadedAvatars.add(url); box.textContent = ''; box.append(img); };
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

bindLogin(boot);

$('logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

// ---------- privacy blur (eye icon) ----------
// normal -> chat list blurred -> list and everything in the chat blurred (hover shows) -> normal.
const PRIVACY = [
  { cls: '', label: 'Sembunyikan daftar chat', path: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>' },
  { cls: 'blur-list', label: 'Sembunyikan isi chat (hover untuk melihat)', path: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><path d="M3 3l18 18"/>' },
  { cls: 'blur-list blur-chat', label: 'Tampilkan semua', path: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><path d="M9 9l6 6M15 9l-6 6"/>' }
];
let privacyMode = Number(sessionStorage.getItem('iw-privacy')) || 0;
function applyPrivacy() {
  const mode = PRIVACY[privacyMode];
  $('app').classList.remove('blur-list', 'blur-chat');
  for (const name of mode.cls.split(' ').filter(Boolean)) $('app').classList.add(name);
  const button = $('privacy');
  button.replaceChildren(icon(mode.path));
  button.title = mode.label;
  button.setAttribute('aria-label', mode.label);
  button.setAttribute('aria-pressed', String(privacyMode > 0));
  button.classList.toggle('privacy-all', privacyMode === 2);
  document.querySelectorAll('.peek').forEach((node) => node.classList.remove('peek'));
  sessionStorage.setItem('iw-privacy', String(privacyMode));
}
$('privacy').addEventListener('click', () => { privacyMode = (privacyMode + 1) % PRIVACY.length; applyPrivacy(); });
// Touch has no hover: the first tap on a blurred item only reveals it.
document.addEventListener('click', (event) => {
  if (!privacyMode || !matchMedia('(hover: none)').matches) return;
  const item = event.target.closest?.('.chat-list li, .msg, .sticker-panel img, .sticker-panel canvas, .sticker-panel video, .chat-title, .contact-card, .result-item');
  document.querySelectorAll('.peek').forEach((node) => { if (node !== item) node.classList.remove('peek'); });
  if (item && !item.classList.contains('peek')) { item.classList.add('peek'); event.preventDefault(); event.stopPropagation(); }
}, true);
applyPrivacy();

// ---------- workers ----------
function workerName(worker) {
  return worker.name || prettyNumber(worker.phone) || `Worker #${worker.id}`;
}
const workerInfo = (worker) => [worker.id === 'me' ? '' : `#${worker.id}`, prettyNumber(worker.phone)].filter(Boolean).join(' · ');

// The account switch sits left of the title: the button shows the open account, and a click opens
// a menu with the main account and the workers. Every fresh open starts on the main account.
function accountItem(worker, active) {
  const item = el('button', `account-item${active ? ' active' : ''}`);
  item.type = 'button';
  item.setAttribute('role', 'menuitemradio');
  item.setAttribute('aria-checked', String(active));
  item.dataset.worker = worker.id;
  item.append(avatar(worker.hasAvatar ? `/api/w/${worker.id}/avatar` : '', worker.name || worker.phone, `w${worker.id}`));
  const name = el('span', 'tab-name');
  name.append(el('strong', '', workerName(worker)), el('small', '', workerInfo(worker)));
  item.append(name, el('span', `dot${worker.status === 'online' ? ' online' : ''}`));
  return item;
}

function setAccountMenu(open) {
  $('account-menu').hidden = !open;
  $('account-btn').setAttribute('aria-expanded', String(open));
}

function renderTabs() {
  const named = state.workers.find((item) => item.id === state.workerId);
  const title = named ? workerName(named) : '';
  $('app-title').textContent = title || 'Log chat';
  document.title = title ? `IrOBot · ${title}` : 'IrOBot · Log chat';
  const menu = $('account-menu');
  const current = state.workers.find((item) => item.id === state.workerId);
  const button = $('account-btn');
  button.replaceChildren();
  if (current) {
    button.append(avatar(current.hasAvatar ? `/api/w/${current.id}/avatar` : '', current.name || current.phone, `w${current.id}`));
    button.title = `${workerName(current)} · ganti akun`;
  }
  menu.replaceChildren();
  for (const worker of state.workers) {
    const item = accountItem(worker, worker.id === state.workerId);
    item.title = `${workerName(worker)} · ${workerInfo(worker)} · ${worker.status}`;
    item.addEventListener('click', () => {
      setAccountMenu(false);
      if (worker.id !== state.workerId) selectWorker(worker.id);
    });
    menu.append(item);
  }
}

$('account-btn').addEventListener('click', (event) => {
  event.stopPropagation();
  setAccountMenu($('account-menu').hidden);
});
document.addEventListener('click', (event) => {
  if (!$('account-menu').hidden && !$('account-menu').contains(event.target)) setAccountMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('account-menu').hidden) { setAccountMenu(false); $('account-btn').focus(); }
});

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
const GROUP_ICON = '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>';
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
    const name = el('span', 'name');
    if (chat.isGroup) name.append(icon(GROUP_ICON));
    name.append(el('span', '', chatTitle(chat)));
    top.append(name, el('span', 'time', listTime(chat.lastTs)));
    const bottom = el('div', 'row');
    bottom.append(el('span', 'preview', previewText(chat)));
    if (chat.paused) bottom.append(el('span', 'paused-tag', 'Log mati'));
    if (chat.archived && !state.archiveView) bottom.append(el('span', 'paused-tag', 'Arsip'));
    if (unread) {
      const dot = el('span', 'badge');
      dot.append(el('span', 'sr-only', 'Belum dibaca'));
      bottom.append(dot);
    }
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
  assistantChat(null);
  clearTimeout(messagesTimer);
  $('chat-view').hidden = true;
  $('chat-placeholder').hidden = false;
  $('app').classList.remove('chat-open');
}

// On a phone an open chat fills the screen, so it gets a history entry: the Android back button
// (or gesture) returns to the chat list instead of leaving the page.
const isPhone = matchMedia('(max-width: 760px)');
function leaveChat() {
  const jid = state.chatJid;
  state.chatJid = null;
  closeChat();
  renderChats();
  if (jid) $('chat-list').querySelector(`[data-jid="${CSS.escape(jid)}"]`)?.focus();
}
$('back').addEventListener('click', () => {
  if (history.state?.chatOpen) history.back();
  else leaveChat();
});
window.addEventListener('popstate', () => {
  if (isPhone.matches && !history.state?.chatOpen && $('app').classList.contains('chat-open')) leaveChat();
});

// The chat's tools (date, media, export, log) are one menu under "Menu" in its header.
function toggleChatTools(open) {
  $('chat-tools').classList.toggle('open', open);
  $('chat-tools-toggle').setAttribute('aria-expanded', String(open));
}
$('chat-tools-toggle').addEventListener('click', () => toggleChatTools(!$('chat-tools').classList.contains('open')));
document.addEventListener('pointerdown', (event) => {
  if (!$('chat-tools').classList.contains('open')) return;
  if (event.target.closest('#chat-tools, #chat-tools-toggle')) return;
  toggleChatTools(false);
});
$('chat-tools').addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  toggleChatTools(false);
  $('chat-tools-toggle').focus();
});
// Media and Ekspor open a dialog: the menu closes behind them.
for (const id of ['open-gallery', 'open-stats', 'export-chat']) $(id).addEventListener('click', () => toggleChatTools(false));

createStats({ chatPath: () => (state.chatJid ? chatPath() : null) });

// ---------- AI assistant (read-only, src/importantWeb/assistant.js) ----------
const assistant = createAssistant({
  chatPath: () => (state.chatJid ? chatPath() : null),
  // A [#n] link in an answer: the message itself, loaded around it when it is not on screen. Where
  // the panel covers the chat (narrow screens) it closes first; its conversation stays.
  openMessage: (target) => {
    if (!state.chatJid) return;
    if (!matchMedia('(min-width: 1100px)').matches) assistant.close();
    const jid = target.chat || state.chatJid;
    // A message of a referenced chat: that chat opens, the conversation with the AI stays.
    if (jid !== state.chatJid) {
      assistantKeep = { jid: state.chatJid, name: assistantChatName() };
      openChat(jid, { anchor: { id: target.id, ts: target.ts, chat: jid } });
      return;
    }
    if (jumpTo(target.id)) return;
    openChat(state.chatJid, { anchor: { id: target.id, ts: target.ts, chat: state.chatJid } });
  },
  chatJid: () => state.chatJid,
  listChats: () => state.chats.map((chat) => ({ jid: chat.jid, name: chatTitle(chat), group: chat.jid.endsWith('@g.us') })),
  chatName: () => assistantChatName()
});
function assistantChatName() {
  const chat = state.chats.find((item) => item.jid === state.chatJid);
  return chat ? chatTitle(chat) : '';
}
let assistantKey = null;
let assistantKeep = null; // the chat left by a jump from an AI answer
// Its conversation belongs to one chat: opening another one (or none) starts over.
function assistantChat(jid) {
  const key = jid ? `${state.workerId}|${jid}` : null;
  if (key === assistantKey) return;
  assistantKey = key;
  const from = key ? assistantKeep : null;
  assistantKeep = null;
  assistant.chatChanged({ from });
  if (!key) assistant.close();
}

function chatPath(jid = state.chatJid) {
  return `/api/w/${state.workerId}/chats/${encodeURIComponent(jid)}`;
}

async function openChat(jid, { date = '', anchor = null } = {}) {
  clearTimeout(messagesTimer);
  state.chatLoad += 1;
  const request = state.chatLoad;
  if (state.chatJid !== jid) resetComposer();
  state.chatJid = jid;
  assistantChat(jid);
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
  toggleChatTools(false);
  if (isPhone.matches && !history.state?.chatOpen) history.pushState({ chatOpen: true }, '');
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
$('latest').addEventListener('click', () => {
  if (state.history) { openChat(state.chatJid); return; }
  $('messages').scrollTop = $('messages').scrollHeight;
});
function updateLatest() {
  $('latest').hidden = !state.history && state.pinnedBottom !== false;
}

function showMessageError(error, retry) {
  const box = el('div', 'loader');
  box.setAttribute('role', 'status');
  box.append(el('span', '', `Gagal memuat pesan. ${error.message} `), button('Coba lagi', 'btn ghost sm', retry));
  const pane = $('messages');
  pane.querySelector('.loader')?.remove();
  pane.prepend(box);
}

function renderChatHeader() {
  const chat = state.chats.find((item) => item.jid === state.chatJid) || { jid: state.chatJid };
  const box = $('chat-avatar');
  const pictureUrl = chat.avatarId ? `/api/w/${state.workerId}/avatar/${chat.avatarId}` : '';
  const fresh = avatar(pictureUrl, chatTitle(chat), chat.jid);
  fresh.id = 'chat-avatar';
  // Click the picture to see it full size, like a photo in the chat.
  if (pictureUrl) {
    fresh.classList.add('zoomable');
    fresh.tabIndex = 0;
    fresh.setAttribute('role', 'button');
    fresh.setAttribute('aria-label', 'Lihat foto profil');
    const view = () => { if (fresh.querySelector('img')) openViewer(pictureUrl); };
    fresh.addEventListener('click', view);
    fresh.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); view(); } });
  }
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
}

function renderLogging(on) {
  $('chat-logging').checked = on;
  $('chat-logging-label').textContent = on ? 'Dicatat' : 'Tidak dicatat';
  composeStatus(on ? '' : 'Log chat ini dimatikan, pesan baru tidak dicatat.', { paused: !on });
}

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
    const merged = mergeLatest(state.messages, data.messages, data.hasMore, state.hasMore);
    state.messages = merged.messages;
    state.hasMore = merged.hasMore;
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
    pane.append(button('Muat pesan lebih lama', 'loader btn ghost sm', loadOlder));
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
    pane.append(button(state.loadingNewer === state.chatLoad ? 'Memuat pesan lebih baru…' : 'Muat pesan lebih baru', 'loader btn ghost sm', () => loadNewer()));
  }
  if (scroll === 'bottom' || (scroll === 'auto' && atBottom)) {
    pane.scrollTop = pane.scrollHeight;
    state.pinnedBottom = true;
  } else if (scroll === 'older') pane.scrollTop = pane.scrollHeight - oldHeight + oldTop;
  else pane.scrollTop = oldTop;
  updateLatest();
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
    const open = button(null, 'image-open', () => openViewer(url));
    open.setAttribute('aria-label', 'Buka foto');
    open.append(img);
    bubble.append(open);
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
  info.append(el('strong', '', name), el('small', '', [media.size && formatBytes(media.size), media.mimetype].filter(Boolean).join(' · ')));
  link.append(el('span', 'ext', ext), info);
  bubble.append(link);
  return false;
}

// ⋮ in the sticker's corner: sound sticker -> mp4, animated -> gif, static -> png.
function stickerMenu(media) {
  const sound = Boolean(media.audioId);
  const format = sound ? 'MP4 (dengan audio)' : (media.animated ? 'GIF' : 'PNG');
  const href = `/api/w/${state.workerId}/sticker/${media.id}${sound ? `?audio=${media.audioId}` : ''}`;
  const more = iconButton(ICONS.more, 'Opsi stiker', 'msg-btn sticker-menu-btn', () => openMenu(more, (close) => {
    const link = el('a', 'menu-item');
    link.href = href;
    link.download = '';
    link.append(icon(ICONS.download), el('span', '', `Download ${format}`));
    // Closed a moment later: a link that is no longer on the page does not start its download.
    link.addEventListener('click', () => { toast('Menyiapkan unduhan…'); setTimeout(close); });
    const block = button(null, 'menu-item danger', async () => {
      close();
      const ok = await confirmDialog({
        title: 'Blokir stiker ini?',
        text: 'Terhapus permanen dari semua akun, Favorit, dan sticker pack. Stiker yang sama tidak akan masuk ke daftar lagi. Pesan di chat tidak berubah.',
        action: 'Blokir',
        danger: true
      });
      if (!ok) return;
      try {
        await api(`/api/w/${state.workerId}/sticker/${media.id}/block`, { method: 'POST', body: JSON.stringify({ audio: media.audioId || undefined }) });
        toast('Stiker diblokir.');
        if (!$('sticker-panel').hidden) stickerPanel.changed();
      } catch (failure) {
        if (!failure.unauth) toast(failure.message);
      }
    });
    block.append(icon(ICONS.block), el('span', '', 'Blokir stiker'));
    const box = el('div');
    box.append(link, block);
    return box;
  }, { label: 'Opsi stiker' }));
  return more;
}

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
  const reply = iconButton('<path d="m9 17-5-5 5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>', 'Balas pesan ini', 'msg-btn reply-btn', () => setReply(message));
  row.replyTo = () => setReply(message);
  bubble.append(reply);
  if (!message.fromMe || message.deleted || Date.now() - message.ts > REVOKE_MAX_AGE_MS) return;
  const revoke = iconButton(ICONS.trash, 'Hapus untuk semua orang', 'msg-btn reply-btn revoke-btn', () => deleteForEveryone(message, revoke));
  bubble.append(revoke);
}

async function deleteForEveryone(message, control) {
  const preview = (message.text || kindLabel(message.kind)).slice(0, 80);
  const request = state.chatLoad;
  if (!await confirmDialog({ title: 'Hapus pesan ini untuk semua orang?', text: `"${preview}"\n\nDi arsip web tetap terlihat dengan label deleted.`, action: 'Hapus', danger: true })) return;
  if (request !== state.chatLoad) return;
  control.disabled = true;
  try {
    const { deleted } = await api(`${chatPath()}/delete-message`, { method: 'POST', body: JSON.stringify({ id: message.id }) });
    if (request !== state.chatLoad) return;
    const stored = state.messages.find((item) => item.id === message.id);
    if (stored) stored.deleted = deleted;
    renderMessages('keep');
    composeStatus('Pesan dihapus untuk semua orang.');
  } catch (error) {
    control.disabled = false;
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
  updateLatest();
  if (pane.scrollTop <= 80 && !state.olderError) loadOlder();
  if (state.history && state.hasNewer && !state.newerError && Date.now() - state.lastUserScroll < 1500
    && pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80) loadNewer();
}, { passive: true });

function openViewer(url) {
  $('viewer-image').src = url;
  $('viewer').showModal();
}
$('viewer').addEventListener('click', (event) => { if (event.target === $('viewer')) $('viewer').close(); });
$('viewer').addEventListener('close', () => $('viewer-image').removeAttribute('src'));

// ---------- search, gallery and export ----------
for (const node of document.querySelectorAll('[data-close]')) {
  node.addEventListener('click', () => $(node.dataset.close).close());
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

// Audio and stickers have their own download in the bubble, so "Simpan" is for the rest.
const SAVABLE_KINDS = new Set(['image', 'video', 'gif', 'document']);

function mediaFileName(message) {
  const media = message.media;
  if (media.fileName) return media.fileName;
  const ext = (String(media.mimetype || '').split('/')[1] || 'bin').split(';')[0].replace('jpeg', 'jpg');
  return `${message.kind}-${new Date(message.ts).toISOString().slice(0, 10)}-${message.id.slice(-6)}.${ext}`;
}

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
  const actions = el('div', 'media-tile-actions');
  const jump = button('Buka pesan', 'btn ghost sm', () => {
    $('gallery').close();
    openChat(message.chat, { anchor: message });
  });
  actions.append(jump);
  if (SAVABLE_KINDS.has(message.kind)) {
    const save = el('a', 'btn ghost sm', 'Simpan');
    save.href = mediaUrl(message.media, `?download=1&name=${encodeURIComponent(mediaFileName(message))}`);
    save.download = '';
    actions.append(save);
  }
  const remove = button('Hapus', 'btn sm danger-ghost', async () => {
    const ok = await confirmDialog({
      title: `Hapus ${kindLabel(message.kind).toLowerCase()} ini dari arsip?`,
      text: 'File-nya dihapus permanen dari server. Pesannya tetap ada, ditandai "dihapus dari arsip". Di WhatsApp tidak berubah.',
      action: 'Hapus',
      danger: true
    });
    if (!ok) return;
    remove.disabled = true;
    try {
      await api(`${chatPath(message.chat)}/delete-media`, { method: 'POST', body: JSON.stringify({ id: message.id }) });
      tile.remove();
      toast('Media dihapus dari arsip.');
    } catch (error) {
      remove.disabled = false;
      if (!error.unauth) toast(error.message, { error: true });
    }
  });
  actions.append(remove);
  tile.append(content, el('small', '', `${kindLabel(message.kind)} · ${dayLabel(message.ts)}`), actions);
  return tile;
}

function selectGalleryTab(kind) {
  for (const button of $('gallery-tabs').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.kind === kind));
  }
  loadCollection('gallery', `${chatPath()}/media`, new URLSearchParams({ kind }), galleryTile,
    { empty: 'Belum ada media tersimpan untuk kategori ini.' });
}

function renderMediaSaving(on) {
  $('media-saving').checked = on;
  $('media-saving-label').textContent = on ? 'Media disimpan' : 'Media tidak disimpan';
  $('media-saving-note').hidden = on;
}

$('media-saving').addEventListener('change', async (event) => {
  const enabled = event.target.checked;
  const jid = state.chatJid;
  const workerId = state.workerId;
  event.target.disabled = true;
  renderMediaSaving(enabled);
  try {
    await api(`${chatPath(jid)}/media-saving`, { method: 'PUT', body: JSON.stringify({ enabled }) });
    const chat = workerId === state.workerId && state.chats.find((item) => item.jid === jid);
    if (chat) chat.mediaOff = enabled ? undefined : true;
  } catch (error) {
    if (workerId === state.workerId && jid === state.chatJid) renderMediaSaving(!enabled);
    if (!error.unauth) toast(error.message, { error: true });
  } finally {
    event.target.disabled = false;
  }
});

$('delete-all-media').addEventListener('click', async (event) => {
  const remove = event.currentTarget;
  const path = chatPath();
  const ok = await confirmDialog({
    title: 'Hapus semua media chat ini dari arsip?',
    text: 'Semua foto, video, audio, dokumen, dan stiker di arsip chat ini (semua kategori) dihapus permanen dari server. Pesannya tetap ada, koleksi stiker tidak ikut terhapus, dan WhatsApp tidak berubah.',
    action: 'Hapus semua',
    danger: true
  });
  if (!ok) return;
  remove.disabled = true;
  try {
    const { count } = await api(`${path}/delete-all-media`, { method: 'POST' });
    toast(count ? `${count} media dihapus dari arsip.` : 'Tidak ada media tersimpan di chat ini.');
    if ($('gallery').open && path === chatPath()) selectGalleryTab('');
  } catch (error) {
    if (!error.unauth) toast(error.message, { error: true });
  } finally {
    remove.disabled = false;
  }
});

$('open-gallery').addEventListener('click', () => {
  renderMediaSaving(!state.chats.find((item) => item.jid === state.chatJid)?.mediaOff);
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
  const submit = $('export-submit');
  const params = formParams(form);
  const url = `${chatPath()}/export?${params}`;
  displayError('export-error');
  submit.disabled = true;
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
    submit.disabled = false;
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
  const worker = state.workers.find((item) => item.id === workerId);
  const main = workerId === 'me';
  $('settings-account').textContent = worker ? workerName(worker) : '';
  // The server keeps the 7-day rule per worker only.
  $('retention-help').textContent = main ? 'Hanya tersedia untuk worker. Log akun utama disimpan terus.' : 'Pesan dan media yang lebih lama dari 7 hari dihapus otomatis.';
  $('retention').disabled = true;
  $('settings-usage').hidden = false;
  $('settings-usage').textContent = 'Menghitung penyimpanan…';
  $('usage-list').replaceChildren();
  try {
    const data = await api(`/api/w/${workerId}/settings`);
    if (workerId !== state.workerId || !$('settings').open) return;
    const { messages, media, avatars, other, expiring } = data.breakdown;
    $('retention').checked = data.retention7d;
    $('retention').disabled = main;
    $('retention').dataset.expiring = expiring;
    $('settings-usage').hidden = true;
    for (const [label, value] of [['Penyimpanan terpakai', data.usage], ['Log pesan', messages], ['Media', media], ['Foto profil', avatars], ['Lainnya', other], ['Lebih lama dari 7 hari', expiring]]) {
      const row = el('div', 'kv-row');
      row.append(el('dt', '', label), el('dd', '', formatBytes(value)));
      $('usage-list').append(row);
    }
  } catch (error) {
    $('settings-usage').textContent = `Gagal memuat penyimpanan. ${error.message}`;
  }
}

// One tab per scope: this account, the workers, notifications of all accounts, this browser.
function showSettings(section) {
  for (const node of $('settings').querySelectorAll('[data-section]')) {
    if (node.tagName === 'BUTTON') node.setAttribute('aria-pressed', String(node.dataset.section === section));
    else node.hidden = node.dataset.section !== section;
  }
  displayError('settings-error');
  $('settings').scrollTop = 0;
}
$('settings-tabs').addEventListener('click', (event) => {
  const tab = event.target.closest('button');
  if (tab) showSettings(tab.dataset.section);
});

let purgeTarget = null;
$('open-settings').addEventListener('click', () => {
  const worker = state.workers.find((item) => item.id === state.workerId);
  if (!worker) return;
  showSettings('account');
  $('settings').showModal();
  loadSettings(worker.id);
  loadServices();
  loadTriggers();
});

// ---------- trigger words ----------
// Messages to the workers that contain a trigger word are sent to the main account's WhatsApp by
// the "second" worker (src/notifications.js). The main account itself is not checked.
async function loadTriggers() {
  $('trigger-status').textContent = 'Memuat…';
  try {
    renderTriggers(await api('/api/triggers'));
  } catch (error) {
    $('trigger-status').textContent = `Gagal memuat trigger. ${error.message}`;
  }
}

function renderTriggers({ triggers = [], second = null }) {
  $('trigger-status').textContent = second
    ? `Dikirim ke WhatsApp akun utama oleh worker #${second.id} (second).`
    : 'Belum ada worker second yang terhubung: trigger belum bisa dikirim.';
  $('trigger-words').value = triggers.join(', ');
}

$('trigger-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const control = $('trigger-save');
  control.disabled = true;
  displayError('settings-error');
  try {
    renderTriggers(await api('/api/triggers', { method: 'PUT', body: JSON.stringify({ triggers: $('trigger-words').value }) }));
    $('trigger-status').textContent = 'Trigger disimpan.';
  } catch (error) {
    displayError('settings-error', error.message);
  } finally {
    control.disabled = false;
  }
});

// /?w=<worker>&chat=<jid> opens that chat.
async function openChatLink(workerId, chat, msg = '', ts = 0) {
  const id = workerId === 'me' ? 'me' : Number(workerId);
  if (!state.workers.some((item) => item.id === id)) return;
  if (state.workerId !== id) await selectWorker(id);
  await openChat(chat, msg && ts > 0 ? { anchor: { id: msg, ts, chat } } : {});
}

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
    const name = el('span', 'row-text');
    name.append(el('strong', '', workerName(worker)), el('small', '', workerInfo(worker)));
    const defaults = defaultCommandsToggle(worker);
    const select = el('select');
    select.setAttribute('aria-label', `Service worker #${worker.id}`);
    select.append(new Option('Tanpa service', ''));
    for (const service of services) select.append(new Option(service.name, service.name));
    select.value = worker.service || '';
    select.addEventListener('change', () => changeService(worker, select));
    const remove = iconButton(ICONS.trash, `Hapus worker ${workerName(worker)}`, 'icon-btn danger', () => openDeleteWorker(worker));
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
    ? 'Command default (,s, ,sb, ,m, ,dl …) untuk worker ini dan chat yang dibuka dengan ,allow here on.'
    : 'Worker tanpa service selalu memakai command default.';
  label.append(box, el('span', '', 'Command default'));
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
  const records = (name) => name === 'important';
  if (records(previous) && !records(next) && !await confirmDialog({
    title: `Berhenti mencatat chat ${workerName(worker)}?`,
    text: `${next === 'second' ? 'Worker ini hanya akan mengumpulkan stiker dan mengirim notifikasi.' : 'Chat baru worker ini tidak dicatat di Web UI.'} Log lama tetap tersimpan, dan pencatatan lanjut lagi kalau service dikembalikan ke important.`,
    action: 'Ganti service'
  })) { select.value = previous; return; }
  select.disabled = true;
  displayError('settings-error');
  try {
    await api(`/api/worker-services/${worker.id}`, { method: 'PUT', body: JSON.stringify({ service: next || null }) });
    worker.service = next || null;
    const message = next === 'second'
      ? `${workerName(worker)} sekarang hanya mengumpulkan stiker dan mengirim notifikasi. Log lama tetap tersimpan.`
      : records(next) && !records(previous)
      ? `${workerName(worker)} mulai dicatat lagi.`
      : records(previous) && !records(next) ? `${workerName(worker)} berhenti dicatat. Log lama tetap tersimpan.` : 'Service disimpan.';
    // Re-read: the "Cmd default" box depends on the service.
    await loadServices();
    $('service-status').textContent = message;
    await refreshWorkers();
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
  if (state.workers.some((item) => item.id === state.workerId)) return;
  if (state.workers.length) {
    const first = state.workers[0];
    await selectWorker(first.id);
    loadSettings(first.id);
  }
}

$('retention').addEventListener('change', async (event) => {
  const control = event.target;
  const enabled = control.checked;
  const workerId = state.workerId;
  if (enabled && !await confirmDialog({
    title: 'Aktifkan auto-hapus 7 hari?',
    text: `Pesan dan media yang lebih lama dari 7 hari (sekarang ${formatBytes(control.dataset.expiring)}) langsung dihapus permanen, lalu seterusnya otomatis.`,
    action: 'Aktifkan', danger: true
  })) { control.checked = false; return; }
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
  if (lastUpdate) $('last-live').textContent = ` · terakhir ${fmtTime.format(Date.now())} WIB`;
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
    stickerPanel.changed();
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
    $('account-menu').replaceChildren(el('span', '', 'Belum ada worker dengan service important.'));
    $('open-search').disabled = true;
    $('open-settings').disabled = true;
    chatFeedback('Belum ada worker untuk ditampilkan.');
    connectionStatus('Tidak ada worker');
    return;
  }
  $('open-search').disabled = false;
  $('open-settings').disabled = false;
  $('last-live').textContent = '';
  // Always start on the main account; only a chat link may point at a worker.
  const start = state.workers.some((item) => item.id === 'me') ? 'me' : state.workers[0].id;
  const link = new URLSearchParams(location.search);
  if (link.get('w') && link.get('chat')) {
    history.replaceState(null, '', location.pathname);
    await selectWorker(start);
    await openChatLink(link.get('w'), link.get('chat'), link.get('msg') || '', Number(link.get('t')) || 0);
  } else {
    await selectWorker(start);
  }
  connectEvents();
}

setInterval(() => {
  if ($('app').hidden) return;
  api('/api/workers').then((data) => { state.workers = data.workers; renderTabs(); }).catch(() => {});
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
  assistant.setFocus({ id: message.id, ts: message.ts, name: $('compose-reply-name').textContent, text: $('compose-reply-text').textContent });
}

function clearReply() {
  state.replyTo = null;
  assistant.setFocus(null);
  $('compose-reply').hidden = true;
}

// Attachments waiting to be sent: several files can be queued (picked, or dropped on the chat).
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024; // the same limit as the server (webCompose.js)
const MAX_QUEUED_FILES = 10;

function renderFiles() {
  const list = $('compose-file-list');
  list.replaceChildren();
  for (const file of state.files) {
    const row = el('div', 'compose-file-row');
    row.append(el('span', '', `📎 ${file.name} · ${formatBytes(file.size)}`));
    const remove = iconButton('<path d="M18 6 6 18M6 6l12 12"/>', `Hapus ${file.name}`, 'icon-btn', () => {
      state.files = state.files.filter((item) => item !== file);
      renderFiles();
    });
    row.append(remove);
    list.append(row);
  }
  $('compose-file').hidden = !state.files.length;
  $('compose-file-cancel').hidden = state.files.length < 2;
}

function addFiles(files) {
  const rejected = [];
  for (const file of files) {
    if (!file || !file.size && !file.type && !file.name) continue;
    if (file.size > MAX_UPLOAD_BYTES) { rejected.push(`${file.name} terlalu besar (maks 64 MB)`); continue; }
    if (state.files.length >= MAX_QUEUED_FILES) { rejected.push(`maksimal ${MAX_QUEUED_FILES} file sekali kirim`); break; }
    state.files.push(file);
  }
  renderFiles();
  if (rejected.length) composeStatus(`Tidak ditambahkan: ${rejected.join('; ')}.`, { error: true });
  if (state.files.length) $('compose-text').focus();
}

function clearFile() {
  state.files = [];
  $('compose-input-file').value = '';
  renderFiles();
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
    const link = el('a', 'btn ghost sm', 'Unduh gambar');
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

// While the AI panel is open a message is easily sent to WhatsApp by mistake (typed in the wrong
// box): the first Kirim/Enter only asks, a second one within a few seconds sends.
const SEND_CONFIRM_MS = 6000;
let sendArmed = null; // { text, files, until }

async function sendCompose() {
  if (state.sending || !state.chatJid) return;
  const text = $('compose-text').value.trim();
  const files = [...state.files];
  if (!text && !files.length) return;
  if (assistant.isOpen()) {
    const armed = sendArmed && sendArmed.text === text && sendArmed.files === files.map((file) => file.name).join('|') && Date.now() < sendArmed.until;
    if (!armed) {
      sendArmed = { text, files: files.map((file) => file.name).join('|'), until: Date.now() + SEND_CONFIRM_MS };
      composeStatus('⚠️ Panel AI sedang terbuka. Tekan Kirim atau Enter sekali lagi untuk mengirim pesan ini ke WhatsApp.');
      return;
    }
  }
  sendArmed = null;
  const path = chatPath();
  const quotedId = state.replyTo?.id || null;
  const isCommand = /^,\S/.test(text);
  state.sending = true;
  $('compose-send').disabled = true;
  composeStatus(isCommand ? '⏳ Menjalankan command…' : '⏳ Mengirim…');
  try {
    let result;
    if (files.length) {
      // One request per file; the caption and the quoted message go with the first one.
      const sentFiles = [];
      try {
        for (const [index, file] of files.entries()) {
          if (files.length > 1) composeStatus(`⏳ Mengirim file ${index + 1}/${files.length}…`);
          result = await api(`${path}/send-media`, {
            method: 'POST',
            body: file,
            headers: {
              'Content-Type': file.type || 'application/octet-stream',
              'X-File-Name': encodeURIComponent(file.name || 'file'),
              'X-Caption': encodeURIComponent(index === 0 ? text : ''),
              ...(quotedId && index === 0 ? { 'X-Quoted-Id': encodeURIComponent(quotedId) } : {})
            }
          });
          sentFiles.push(file);
        }
      } catch (error) {
        // What went out is removed from the queue; the rest stays to try again.
        state.files = state.files.filter((file) => !sentFiles.includes(file));
        renderFiles();
        if (sentFiles.length) { $('compose-text').value = ''; autoGrow(); clearReply(); }
        throw new Error(`${sentFiles.length ? `${sentFiles.length} file terkirim, ` : ''}${files[sentFiles.length].name}: ${error.message}`);
      }
    } else {
      result = await api(`${path}/send`, { method: 'POST', body: JSON.stringify({ text, quotedId }) });
    }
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
  addFiles([...(event.target.files || [])]);
  event.target.value = '';
});
// Drag and drop: files dropped anywhere on the open chat join the attachment queue.
const dropZone = $('chat-view');
let dragDepth = 0;
const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
const canDrop = () => Boolean(state.chatJid) && !state.sending && !$('chat-view').hidden;
function endDrag() { dragDepth = 0; $('drop-overlay').hidden = true; }
dropZone.addEventListener('dragenter', (event) => {
  if (!hasFiles(event) || !canDrop()) return;
  event.preventDefault();
  dragDepth += 1;
  $('drop-overlay').hidden = false;
});
dropZone.addEventListener('dragover', (event) => {
  if (!hasFiles(event) || !canDrop()) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
dropZone.addEventListener('dragleave', (event) => {
  if (!hasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('drop-overlay').hidden = true;
});
dropZone.addEventListener('drop', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  endDrag();
  if (canDrop()) addFiles([...event.dataTransfer.files]);
});
// A file dropped outside the chat must not make the browser navigate to it.
window.addEventListener('dragover', (event) => { if (hasFiles(event)) event.preventDefault(); });
window.addEventListener('drop', (event) => { if (hasFiles(event)) { event.preventDefault(); endDrag(); } });
$('compose-reply-cancel').addEventListener('click', clearReply);
$('compose-file-cancel').addEventListener('click', clearFile);
$('compose-log-close').addEventListener('click', () => { $('compose-log').hidden = true; });

// ---------- sticker library ----------
// The panel itself (rail, grid, GIF search, packs) lives in sticker-ui.js; here it only gets a chat
// to send to.
const stickerPanel = createStickerPanel($('sticker-panel'), {
  status: composeStatus,
  // from: 'me', a worker id, or null when the open tab is not an account.
  send: (item, from) => sendFromPanel('send-sticker', { sticker: item.id, from }, {
    busy: '⏳ Mengirim stiker…',
    done: 'Stiker terkirim.'
  }),
  sendGif: (item, as) => sendFromPanel('send-gif', { id: item.id, as }, {
    busy: as === 'sticker' ? '⏳ Membuat stiker…' : '⏳ Mengirim GIF…',
    done: `${as === 'sticker' ? 'Stiker' : 'GIF'} terkirim.`
  })
});

async function sendFromPanel(route, body, { busy, done }) {
  if (state.sending || !state.chatJid) return;
  state.sending = true;
  composeStatus(busy);
  try {
    await api(`${chatPath()}/${route}`, { method: 'POST', body: { ...body, quotedId: state.replyTo?.id || null } });
    clearReply();
    composeStatus(`${done}${state.deleteForMe ? ' Dihapus untuk saya.' : ''}`);
    followSent();
    refreshLiveMessages().catch(() => {});
  } catch (error) {
    composeStatus(`❌ ${error.message}`, { error: true });
  } finally {
    state.sending = false;
  }
}

async function openStickers() {
  $('compose-sticker').setAttribute('aria-expanded', 'true');
  $('compose-sticker').classList.add('active');
  await stickerPanel.open();
}

function closeStickers() {
  stickerPanel.close();
  $('compose-sticker').setAttribute('aria-expanded', 'false');
  $('compose-sticker').classList.remove('active');
}

$('compose-sticker').addEventListener('click', () => {
  if ($('sticker-panel').hidden) openStickers();
  else closeStickers();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]') && !$('sticker-panel').hidden) closeStickers();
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
