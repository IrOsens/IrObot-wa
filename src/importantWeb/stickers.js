// /stickers: the sticker manager. Rail, cells and pack menu come from sticker-ui.js; here are the
// selection with its bulk actions, filter and sort, pack rename/delete and the limit per account.
import { $, api, bindLogin, button, confirmDialog, el, formatBytes, icon, ICONS, onUnauthorized, openMenu, showPanel, toast } from './ui.js';
import { createStickerBrowser, formatCount, PACK_REMOVE_ICON, packNameForm, stickerCount } from './sticker-ui.js';

const LONG_PRESS_MS = 450;
const UNSTAR_ICON = `${ICONS.star}<path d="M3 3l18 18"/>`;
const PACK_ADD_ICON = `${ICONS.folder}<path d="M12 10.5v5M9.5 13h5"/>`;

const selected = new Set();
let anchorId = null; // where a range starts: the last sticker selected on its own

const KINDS = {
  all: () => true,
  still: (item) => !item.animated,
  animated: (item) => item.animated,
  sound: (item) => item.sound
};

const browser = createStickerBrowser({
  notify: toast,
  pickLabel: 'Pilih stiker',
  isSelected: (id) => selected.has(id),
  arrange: (ids) => {
    const { items } = browser.data();
    const kept = ids.filter((id) => KINDS[$('filter-kind').value](items[id]));
    return $('sort-order').value === 'oldest' ? kept.reverse() : kept;
  },
  pick: (item, tab, node, event) => choose(item.id, event.shiftKey),
  onSelect: () => clearSelection(),
  onRender: (tab, ids) => {
    // Only what is on this tab, under this filter, can be selected.
    const visible = new Set(ids);
    for (const id of selected) if (!visible.has(id)) selected.delete(id);
    if (!visible.has(anchorId)) anchorId = null;
    renderHead(tab, ids);
    renderBulkBar(tab);
  }
});
$('sticker-layout').prepend(browser.rail);
$('bulk-bar').before(browser.scroller);

// ---------- selection ----------
function clearSelection() {
  selected.clear();
  anchorId = null;
}

// One sticker on or off, or with range everything from the last one up to it. Only the cells that
// changed are redrawn, so selecting stays quick in a long grid.
function choose(id, range) {
  const ids = browser.shown();
  const changed = [id];
  if (range && anchorId) {
    const [from, to] = [ids.indexOf(anchorId), ids.indexOf(id)].sort((a, b) => a - b);
    for (const item of ids.slice(from, to + 1)) {
      if (selected.has(item)) continue;
      selected.add(item);
      changed.push(item);
    }
  } else {
    if (!selected.delete(id)) selected.add(id);
    anchorId = id;
  }
  browser.updateCells(changed);
  const tab = browser.current();
  renderHead(tab, ids);
  renderBulkBar(tab);
}

// Touch: a long press selects the range from the last chosen sticker (or starts with this one).
let press = null; // { timer, x, y, done }
browser.grid.addEventListener('pointerdown', (event) => {
  clearTimeout(press?.timer);
  press = null;
  const main = event.target.closest('.sticker-main');
  if (event.pointerType !== 'touch' || !main) return;
  const { id } = main.parentElement.dataset;
  press = { x: event.clientX, y: event.clientY, done: false };
  press.timer = setTimeout(() => {
    press.done = true;
    navigator.vibrate?.(15);
    if (anchorId || !selected.has(id)) choose(id, true);
  }, LONG_PRESS_MS);
});
const cancelPress = () => clearTimeout(press?.timer);
browser.grid.addEventListener('pointerup', cancelPress);
browser.grid.addEventListener('pointercancel', cancelPress);
browser.grid.addEventListener('pointermove', (event) => {
  if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelPress();
});
browser.grid.addEventListener('contextmenu', (event) => { if (press) event.preventDefault(); });
// The click that ends a long press must not toggle the sticker again.
browser.grid.addEventListener('click', (event) => {
  if (!press?.done) return;
  press = null;
  event.stopPropagation();
}, { capture: true });

