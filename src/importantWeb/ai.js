'use strict';
const HEADERS = { 'x-requested-with': 'iw', 'content-type': 'application/json' };
let schedules = [];

const $ = (id) => document.getElementById(id);

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: HEADERS,
    credentials: 'same-origin',
    body: body ? JSON.stringify(body) : undefined
  });
  if (res.status === 401) { showLogin(); throw new Error('unauth'); }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Error ${res.status}`);
  }
  return res.json();
}

function showLogin() { $('login').hidden = false; $('panel').hidden = true; }
function showPanel() { $('login').hidden = true; $('panel').hidden = false; }

function toast(msg) {
  const el = $('saved');
  el.textContent = msg || 'Tersimpan.';
  el.hidden = false;
  setTimeout(() => { el.hidden = true; }, 2200);
}

function renderSchedules() {
  const box = $('schedules');
  box.textContent = '';
  if (!schedules.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Belum ada jadwal — mode AI dikontrol sakelar manual.';
    box.append(empty);
  }
  schedules.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'sched-row';
    const start = document.createElement('input');
    start.type = 'time';
    start.value = item.start;
    start.addEventListener('change', () => { schedules[index].start = start.value; });
    const sep = document.createElement('span');
    sep.className = 'sched-sep';
    sep.textContent = '–';
    const end = document.createElement('input');
    end.type = 'time';
    end.value = item.end;
    end.addEventListener('change', () => { schedules[index].end = end.value; });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'sched-del';
    del.textContent = '✕';
    del.setAttribute('aria-label', 'Hapus jadwal');
    del.addEventListener('click', () => { schedules.splice(index, 1); renderSchedules(); });
    row.append(start, sep, end, del);
    box.append(row);
  });
}

async function load() {
  try {
    const d = await api('/api/ai');
    showPanel();
    $('unavailable').hidden = Boolean(d.available);
    $('enabled').checked = Boolean(d.manual);
    $('enabled').disabled = Boolean(d.hasSchedule);
    $('dm-enabled').checked = d.dmEnabled !== false;
    $('sticker-replies').checked = Boolean(d.stickerReplies);
    $('persona').value = d.persona || '';
    $('group-mode').value = (d.groupMode === 'mention') ? 'mention' : 'active';
    $('group-min').value = d.groupMin || 5;
    $('group-max').value = d.groupMax || 10;
    $('group-range').style.display = ($('group-mode').value === 'active') ? '' : 'none';
    const sleep = d.sleep || {};
    $('sleep-enabled').checked = sleep.enabled !== false;
    $('sleep-start').value = sleep.start || '23:00';
    $('sleep-end').value = sleep.end || '05:00';
    $('sleep-note').value = sleep.note || '- pesan otomatis';
    $('sleep-now').textContent = d.sleeping ? 'Sekarang: sedang jam tidur 😴' : '';
    schedules = (d.schedules || []).map((s) => ({ start: s.start, end: s.end }));
    renderSchedules();
    const now = d.enabled ? 'AKTIF' : 'nonaktif';
    $('status-note').textContent = (d.hasSchedule ? 'Dikendalikan jadwal. ' : '')
      + 'Status sekarang: ' + now + '.';
    await loadChatConfig();
    await loadConfig();
    await loadSaved();
  } catch (error) {
    if (error.message !== 'unauth') toast(error.message);
  }
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: HEADERS,
      credentials: 'same-origin',
      body: JSON.stringify({ key: $('login-key').value })
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      $('login-error').textContent = data.error || 'Gagal masuk.';
      return;
    }
    await load();
  } catch {
    $('login-error').textContent = 'Gagal masuk.';
  }
});

$('enabled').addEventListener('change', async (event) => {
  try { await api('/api/ai', 'PUT', { enabled: event.target.checked }); toast(); await load(); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

$('dm-enabled').addEventListener('change', async (event) => {
  try { await api('/api/ai', 'PUT', { dmEnabled: event.target.checked }); toast(); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

$('sticker-replies').addEventListener('change', async (event) => {
  try { await api('/api/ai', 'PUT', { stickerReplies: event.target.checked }); toast(); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

$('group-mode').addEventListener('change', async (event) => {
  $('group-range').style.display = (event.target.value === 'active') ? '' : 'none';
  try { await api('/api/ai', 'PUT', { groupMode: event.target.value }); toast('Mode grup disimpan.'); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

$('save-sleep').addEventListener('click', async () => {
  const sleep = {
    enabled: $('sleep-enabled').checked,
    start: $('sleep-start').value || '23:00',
    end: $('sleep-end').value || '05:00',
    note: $('sleep-note').value.trim() || '- pesan otomatis'
  };
  try {
    const d = await api('/api/ai', 'PUT', { sleep });
    if (d && d.sleep) {
      $('sleep-start').value = d.sleep.start; $('sleep-end').value = d.sleep.end; $('sleep-note').value = d.sleep.note;
      $('sleep-now').textContent = d.sleeping ? 'Sekarang: sedang jam tidur 😴' : '';
    }
    toast('Jam tidur disimpan.');
  } catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

$('save-group-range').addEventListener('click', async () => {
  const groupMin = Number($('group-min').value);
  const groupMax = Number($('group-max').value);
  try {
    const d = await api('/api/ai', 'PUT', { groupMin, groupMax });
    if (d && d.groupMin) { $('group-min').value = d.groupMin; $('group-max').value = d.groupMax; }
    toast('Rentang grup disimpan.');
  } catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

$('save-persona').addEventListener('click', async () => {
  try { await api('/api/ai', 'PUT', { persona: $('persona').value }); toast('Persona disimpan.'); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

async function loadChatConfig() {
  let d;
  try { d = await api('/api/chatcfg'); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); return; }
  $('chat-enabled').checked = d.enabled !== false;
  $('chat-host').value = d.host || '';
  $('chat-model').value = d.model || '';
  $('chat-instruction').value = d.instruction || '';
  $('chat-think').checked = Boolean(d.think);
  $('chat-num').value = d.num_predict ?? '';
  $('chat-temp').value = d.temperature ?? '';
  $('chat-options').value = d.options || '';
}

$('chat-enabled').addEventListener('change', async (event) => {
  try { await api('/api/chatcfg', 'PUT', { enabled: event.target.checked }); toast(event.target.checked ? 'Tanya ,ai dinyalakan.' : 'Tanya ,ai dimatikan.'); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

$('save-chat').addEventListener('click', async () => {
  const body = {
    enabled: $('chat-enabled').checked,
    host: $('chat-host').value,
    model: $('chat-model').value,
    instruction: $('chat-instruction').value,
    think: $('chat-think').checked,
    num_predict: $('chat-num').value,
    temperature: $('chat-temp').value,
    options: $('chat-options').value
  };
  try { await api('/api/chatcfg', 'PUT', body); await loadChatConfig(); toast('Pengaturan chat disimpan.'); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

$('reset-chat').addEventListener('click', async () => {
  if (!window.confirm('Reset semua pengaturan model ,ai ke default?')) return;
  try { await api('/api/chatcfg', 'PUT', { reset: true }); await loadChatConfig(); toast('Direset ke default.'); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

async function loadConfig() {
  const box = $('config-list');
  box.textContent = '';
  let items = [];
  try { ({ items } = await api('/api/config')); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); return; }
  items.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'config-row';
    const label = document.createElement('label');
    label.className = 'config-label';
    label.textContent = item.label || item.key;
    row.append(label);
    if (!item.editable) {
      const ro = document.createElement('span');
      ro.className = 'config-ro';
      ro.textContent = `${item.value} · via ,setup`;
      row.append(ro);
      box.append(row);
      return;
    }
    const wrap = document.createElement('div');
    wrap.className = 'config-edit';
    let input;
    if (item.type === 'boolean') {
      input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = item.value === 'true';
    } else if (item.type === 'time') {
      input = document.createElement('input');
      input.type = 'time';
      input.value = item.value;
    } else {
      input = document.createElement('input');
      input.type = 'number';
      input.step = 'any';
      input.min = '0';
      input.value = item.value;
    }
    const save = document.createElement('button');
    save.type = 'button';
    save.textContent = 'Simpan';
    save.addEventListener('click', async () => {
      const value = item.type === 'boolean' ? (input.checked ? 'true' : 'false') : input.value;
      try { await api('/api/config', 'PUT', { key: item.key, value }); toast(`${item.key} disimpan.`); }
      catch (error) { if (error.message !== 'unauth') toast(error.message); }
    });
    wrap.append(input, save);
    row.append(wrap);
    box.append(row);
  });
}

async function loadSaved() {
  const box = $('saved-list');
  box.textContent = '';
  let items = [];
  try { ({ items } = await api('/api/saved')); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); return; }
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'config-ro';
    empty.textContent = 'Belum ada media tersimpan.';
    box.append(empty);
    return;
  }
  items.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'config-row';
    const label = document.createElement('span');
    label.className = 'config-label';
    label.textContent = `#${item.id} · ${item.title} (${item.count} item)`;
    const wrap = document.createElement('div');
    wrap.className = 'config-edit';
    const send = document.createElement('button');
    send.type = 'button';
    send.textContent = 'Kirim ke saya';
    send.addEventListener('click', async () => {
      try { await api(`/api/saved/${encodeURIComponent(item.id)}/send`, 'POST', {}); toast(`"${item.title}" dikirim.`); }
      catch (error) { if (error.message !== 'unauth') toast(error.message); }
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'danger-btn';
    del.textContent = 'Hapus';
    del.addEventListener('click', async () => {
      if (!window.confirm(`Hapus save "${item.title}"?`)) return;
      try { await api(`/api/saved/${encodeURIComponent(item.id)}`, 'DELETE'); toast('Dihapus.'); loadSaved(); }
      catch (error) { if (error.message !== 'unauth') toast(error.message); }
    });
    wrap.append(send, del);
    row.append(label, wrap);
    box.append(row);
  });
}

$('restart-bot').addEventListener('click', async () => {
  if (!window.confirm('Restart bot sekarang? Bot akan terputus beberapa detik.')) return;
  try { await api('/api/control/restart', 'POST', {}); toast('Restart dimulai…'); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

$('add-schedule').addEventListener('click', () => {
  schedules.push({ start: '08:00', end: '17:00' });
  renderSchedules();
});

$('save-schedules').addEventListener('click', async () => {
  try { await api('/api/ai', 'PUT', { schedules }); toast('Jadwal disimpan.'); await load(); }
  catch (error) { if (error.message !== 'unauth') toast(error.message); }
});

load();
