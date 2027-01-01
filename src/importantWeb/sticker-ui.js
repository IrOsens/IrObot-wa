// The sticker collection, shared by the panel in a chat (createStickerPanel) and the /stickers page:
// the rail of tabs (Semua, Favorit, accounts, packs), the grid and the ⋮ menu with its sticker packs.
import { accountInitials, api, button, confirmDialog, el, icon, iconButton, ICONS, openMenu } from './ui.js';

const CHUNK = 120; // cells added to the grid each time its end comes near
const TAB_KEY = 'stickerTab';
const PACK_NAME_MAX = 60;
export const PACK_REMOVE_ICON = `${ICONS.folder}<path d="M9.5 13h5"/>`;

export const formatCount = (value) => value.toLocaleString('id-ID');
export const stickerCount = (value) => `${formatCount(value)} stiker`;

// Makes parent's children exactly these nodes, moving as few as possible: scroll position, focus and
// anything typed inside them stay.
function reconcile(parent, nodes) {
  const focused = parent.contains(document.activeElement) ? document.activeElement : null;
  const wanted = new Set(nodes);
  for (const child of [...parent.children]) if (!wanted.has(child)) child.remove();
  let next = parent.firstElementChild;
  for (const node of nodes) {
    if (node === next) next = next.nextElementSibling;
    else parent.insertBefore(node, next);
  }
  if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
}

function setLabel(node, label) {
  node.title = label;
  node.setAttribute('aria-label', label);
}

function picture(src, alt = '') {
  const img = el('img');
  img.src = src;
  img.alt = alt;
  img.loading = 'lazy';
  img.decoding = 'async';
  return img;
}

// Every sticker is shown as a still (its first frame); only the ones around the mouse play. The
// still is drawn once per sticker, small, and kept as an object URL (the newest STILL_KEEP).
const STILL_KEEP = 800;
const STILL_SIZE = 256;
const STILL_PARALLEL = 4;
const stills = new Map(); // id -> Promise<url>
const stillQueue = [];
let stillRunning = 0;

function stillPump() {
  while (stillRunning < STILL_PARALLEL && stillQueue.length) {
    const { id, resolve } = stillQueue.shift();
    stillRunning += 1;
    makeStill(id).then(resolve, () => resolve(`/api/stickers/${id}`)).finally(() => { stillRunning -= 1; stillPump(); });
  }
}

async function makeStill(id) {
  const response = await fetch(`/api/stickers/${id}`);
  if (!response.ok) throw new Error('sticker');
  const bitmap = await createImageBitmap(await response.blob()); // an animated picture decodes as its first frame
  const scale = Math.min(1, STILL_SIZE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('sticker');
  return URL.createObjectURL(blob);
}

function stillUrl(id) {
  let promise = stills.get(id);
  if (promise) {
    stills.delete(id); // newest last
    stills.set(id, promise);
    return promise;
  }
  promise = new Promise((resolve) => { stillQueue.push({ id, resolve }); stillPump(); });
  stills.set(id, promise);
  while (stills.size > STILL_KEEP) {
    const [oldId, old] = stills.entries().next().value;
    stills.delete(oldId);
    old.then((url) => { if (url.startsWith('blob:')) URL.revokeObjectURL(url); });
  }
  return promise;
}

// Shows the still of sticker `id` in img (unless the img has moved on meanwhile).
function showStill(img, id) {
  img.dataset.still = id;
  stillUrl(id).then((url) => { if (img.dataset.still === id && img.dataset.playing !== '1') img.src = url; });
}

// A pack's cover: its first sticker, or a folder while it is empty. Redrawn only when that changes.
function setCover(box, id = '') {
  if (box.dataset.cover === id) return;
  box.dataset.cover = id;
  const cover = id ? picture('') : null;
  if (cover) { cover.removeAttribute('src'); showStill(cover, id); }
  box.replaceChildren(cover || icon(ICONS.folder));
}

// A pack name with its save button. submit(name) may throw: the message shows under the field.
export function packNameForm({ value = '', action = 'Simpan', submit }) {
  const form = el('form', 'pack-form');
  const input = el('input', 'field');
  const save = el('button', 'btn sm', action);
  const error = el('p', 'menu-error');
  input.value = value;
  input.maxLength = PACK_NAME_MAX;
  input.required = true;
  input.placeholder = 'Nama pack';
  input.setAttribute('aria-label', 'Nama pack');
  input.enterKeyHint = 'done';
  input.autocomplete = 'off';
  error.setAttribute('role', 'alert');
  form.append(input, save, error);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    save.disabled = true;
    try { await submit(input.value); }
    catch (failure) { if (!failure.unauth) error.textContent = failure.message; }
    finally { save.disabled = false; }
  });
  return form;
}