$('select-all').addEventListener('click', () => {
  for (const id of browser.shown()) selected.add(id);
  browser.render();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented || !selected.size || document.querySelector('dialog[open]')) return;
  clearSelection();
  browser.render();
});

// ---------- bulk actions ----------
const chosen = () => browser.shown().filter((id) => selected.has(id));
const bulkCount = el('strong', 'bulk-count');
bulkCount.setAttribute('aria-live', 'polite');
const clear = button('Batal pilih', 'btn ghost sm', () => { clearSelection(); browser.render(); });

function bulkButton(paths, label, onClick, className = '') {
  const node = button(null, `bulk-btn${className}`, onClick);
  node.append(icon(paths), el('span', '', label));
  return node;
}
const bulk = {
  star: bulkButton(ICONS.star, 'Tambah favorit', () => browser.setFavorites(chosen().filter((id) => !browser.data().items[id].favorite), true)),
  unstar: bulkButton(UNSTAR_ICON, 'Lepas favorit', () => browser.setFavorites(chosen().filter((id) => browser.data().items[id].favorite), false, { ask: true })),
  pack: bulkButton(PACK_ADD_ICON, 'Tambah ke pack', () => browser.openStickerMenu(bulk.pack, chosen(), { bulk: true })),
  unpack: bulkButton(PACK_REMOVE_ICON, 'Keluarkan dari pack', () => browser.removeFromPack(browser.current().pack, chosen())),
  remove: bulkButton(ICONS.trash, 'Hapus', () => browser.removeStickers(chosen()), ' danger'),
  block: bulkButton(ICONS.block, 'Blokir', () => browser.blockStickers(chosen()), ' danger')
};
bulk.pack.setAttribute('aria-haspopup', 'dialog');
const bulkButtons = el('div', 'bulk-buttons');
bulkButtons.append(...Object.values(bulk));
$('bulk-bar').append(bulkCount, clear, bulkButtons);

function renderBulkBar(tab) {
  const { items } = browser.data();
  const favorites = [...selected].filter((id) => items[id].favorite).length;
  $('bulk-bar').hidden = !selected.size;
  document.body.classList.toggle('has-bulk-bar', selected.size > 0);
  browser.grid.classList.toggle('is-selecting', selected.size > 0);
  bulkCount.textContent = `${formatCount(selected.size)} dipilih`;
  bulk.star.disabled = favorites === selected.size;
  bulk.unstar.disabled = !favorites;
  bulk.unpack.hidden = !tab.pack;
}

// ---------- heading ----------
function renderHead(tab, ids) {
  const { all, bytes, limit } = browser.data();
  $('sticker-summary').textContent = `${stickerCount(all.length)}, ${formatBytes(bytes)}`;
  $('sticker-main').setAttribute('aria-label', tab.name);
  $('tab-name').textContent = tab.name;
  $('tab-count').textContent = ids.length === tab.ids.length ? stickerCount(ids.length) : `${formatCount(ids.length)} dari ${stickerCount(tab.ids.length)}`;
  $('pack-rename').hidden = $('pack-delete').hidden = !tab.pack;
  $('select-all').disabled = ids.length === selected.size;
  $('limit-label').textContent = limit ? `Batas: ${formatCount(limit)} per akun` : 'Tanpa batas';
  $('limit-open').setAttribute('aria-label', `Maksimal stiker per akun: ${limit ? formatCount(limit) : 'tanpa batas'}. Ubah`);
}
$('filter-kind').addEventListener('change', browser.render);
$('sort-order').addEventListener('change', browser.render);

