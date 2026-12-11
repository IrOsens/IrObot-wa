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
    $('persona').value = d.persona || '';
    schedules = (d.schedules || []).map((s) => ({ start: s.start, end: s.end }));
    renderSchedules();
    const now = d.enabled ? 'AKTIF' : 'nonaktif';
    $('status-note').textContent = (d.hasSchedule ? 'Dikendalikan jadwal. ' : '')
      + 'Status sekarang: ' + now + '.';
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

$('save-persona').addEventListener('click', async () => {
  try { await api('/api/ai', 'PUT', { persona: $('persona').value }); toast('Persona disimpan.'); }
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
