// Shared by every Web UI page: DOM helpers, API calls, toasts, confirm dialogs and menus.
// CSP allows no inline styles or scripts; positions are set through element.style properties.
export const $ = (id) => document.getElementById(id);

export const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

// The theme picked in Pengaturan > Tampilan (kept per browser) applies to every page.
// Guarded because the tests import this module in Node.
const savedTheme = typeof document === 'undefined' ? null : localStorage.getItem('iw-theme');
if (savedTheme === 'light' || savedTheme === 'dark') document.documentElement.dataset.theme = savedTheme;

// Line icon (24×24, stroked) from constant path markup.
export const icon = (paths) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = paths;
  return svg;
};

export const ICONS = {
  star: '<path d="M11.5 2.8a.6.6 0 0 1 1 0l2.6 5.3 5.8.8a.6.6 0 0 1 .3 1l-4.2 4.1 1 5.8a.6.6 0 0 1-.8.6L12 17.7l-5.2 2.7a.6.6 0 0 1-.8-.6l1-5.8-4.2-4.1a.6.6 0 0 1 .3-1l5.8-.8Z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>',
  block: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
  more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  warn: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M4 20h16"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  sticker: '<path d="M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z"/><path d="M15 3v4a2 2 0 0 0 2 2h4"/><path d="M8 13h.01M16 13h.01"/><path d="M10 16.5s.8 1 2 1 2-1 2-1"/>',
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  settings: '<path d="M20 7h-9M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>'
};

export function button(label, className = 'btn', onClick = null) {
  const node = el('button', className, label);
  node.type = 'button';
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

export function iconButton(paths, label, className = 'icon-btn', onClick = null) {
  const node = button(null, className, onClick);
  node.title = label;
  node.setAttribute('aria-label', label);
  node.append(icon(paths));
  return node;
}

// ---------- server ----------
let unauthorized = () => {};
export const onUnauthorized = (handler) => { unauthorized = handler; };

// api(path, { method, body, signal, headers }): body is an object (sent as JSON) or a JSON string.
// A lost session calls the onUnauthorized handler and throws an error with .unauth = true.
export async function api(path, { body, ...options } = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    headers: { 'X-Requested-With': 'iw', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...options.headers }
  });
  if (response.status === 401 && !path.endsWith('/login')) {
    if (!options.signal?.aborted) unauthorized();
    throw Object.assign(new Error('Belum login'), { unauth: true });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

// Login form (#login-form, same ids on every page). done() runs after a successful login; what it
// throws is shown under the form.
export function bindLogin(done) {
  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = event.target.querySelector('button');
    submit.disabled = true;
    $('login-error').textContent = '';
    try {
      await api('/api/login', { method: 'POST', body: { key: $('login-key').value } });
      $('login-key').value = '';
      await done();
    } catch (error) {
      $('login-error').textContent = error instanceof TypeError ? 'Tidak bisa terhubung ke server.' : error.message;
    } finally {
      submit.disabled = false;
    }
  });
}

// Pages built as #login + #panel (dashboard, saved).
export function showPanel(visible) {
  $('login').hidden = visible;
  $('panel').hidden = !visible;
  if (!visible) $('login-key').focus();
}

// ---------- toast ----------
// One look for every page. title is optional; onClick makes the toast a button.
export function toast(text, { title = '', error = false, onClick = null, ms = error ? 6000 : 3500 } = {}) {
  let box = $('toasts');
  if (!box) {
    box = el('div', 'toasts');
    box.id = 'toasts';
    box.setAttribute('aria-live', 'polite');
    box.popover = 'manual';
    document.body.append(box);
  }
  // Shown again for every toast: that puts it above a dialog opened in the meantime.
  if (box.matches(':popover-open')) box.hidePopover();
  box.showPopover();
  const node = el(onClick ? 'button' : 'div', `toast${error ? ' error' : ''}`);
  if (onClick) node.type = 'button';
  if (title) node.append(el('strong', '', title));
  node.append(el('span', '', text));
  node.addEventListener('click', () => { node.remove(); onClick?.(); });
  box.append(node);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(() => { node.remove(); if (!box.childElementCount && box.isConnected) box.hidePopover(); }, ms);
  return node;
}

// ---------- confirm ----------
// Resolves to true only when the action button is pressed (Escape, backdrop and Batal = false).
export function confirmDialog({ title, text = '', action = 'Lanjutkan', danger = false }) {
  return new Promise((resolve) => {
    const dialog = el('dialog', 'settings confirm');
    dialog.setAttribute('aria-label', title);
    const body = el('div', 'settings-body');
    const actions = el('div', 'settings-actions');
    const cancel = button('Batal', 'btn ghost', () => dialog.close());
    const ok = button(action, danger ? 'btn danger' : 'btn', () => dialog.close('ok'));
    actions.append(cancel, ok);
    body.append(el('h2', '', title));
    if (text) body.append(el('p', 'confirm-text', text));
    body.append(actions);
    dialog.append(body);
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'ok'); });
    document.body.append(dialog);
    dialog.showModal();
    (danger ? cancel : ok).focus();
  });
}

// ---------- menu ----------
// A popover beside its anchor on a wide screen, a bottom sheet on a phone (CSS .menu / .menu.sheet).
// content is a node or (close) => node. Closes on Escape, outside press, or when the page resizes to
// the other layout. Returns close().
let closeOpenMenu = null;
export function openMenu(anchor, content, { label = 'Menu' } = {}) {
  closeOpenMenu?.();
  const sheet = window.matchMedia('(max-width: 760px)').matches;
  // A modal <dialog> for both: it sits above other dialogs, traps focus and handles Escape.
  const dialog = el('dialog', `menu${sheet ? ' sheet' : ''}`);
  dialog.setAttribute('aria-label', label);
  const close = () => dialog.close();
  dialog.append(typeof content === 'function' ? content(close) : content);
  dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (closeOpenMenu === close) closeOpenMenu = null;
    if (anchor?.isConnected) anchor.focus({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();
  closeOpenMenu = close;
  if (!sheet && anchor) {
    const at = anchor.getBoundingClientRect();
    const size = dialog.getBoundingClientRect();
    const below = at.bottom + 6 + size.height <= window.innerHeight - 8;
    dialog.style.top = `${Math.max(8, below ? at.bottom + 6 : at.top - 6 - size.height)}px`;
    dialog.style.left = `${Math.min(Math.max(8, at.right - size.width), window.innerWidth - size.width - 8)}px`;
  }
  return close;
}

// ---------- names ----------
// Two-letter icons that differ from each other: the first two letters of a name; when those are
// taken, the 1st and 3rd, then 1st and 4th, ...; when all are taken, the 1st and a number.
export function accountInitials(names) {
  const used = new Set();
  return names.map((name) => {
    const letters = [...String(name || '').replace(/[^\p{L}\p{N}]/gu, '').toUpperCase()];
    if (!letters.length) letters.push('#');
    const options = letters.length > 1 ? letters.slice(1).map((letter) => letters[0] + letter) : [letters[0]];
    for (let n = 2; n <= names.length + 1; n += 1) options.push(letters[0] + n);
    const pick = options.find((option) => !used.has(option));
    used.add(pick);
    return pick;
  });
}

export function formatBytes(value) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = Number(value) || 0;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size.toLocaleString('id-ID', { maximumFractionDigits: size < 10 && unit ? 1 : 0 })} ${units[unit]}`;
}