// ♪ on a sound sticker plays it here without sending. One at a time; pressing it again stops it.
function createSoundPreview(notify) {
  let playing = null;
  function stop() {
    if (!playing) return;
    playing.audio.pause();
    playing.node.textContent = '♪';
    playing.node.classList.remove('playing');
    setLabel(playing.node, 'Dengar suaranya (tidak dikirim)');
    playing = null;
  }
  function soundButton(id) {
    const node = button('♪', 'sticker-corner sticker-sound', () => {
      const same = playing?.node === node;
      stop();
      if (same) return;
      const audio = new Audio(`/api/stickers/${id}/audio`);
      playing = { node, audio };
      node.textContent = '■';
      node.classList.add('playing');
      setLabel(node, 'Hentikan suara stiker');
      audio.addEventListener('ended', () => { if (playing?.audio === audio) stop(); });
      audio.play().catch(() => {
        if (playing?.audio !== audio) return; // stopped before it started
        stop();
        notify('Suara stiker tidak bisa diputar di browser ini.', { error: true });
      });
    });
    setLabel(node, 'Dengar suaranya (tidak dikirim)');
    return node;
  }
  return { soundButton, stop, stopIfGone: () => { if (playing && !playing.node.isConnected) stop(); } };
}

// The rail and the grid, for the caller to place. Options:
// - notify(text, { error }): where results are told
// - pick(item, tab, node, event): a sticker was clicked; pickLabel names that action
// - gif: adds the "Cari GIF" tab, whose content the caller shows
// - arrange(ids): filter and sort of the open tab
// - isSelected(id): makes every cell selectable (the manager page)
// - onSelect(tab): another tab was opened; onRender(tab, ids): after every drawing
export function createStickerBrowser({ notify, pick, pickLabel, gif = false, arrange = (ids) => ids, isSelected = null, onSelect = () => {}, onRender = () => {} }) {
  let data = null;
  let tabs = [];
  let tabKey = localStorage.getItem(TAB_KEY) || 'all';
  let shown = [];
  let drawn = CHUNK;
  let loads = 0;
  let openedMenu = null; // { refresh } of the pack menu while it is open
  const cells = new Map();
  const tabButtons = new Map();
  const sound = createSoundPreview(notify);

  // ---------- rail ----------
  const rail = el('div', 'sticker-rail');
  const tabList = el('div', 'rail-tabs');
  tabList.setAttribute('role', 'tablist');
  tabList.setAttribute('aria-orientation', 'vertical');
  tabList.setAttribute('aria-label', 'Koleksi stiker');
  const separator = el('span', 'rail-separator');
  separator.setAttribute('aria-hidden', 'true');
  const newPack = iconButton(ICONS.plus, 'Pack baru', 'rail-btn rail-new', () => {
    openMenu(newPack, (close) => {
      const box = el('div', 'menu-form');
      box.append(el('h2', 'menu-title', 'Pack baru'), packNameForm({
        action: 'Buat',
        submit: async (name) => {
          const pack = await createPack(name);
          close();
          select(`pack:${pack.id}`);
        }
      }));
      return box;
    }, { label: 'Pack baru' });
  });
  rail.append(tabList, newPack);

  tabList.addEventListener('keydown', (event) => {
    const at = tabs.findIndex((tab) => tab.key === current().key);
    const to = { ArrowDown: (at + 1) % tabs.length, ArrowUp: (at - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    select(tabs[to].key);
    tabButtons.get(tabs[to].key).focus();
  });

  // The open tab; "Semua" when the remembered one does not exist (any more).
  const current = () => tabs.find((tab) => tab.key === tabKey) || tabs[0];

  function buildTabs() {
    const initials = accountInitials(data.accounts.map((account) => account.name));
    return [
      { key: 'all', name: 'Semua', ids: data.all, icon: ICONS.grid },
      { key: 'favorites', name: 'Favorit', ids: data.favorites, icon: ICONS.star },
      ...(gif ? [{ key: 'gif', name: 'Cari GIF' }] : []),
      ...data.accounts.map((account, index) => ({ key: `account:${account.id}`, name: account.name, ids: account.ids, account: account.id, initials: initials[index] })),
      ...data.packs.map((pack) => ({ key: `pack:${pack.id}`, name: pack.name, ids: pack.ids, pack: pack.id }))
    ];
  }

  function tabButton(tab) {
    let node = tabButtons.get(tab.key);
    if (!node) {
      node = button(null, 'rail-btn', () => select(tab.key));
      node.setAttribute('role', 'tab');
      if (tab.icon) node.append(icon(tab.icon));
      else if (tab.key === 'gif') node.append(el('span', 'rail-gif', 'GIF'));
      else node.append(el('span', tab.pack ? 'pack-cover' : 'rail-initials'));
      tabButtons.set(tab.key, node);
    }
    if (tab.pack) setCover(node.firstChild, tab.ids[0]);
    else if (tab.initials) node.firstChild.textContent = tab.initials;
    const selected = tab.key === current().key;
    setLabel(node, tab.ids ? `${tab.name}, ${stickerCount(tab.ids.length)}` : tab.name);
    node.setAttribute('aria-selected', String(selected));
    node.tabIndex = selected ? 0 : -1;
    return node;
  }

  function select(key) {
    if (!data) return;
    tabKey = key;
    localStorage.setItem(TAB_KEY, key);
    drawn = CHUNK;
    onSelect(current());
    render();
    scroller.scrollTop = 0;
    tabButtons.get(current().key).scrollIntoView({ block: 'nearest' });
  }

  // ---------- grid ----------
  const scroller = el('div', 'sticker-scroll');
  const grid = el('div', 'sticker-grid');
  const note = el('div', 'sticker-empty');
  const end = el('div', 'sticker-end');
  scroller.append(grid, note, end);
  // A cell's picture is loaded only while the cell is near the visible part of the grid, and let go
  // again when it scrolls far away: thousands of (animated) stickers would otherwise stay decoded
  // and animating, which makes a long grid stutter.
  const pictures = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const img = target.querySelector('.sticker-main img');
      if (!img) continue;
      if (isIntersecting) {
        if (img.hasAttribute('src')) continue;
        if (img.dataset.animated === '1') showStill(img, img.dataset.id);
        else img.src = img.dataset.src;
      } else if (img.hasAttribute('src')) {
        img.removeAttribute('src');
        delete img.dataset.playing;
      }
    }
  }, { root: scroller, rootMargin: '800px 0px' });

  // Observing again after each chunk makes it report again when the end is still in reach.
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting || drawn >= shown.length) return;
    drawn += CHUNK;
    drawCells();
  }, { root: scroller, rootMargin: '600px 0px' });

  function showNote(text, action = null) {
    note.hidden = !text;
    note.replaceChildren(el('p', '', text));
    if (action) note.append(action);
  }
  showNote('Memuat stiker…');

  // Hover: a 5x5 block of cells centred on the one under the mouse plays; everything else stays a still.
  let playing = new Set();
  let hoverFrame = 0;
  let pointer = null;
  function setPlaying(next) {
    for (const cell of playing) {
      if (next.has(cell)) continue;
      const img = cell.querySelector('.sticker-main img');
      if (!img) continue;
      delete img.dataset.playing;
      if (img.hasAttribute('src')) showStill(img, img.dataset.id);
    }
    for (const cell of next) {
      if (playing.has(cell)) continue;
      const img = cell.querySelector('.sticker-main img');
      if (!img || img.dataset.animated !== '1' || !img.hasAttribute('src')) continue;
      img.dataset.playing = '1';
      img.src = img.dataset.src;
    }
    playing = next;
  }
  function hoverCells(target) {
    const children = [...grid.children];
    const index = children.indexOf(target);
    const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
    const row = Math.floor(index / columns);
    const col = index % columns;
    const next = new Set();
    for (let dr = -2; dr <= 2; dr += 1) {
      for (let dc = -2; dc <= 2; dc += 1) {
        const c = col + dc;
        if (c < 0 || c >= columns) continue;
        const cell = children[(row + dr) * columns + c];
        if (cell && (row + dr) >= 0) next.add(cell);
      }
    }
    return next;
  }
  grid.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    pointer = event.target.closest?.('.sticker-cell') || null;
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      setPlaying(pointer && pointer.parentNode === grid ? hoverCells(pointer) : new Set());
    });
  });
  grid.addEventListener('pointerleave', () => { pointer = null; setPlaying(new Set()); });
  scroller.addEventListener('scroll', () => { if (playing.size) setPlaying(new Set()); }, { passive: true });

  function buildCell(id) {
    const node = el('div', 'sticker-cell');
    node.dataset.id = id;
    const item = data.items[id];
    const main = button(null, 'sticker-main', (event) => pick({ id, ...data.items[id] }, current(), main, event));
    setLabel(main, `${pickLabel}${item.sound ? ' (bersuara)' : ''}${item.from ? `, dari ${item.from}` : ''}`);
    const img = el('img');
    img.alt = '';
    img.decoding = 'async';
    img.dataset.src = `/api/stickers/${id}`;
    img.dataset.id = id;
    if (item.animated) img.dataset.animated = '1';
    main.append(img);
    pictures.observe(node);
    const star = iconButton(ICONS.star, 'Favorit', 'sticker-corner sticker-star', () => setFavorites([id], !data.items[id].favorite));
    const more = iconButton(ICONS.more, 'Menu stiker', 'sticker-corner sticker-more', () => openStickerMenu(more, [id]));
    more.setAttribute('aria-haspopup', 'dialog');
    node.append(main);
    if (isSelected) {
      const mark = el('span', 'sticker-check');
      mark.append(icon(ICONS.check));
      node.append(mark);
    }
    node.append(star);
    if (item.sound) node.append(sound.soundButton(id));
    node.append(more);
    const update = () => {
      const { favorite } = data.items[id];
      node.classList.toggle('is-favorite', favorite);
      star.setAttribute('aria-pressed', String(favorite));
      setLabel(star, favorite ? 'Lepas dari Favorit' : 'Jadikan favorit');
      if (!isSelected) return;
      node.classList.toggle('is-selected', isSelected(id));
      main.setAttribute('aria-pressed', String(isSelected(id)));
    };
    return { node, update };
  }

  function drawCells() {
    const ids = shown.slice(0, drawn);
    const wanted = new Set(ids);
    for (const [id, cell] of cells) {
      if (wanted.has(id)) continue;
      pictures.unobserve(cell.node);
      cells.delete(id);
    }
    for (const id of ids) {
      if (!cells.has(id)) cells.set(id, buildCell(id));
      cells.get(id).update();
    }
    reconcile(grid, ids.map((id) => cells.get(id).node));
    sound.stopIfGone();
    observer.unobserve(end);
    if (drawn < shown.length) observer.observe(end);
  }

  function emptyText(tab) {
    if (tab.ids.length) return 'Tidak ada stiker jenis ini di sini.';
    if (tab.key === 'favorites') return 'Belum ada favorit. Tekan bintang pada stiker untuk menyimpannya di sini.';
    if (tab.pack) return 'Pack ini masih kosong. Tekan titik tiga pada stiker, lalu pilih pack ini.';
    if (tab.key === 'all') return 'Belum ada stiker. Stiker yang diterima akun utama dan worker, juga yang dikirim worker, muncul di sini.';
    return `Belum ada stiker di daftar ${tab.name}.`;
  }

  function render() {
    if (!data) return;
    const tab = current();
    const nodes = tabs.map(tabButton);
    const firstPack = tabs.findIndex((item) => item.pack);
    nodes.splice(firstPack < 0 ? nodes.length : firstPack, 0, separator);
    reconcile(tabList, nodes);
    shown = tab.ids ? arrange(tab.ids) : [];
    scroller.hidden = !tab.ids;
    showNote(tab.ids && !shown.length ? emptyText(tab) : '');
    onRender(tab, shown);
    drawCells();
    openedMenu?.refresh();
  }

  // ---------- data ----------
  async function load() {
    const run = ++loads;
    const fresh = await api('/api/stickers');
    if (run !== loads) return; // a newer load is on its way
    data = fresh;
    tabs = buildTabs();
    for (const key of tabButtons.keys()) if (!tabs.some((tab) => tab.key === key)) tabButtons.delete(key);
    render();
  }

  // Resolves to whether the collection is up to date; a failed refresh keeps what is shown.
  async function refresh() {
    try {
      await load();
      return true;
    } catch (error) {
      if (!data && !error.unauth) showNote(`Stiker tidak bisa dimuat: ${error.message}`, button('Coba lagi', 'btn ghost sm', refresh));
      return false;
    }
  }

  const bulk = (action, ids, extra = {}) => api('/api/stickers/bulk', { method: 'POST', body: { action, ids, ...extra } });

  // Runs a change, tells the result and reloads. Resolves to false when it failed.
  async function change(request, text) {
    try {
      const result = await request();
      notify(typeof text === 'function' ? text(result) : text);
      await load();
      return true;
    } catch (error) {
      if (!error.unauth) notify(error.message, { error: true });
      return false;
    }
  }

  async function createPack(name, ids = []) {
    const { pack } = await api('/api/sticker-packs', { method: 'POST', body: { name, ids } });
    await load();
    return pack;
  }

  // How many of ids are in no other tab than this one (besides Semua): the server deletes a sticker
  // that leaves its last list.
  function countOnlyIn(key, ids) {
    const elsewhere = new Set(tabs.filter((tab) => tab.ids && tab.key !== 'all' && tab.key !== key).flatMap((tab) => tab.ids));
    return ids.filter((id) => !elsewhere.has(id)).length;
  }

  function lastPlaceText(key, ids) {
    const count = countOnlyIn(key, ids);
    if (!count) return '';
    return ids.length === 1
      ? 'Stiker ini tidak ada di tempat lain, jadi akan terhapus permanen.'
      : `${stickerCount(count)} di antaranya tidak ada di tempat lain dan akan terhapus permanen.`;
  }

  const several = (ids) => (ids.length === 1 ? 'stiker ini' : stickerCount(ids.length));

  // One star needs no question, unless that would delete the sticker; ask always asks.
  async function setFavorites(ids, on, { ask = false } = {}) {
    if (on) return change(() => bulk('favorite', ids), ({ count }) => `${stickerCount(count)} ditambahkan ke Favorit.`);
    const warning = lastPlaceText('favorites', ids);
    if ((ask || warning) && !await confirmDialog({
      title: `Lepas ${several(ids)} dari Favorit?`,
      text: warning || 'Stikernya tetap ada di koleksi.',
      action: 'Lepas favorit',
      danger: Boolean(warning)
    })) return false;
    return change(() => bulk('unfavorite', ids), ({ count }) => `${stickerCount(count)} dilepas dari Favorit.`);
  }

  async function removeFromPack(packId, ids) {
    const pack = data.packs.find((item) => item.id === packId);
    const warning = lastPlaceText(`pack:${packId}`, ids);
    if (warning && !await confirmDialog({ title: `Keluarkan ${several(ids)} dari "${pack.name}"?`, text: warning, action: 'Keluarkan', danger: true })) return false;
    return change(() => bulk('pack-remove', ids, { pack: packId }), ({ count }) => `${stickerCount(count)} dikeluarkan dari "${pack.name}".`);
  }

  // On an account's tab only off that account's list, anywhere else for good.
  async function removeStickers(ids) {
    const tab = current();
    const favorites = ids.filter((id) => data.items[id].favorite).length;
    const packed = ids.filter((id) => data.items[id].packs.length).length;
    const ask = { title: `Hapus ${several(ids)}?`, action: 'Hapus', danger: true };
    if (tab.account !== undefined) {
      ask.title = `Hapus ${several(ids)} dari daftar ${tab.name}?`;
      ask.text = lastPlaceText(tab.key, ids) || 'Hanya hilang dari daftar akun ini.';
      if (favorites || packed) ask.text += ' Yang ada di Favorit dan sticker pack tetap tersimpan di sana.';
    } else {
      ask.text = 'Terhapus permanen dari semua akun, Favorit, dan sticker pack.';
      if (ids.length > 1) {
        if (favorites || packed) ask.text += ` Di antaranya ${formatCount(favorites)} favorit dan ${formatCount(packed)} yang ada di sticker pack.`;
      } else if (favorites || packed) {
        const places = [favorites && 'ada di Favorit', packed && `ada di ${data.items[ids[0]].packs.length} sticker pack`].filter(Boolean);
        ask.text += ` Stiker ini ${places.join(' dan ')}.`;
      }
    }
    if (!await confirmDialog(ask)) return false;
    return change(() => bulk('delete', ids, { account: tab.account ?? 'all' }), ({ count }) => `${stickerCount(count)} dihapus${tab.account === undefined ? '' : ` dari daftar ${tab.name}`}.`);
  }

  // Deleted everywhere, and the same picture is never collected again.
  async function blockStickers(ids) {
    const ok = await confirmDialog({
      title: `Blokir ${several(ids)}?`,
      text: 'Terhapus permanen dari semua akun, Favorit, dan sticker pack. Stiker yang sama tidak akan masuk ke daftar lagi.',
      action: 'Blokir',
      danger: true
    });
    if (!ok) return false;
    return change(() => bulk('block', ids), ({ count }) => `${stickerCount(count)} diblokir dan dihapus.`);
  }

  // ---------- ⋮ menu ----------
  // "Add to playlist" for stickers. For one sticker it also has the favorite and delete actions; for
  // a selection (bulk) only the packs, which then show how many of the stickers they hold.
  function openStickerMenu(anchor, ids, { bulk: forSelection = false } = {}) {
    const tab = current();
    const here = () => ids.filter((id) => data.items[id]);
    const rows = new Map();
    const title = el('h2', 'menu-title', forSelection ? `Tambahkan ${stickerCount(ids.length)} ke pack` : 'Tambahkan ke pack');
    // On touch the title takes the focus, so the keyboard does not cover the list straight away.
    if (window.matchMedia('(hover: none)').matches) {
      title.tabIndex = -1;
      title.autofocus = true;
    }
    const search = el('input', 'field pack-search');
    search.type = 'search';
    search.placeholder = 'Cari pack';
    search.autocomplete = 'off';
    search.setAttribute('aria-label', 'Cari pack');
    const list = el('div', 'pack-list');
    const none = el('p', 'pack-none');
    const error = el('p', 'menu-error');
    error.setAttribute('role', 'alert');

    const menuRow = (paths, label, className, onClick) => {
      const row = button(null, `menu-row${className ? ` ${className}` : ''}`, onClick);
      row.append(icon(paths), el('span', 'menu-label', label));
      return row;
    };
    const newRow = menuRow(ICONS.plus, 'Pack baru', 'pack-new', () => {
      newRow.hidden = true;
      form.hidden = false;
      const input = form.querySelector('input');
      if (!list.contains(none)) input.value = '';
      else input.value = search.value.trim(); // nothing found: probably the name of the new pack
      input.focus();
    });
    const closeForm = () => {
      form.hidden = true;
      newRow.hidden = false;
    };
    const form = packNameForm({
      submit: async (name) => {
        const pack = await createPack(name, here());
        form.reset();
        closeForm();
        search.value = '';
        refreshMenu();
        rows.get(pack.id).focus();
      }
    });
    form.hidden = true;
    // Escape leaves the name field or empties the search first; the next one closes the menu.
    form.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeForm();
      newRow.focus();
    });
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !search.value) return;
      event.preventDefault();
      search.value = '';
      refreshMenu();
    });
    search.addEventListener('input', () => refreshMenu());

    async function togglePack(id, row) {
      const all = row.getAttribute('aria-pressed') === 'true';
      error.textContent = '';
      row.disabled = true;
      try {
        if (all) await removeFromPack(id, here());
        else {
          await bulk('pack-add', here(), { pack: id });
          await load();
        }
      } catch (failure) {
        if (!failure.unauth) error.textContent = failure.message;
      }
      row.disabled = false;
      row.focus({ preventScroll: true });
    }

    function packRow(pack) {
      let row = rows.get(pack.id);
      if (!row) {
        row = button(null, 'menu-row pack-row', () => togglePack(pack.id, row));
        const mark = el('span', 'pack-mark');
        mark.append(icon(ICONS.check));
        const text = el('span', 'menu-label');
        text.append(el('strong'), el('small'));
        row.append(el('span', 'pack-cover'), text, mark);
        rows.set(pack.id, row);
      }
      const stickers = here();
      const inside = stickers.filter((id) => data.items[id].packs.includes(pack.id)).length;
      const partly = inside > 0 && inside < stickers.length;
      setCover(row.querySelector('.pack-cover'), pack.ids[0]);
      row.querySelector('strong').textContent = pack.name;
      row.querySelector('small').textContent = `${stickerCount(pack.ids.length)}${partly ? ` · ${formatCount(inside)} dari ${formatCount(stickers.length)} sudah masuk` : ''}`;
      row.setAttribute('aria-pressed', partly ? 'mixed' : String(inside > 0));
      return row;
    }

    const actions = el('div', 'menu-actions');
    const favorite = menuRow(ICONS.star, '', 'menu-favorite', () => setFavorites(ids, !data.items[ids[0]].favorite));
    if (!forSelection) {
      actions.append(favorite);
      if (tab.pack) actions.append(menuRow(PACK_REMOVE_ICON, 'Keluarkan dari pack ini', '', async () => { if (await removeFromPack(tab.pack, ids)) close(); }));
      actions.append(menuRow(ICONS.trash, tab.account === undefined ? 'Hapus stiker' : `Hapus dari daftar ${tab.name}`, 'danger', async () => { if (await removeStickers(ids)) close(); }));
      actions.append(menuRow(ICONS.block, 'Blokir stiker', 'danger', async () => { if (await blockStickers(ids)) close(); }));
    }

    function refreshMenu() {
      if (!here().length) { close(); return; }
      const query = search.value.trim().toLowerCase();
      const packs = data.packs.filter((pack) => pack.name.toLowerCase().includes(query));
      none.textContent = data.packs.length ? 'Tidak ada pack dengan nama itu.' : 'Belum ada sticker pack.';
      reconcile(list, packs.length ? packs.map(packRow) : [none]);
      if (!forSelection) {
        const on = data.items[ids[0]].favorite;
        favorite.classList.toggle('is-on', on);
        favorite.lastChild.textContent = on ? 'Lepas dari Favorit' : 'Tambah ke Favorit';
      }
    }

    const box = el('div', 'sticker-menu-box');
    box.append(title, search, newRow, form, error, list);
    if (!forSelection) box.append(actions);
    refreshMenu();
    const close = openMenu(anchor, box, { label: title.textContent });
    list.style.minHeight = `${list.offsetHeight}px`; // searching must not make the menu jump
    openedMenu = { refresh: refreshMenu };
    const mine = openedMenu;
    box.closest('dialog').addEventListener('close', () => { if (openedMenu === mine) openedMenu = null; });
  }

  // Redraws only these cells (selection marks), without arranging the whole tab again.
  function updateCells(ids) {
    for (const id of ids) cells.get(id)?.update();
  }

  return {
    rail, scroller, grid, select, render, refresh, updateCells,
    stopSound: sound.stop,
    data: () => data,
    current,
    shown: () => shown,
    openStickerMenu, setFavorites, removeFromPack, removeStickers, blockStickers, change, lastPlaceText
  };
}

