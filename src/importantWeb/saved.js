// /saved: what each ,save holds, previewed (pictures, stickers, video, audio, files, text).
import { $, ICONS, api, bindLogin, button, confirmDialog, el, icon, onUnauthorized, showPanel, toast } from './ui.js';

const fmtDate = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });
let items = [];

onUnauthorized(() => showPanel(false));
const fail = (error) => { if (!error.unauth) toast(error.message, { error: true }); };

const KIND_LABEL = {
  imageMessage: 'Foto', videoMessage: 'Video', audioMessage: 'Audio', stickerMessage: 'Stiker', documentMessage: 'Dokumen'
};

function mediaUrl(saveId, index, download = false) {
  return `/api/saved/${saveId}/entries/${index}${download ? '?download=1' : ''}`;
}

function entryTile(saveId, entry) {
  const tile = el('figure', `saved-tile kind-${entry.kind === 'media' ? (entry.messageType || 'file').replace('Message', '') : entry.kind}`);
  const url = mediaUrl(saveId, entry.index);
  if (entry.kind !== 'media') {
    tile.append(el('p', 'saved-text', entry.text || `(${entry.kind})`));
  } else if (entry.messageType === 'imageMessage' || entry.messageType === 'stickerMessage') {
    const img = el('img');
    img.src = url;
    img.loading = 'lazy';
    img.alt = entry.caption || KIND_LABEL[entry.messageType];
    tile.append(img);
    if (entry.sound) tile.append(el('span', 'saved-badge', 'bersuara'));
  } else if (entry.messageType === 'videoMessage') {
    const video = el('video');
    video.src = url;
    video.preload = 'metadata';
    video.controls = true;
    video.playsInline = true;
    if (entry.animated) { video.muted = true; video.loop = true; }
    tile.append(video);
  } else if (entry.messageType === 'audioMessage') {
    const audio = el('audio');
    audio.src = url;
    audio.preload = 'none';
    audio.controls = true;
    tile.append(el('span', 'saved-doc-name', entry.ptt ? 'Pesan suara' : (entry.fileName || 'Audio')), audio);
  } else {
    const link = el('a', 'saved-doc');
    link.href = mediaUrl(saveId, entry.index, true);
    link.append(el('span', 'saved-doc-ext', (entry.fileName || '').split('.').pop()?.slice(0, 4) || 'file'), el('span', 'saved-doc-name', entry.fileName || 'Dokumen'));
    tile.append(link);
  }
  const label = entry.kind === 'media' ? KIND_LABEL[entry.messageType] || 'File' : 'Teks';
  tile.append(el('figcaption', '', entry.caption ? `${label}: ${entry.caption}` : label));
  return tile;
}

async function fillPreview(item, box) {
  box.replaceChildren(el('p', 'empty-note', 'Memuat isi…'));
  try {
    const detail = await api(`/api/saved/${item.id}`);
    if (!detail.entries.length) {
      box.replaceChildren(el('p', 'empty-note', 'Save ini kosong.'));
      return;
    }
    const grid = el('div', 'saved-grid');
    grid.append(...detail.entries.map((entry) => entryTile(item.id, entry)));
    box.replaceChildren(grid);
  } catch (error) {
    if (!error.unauth) box.replaceChildren(el('p', 'empty-note', `Isi tidak bisa dimuat: ${error.message}`));
  }
}

function saveCard(item) {
  const card = el('details', 'saved-card');
  const summary = el('summary', 'saved-summary');
  const text = el('span', 'row-text');
  const updated = item.updatedAt ? `, diperbarui ${fmtDate.format(new Date(item.updatedAt))}` : '';
  text.append(el('strong', '', item.title), el('small', '', `#${item.id}, ${item.count} item${updated}`));
  summary.append(text, icon(ICONS.chevronDown));
  const body = el('div', 'saved-body');
  const preview = el('div', 'saved-preview');
  const actions = el('div', 'group-actions');
  const copy = button('Salin ,load', 'btn ghost sm', async () => {
    const command = `,load ${item.title}`;
    try { await navigator.clipboard.writeText(command); toast(`Disalin: ${command}`); }
    catch { toast(`Ketik di chat: ${command}`); }
  });
  const send = button('Kirim ke saya', 'btn ghost sm', async () => {
    send.disabled = true;
    try { await api(`/api/saved/${encodeURIComponent(item.id)}/send`, { method: 'POST', body: {} }); toast(`"${item.title}" dikirim ke DM akun utama.`); }
    catch (error) { fail(error); }
    finally { send.disabled = false; }
  });
  const del = button('Hapus', 'btn danger-ghost sm', async () => {
    if (!await confirmDialog({ title: `Hapus save "${item.title}"?`, text: 'Medianya ikut dihapus. Tidak bisa dikembalikan.', action: 'Hapus', danger: true })) return;
    try { await api(`/api/saved/${encodeURIComponent(item.id)}`, { method: 'DELETE' }); toast(`"${item.title}" dihapus.`); await load(); }
    catch (error) { fail(error); }
  });
  actions.append(copy, send, del);
  body.append(preview, actions);
  card.append(summary, body);
  // Previews load when a save is opened, so a long list stays light.
  card.addEventListener('toggle', () => { if (card.open && !preview.childElementCount) fillPreview(item, preview); });
  return card;
}

function render() {
  const query = $('saved-filter').value.trim().toLowerCase();
  const shown = items.filter((item) => !query || item.title.toLowerCase().includes(query) || String(item.id) === query);
  $('saved-summary').textContent = `${items.length} save`;
  const list = $('saved-list');
  if (!items.length) {
    list.replaceChildren(el('p', 'empty-note', 'Belum ada save. Balas pesan atau media di WhatsApp dengan ,save <nama>, kirim isinya, lalu ,end.'));
    return;
  }
  if (!shown.length) {
    list.replaceChildren(el('p', 'empty-note', `Tidak ada save yang cocok dengan "${query}".`));
    return;
  }
  list.replaceChildren(...shown.map(saveCard));
}

async function load() {
  try {
    ({ items } = await api('/api/saved'));
    items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || b.id - a.id);
    showPanel(true);
    render();
  } catch (error) {
    if (!error.unauth) { showPanel(true); fail(error); }
  }
}

$('saved-filter').addEventListener('input', render);

bindLogin(load);
load();