$('pack-rename').append(icon(ICONS.pencil));
$('pack-rename').addEventListener('click', () => {
  const { name, pack } = browser.current();
  openMenu($('pack-rename'), (close) => {
    const box = el('div', 'menu-form');
    box.append(el('h2', 'menu-title', 'Ganti nama pack'), packNameForm({
      value: name,
      submit: async (next) => {
        await api(`/api/sticker-packs/${pack}`, { method: 'PUT', body: { name: next } });
        close();
        toast('Nama pack diganti.');
        await browser.refresh();
      }
    }));
    return box;
  }, { label: 'Ganti nama pack' });
});

$('pack-delete').append(icon(ICONS.trash));
$('pack-delete').addEventListener('click', async () => {
  const { key, name, pack, ids } = browser.current();
  const ok = await confirmDialog({
    title: `Hapus pack "${name}"?`,
    text: browser.lastPlaceText(key, ids) || 'Stikernya tetap ada di koleksi.',
    action: 'Hapus pack',
    danger: true
  });
  if (!ok) return;
  if (await browser.change(() => api(`/api/sticker-packs/${pack}`, { method: 'DELETE' }), `Pack "${name}" dihapus.`)) browser.select('all');
});

// ---------- limit per account ----------
$('limit-open').prepend(icon(ICONS.settings));
$('limit-open').addEventListener('click', () => {
  const { all, bytes, limit } = browser.data();
  const form = el('form', 'menu-form limit-form');
  const label = el('label', '', 'Maksimal stiker per akun');
  const input = el('input', 'field');
  input.type = 'number';
  input.min = 1;
  input.step = 1;
  input.inputMode = 'numeric';
  input.placeholder = 'Tanpa batas';
  input.value = limit ?? '';
  label.append(input);
  const error = el('p', 'menu-error');
  error.setAttribute('role', 'alert');
  const save = el('button', 'btn', 'Simpan');
  form.append(
    el('h2', 'menu-title', 'Batas koleksi'),
    el('p', 'limit-usage', `Terpakai ${stickerCount(all.length)}, ${formatBytes(bytes)}.`),
    label,
    el('p', 'limit-help', 'Kosongkan untuk tanpa batas. Jika penuh, stiker terlama di akun itu dihapus. Favorit dan isi sticker pack tidak pernah ikut terhapus.'),
    error, save
  );
  const close = openMenu($('limit-open'), form, { label: 'Batas koleksi' });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    save.disabled = true;
    try {
      const { value } = input;
      const { removes } = value ? await api(`/api/stickers/limit?preview=${value}`) : { removes: 0 };
      if (removes && !await confirmDialog({
        title: `Hapus ${stickerCount(removes)} terlama?`,
        text: `Batas ${formatCount(Number(value))} per akun menghapus ${stickerCount(removes)} secara permanen. Favorit dan isi sticker pack tetap ada.`,
        action: 'Terapkan batas',
        danger: true
      })) return;
      const { removed } = await api('/api/stickers/limit', { method: 'PUT', body: { limit: value } });
      close();
      toast(`${value ? `Batas ${formatCount(Number(value))} stiker per akun disimpan.` : 'Koleksi sekarang tanpa batas.'}${removed ? ` ${stickerCount(removed)} dihapus.` : ''}`);
      await browser.refresh();
    } catch (failure) {
      if (!failure.unauth) error.textContent = failure.message;
    } finally {
      save.disabled = false;
    }
  });
});

// ---------- login and live updates ----------
let events = null;
function connect() {
  let opened = false;
  events?.close();
  events = new EventSource('/api/events');
  events.addEventListener('stickers', () => browser.refresh());
  events.addEventListener('open', () => {
    if (opened) browser.refresh(); // back after a lost connection: something may have been missed
    opened = true;
  });
}

onUnauthorized(() => {
  events?.close();
  showPanel(false);
});

async function start() {
  $('login').hidden = true;
  await browser.refresh();
  if (!$('login').hidden) return; // the session is gone: onUnauthorized asked for the key
  showPanel(true);
  connect();
}

bindLogin(start);
start();