// ---------- "Cari GIF" ----------
// One search over KLIPY and GIPHY; a click sends the result as a sticker or as a GIF.
function createGifSearch(sendGif) {
  const box = el('div', 'gif-search');
  const form = el('form', 'gif-form');
  form.setAttribute('role', 'search');
  const query = el('input', 'field');
  query.type = 'search';
  query.maxLength = 100;
  query.placeholder = 'Cari di KLIPY dan GIPHY';
  query.enterKeyHint = 'search';
  query.setAttribute('aria-label', 'Cari GIF');
  const as = el('select', 'field');
  as.setAttribute('aria-label', 'Kirim sebagai');
  as.append(new Option('Stiker', 'sticker'), new Option('GIF', 'gif'));
  form.append(query, as, el('button', 'btn sm', 'Cari'));
  const scroller = el('div', 'sticker-scroll');
  const grid = el('div', 'sticker-grid gif-results');
  const note = el('p', 'sticker-empty', 'Ketik kata kunci, misalnya "kucing kaget".');
  note.setAttribute('role', 'status');
  const more = button('Muat lagi', 'btn ghost sm gif-more', () => search(page + 1));
  more.hidden = true;
  scroller.append(grid, note, more);
  box.append(form, scroller);

  let words = '';
  let page = 0;
  let run = 0;
  const known = new Set();

  function gifCell(item) {
    const cell = el('div', 'sticker-cell');
    const send = button(null, 'sticker-main', async () => {
      send.disabled = true;
      await sendGif(item, as.value);
      send.disabled = false;
    });
    setLabel(send, item.title ? `Kirim ${item.title}` : 'Kirim GIF');
    send.append(picture(`/api/gifs/${item.id}/preview`));
    cell.append(send, el('span', 'gif-provider', item.provider));
    return cell;
  }

  async function search(nextPage = 1) {
    const mine = ++run; // a newer search makes this answer stale
    if (nextPage === 1) {
      words = query.value.trim();
      known.clear();
      grid.replaceChildren();
    }
    more.hidden = true;
    if (!words) return;
    note.textContent = 'Mencari…';
    try {
      const data = await api(`/api/gifs?${new URLSearchParams({ q: words, page: nextPage })}`);
      if (mine !== run) return;
      page = nextPage;
      for (const item of data.items) {
        if (known.has(item.id)) continue;
        known.add(item.id);
        grid.append(gifCell(item));
      }
      more.hidden = !data.more;
      if (!data.configured) note.textContent = 'Belum ada API key. Isi KLIPY_API_KEY atau GIPHY_API_KEY di .env, lalu restart bot.';
      else if (data.failed.length) note.textContent = `${data.failed.join(', ')} sedang tidak bisa dihubungi.`;
      else note.textContent = known.size ? '' : 'Tidak ada hasil.';
    } catch (error) {
      if (mine === run) note.textContent = error.message;
    }
  }
  form.addEventListener('submit', (event) => { event.preventDefault(); search(); });
  return box;
}

// ---------- panel in a chat ----------
// A click sends the sticker. send(item, from): from is the account of the open tab ('me' or a worker
// id), null on the other tabs.
export function createStickerPanel(root, { status, send, sendGif }) {
  let stale = true;
  const name = el('strong');
  const count = el('small');
  const manage = el('a', 'panel-manage', 'Kelola');
  manage.href = '/stickers';
  manage.title = 'Kelola stiker, pack, dan batasnya';
  const gifSearch = createGifSearch(sendGif);
  const main = el('div', 'sticker-main-col');
  main.setAttribute('role', 'tabpanel');
  const browser = createStickerBrowser({
    gif: true,
    notify: (text, { error = false } = {}) => status(error ? `❌ ${text}` : text, { error }),
    pickLabel: 'Kirim stiker',
    pick: async (item, tab, node) => {
      node.disabled = true;
      await send(item, tab.account ?? null);
      node.disabled = false;
    },
    onRender: (tab) => {
      name.textContent = tab.name;
      count.textContent = tab.ids ? stickerCount(tab.ids.length) : '';
      main.setAttribute('aria-label', tab.name);
      gifSearch.hidden = Boolean(tab.ids);
    }
  });
  gifSearch.hidden = true;
  const head = el('div', 'panel-head');
  head.append(name, count, manage);
  main.append(head, browser.scroller, gifSearch);
  root.append(browser.rail, main);

  async function refresh() {
    stale = false;
    if (!await browser.refresh()) stale = true;
  }

  return {
    async open() {
      root.hidden = false;
      if (stale) await refresh();
    },
    close() {
      browser.stopSound();
      root.hidden = true;
    },
    changed() {
      stale = true;
      if (!root.hidden) refresh();
    }
  };
}
