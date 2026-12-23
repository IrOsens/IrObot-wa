// The "Statistik" dialog of an open chat: messages per day and hour, who wrote the most, and the
// kinds of messages. The numbers come from the server (src/chatStats.js); this only draws them.
import { $, api, el } from './ui.js';

const KIND_NAMES = { text: 'Teks', image: 'Foto', video: 'Video', gif: 'GIF', audio: 'Audio', voice: 'Pesan suara', sticker: 'Stiker', document: 'Dokumen', location: 'Lokasi', contact: 'Kontak', poll: 'Polling', other: 'Lainnya' };
const fmtDate = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' });
const fmtDay = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const number = new Intl.NumberFormat('id-ID');

function card(value, label) {
  const box = el('div', 'stats-card');
  box.append(el('strong', '', value), el('span', '', label));
  return box;
}

function section(title, content) {
  const box = el('section', 'stats-section');
  box.append(el('h3', '', title), content);
  return box;
}

function columns(values, title) {
  const max = Math.max(1, ...values);
  const bars = el('div', 'bars');
  values.forEach((value, index) => {
    const bar = el('span');
    bar.style.height = `${Math.max(2, Math.round((value / max) * 100))}%`;
    bar.title = title(index, value);
    bars.append(bar);
  });
  return bars;
}

function rows(items) {
  const max = Math.max(1, ...items.map((item) => item.count));
  const box = el('div');
  for (const item of items) {
    const row = el('div', 'hbar');
    const track = el('div', 'track');
    const fill = el('i');
    fill.style.width = `${Math.round((item.count / max) * 100)}%`;
    track.append(fill);
    const label = el('span', 'label', item.label);
    label.title = item.label;
    row.append(label, track, el('span', '', number.format(item.count)));
    box.append(row);
  }
  return box;
}

export function render(data) {
  const body = $('stats-body');
  if (!data.total) {
    body.replaceChildren();
    $('stats-feedback').textContent = 'Tidak ada pesan tercatat di rentang ini.';
    return;
  }
  $('stats-feedback').textContent = `${fmtDate.format(data.first)} – ${fmtDate.format(data.last)}`;
  const cards = el('div', 'stats-cards');
  cards.append(
    card(number.format(data.total), 'pesan'),
    card(number.format(data.fromMe), 'dari kamu'),
    card(data.busiestHour == null ? '-' : `${String(data.busiestHour).padStart(2, '0')}:00`, 'jam teramai (WIB)'),
    card(number.format(data.edited + data.deleted), 'diedit atau dihapus')
  );
  const sections = [cards];
  if (data.perDay.length > 1) {
    const days = columns(data.perDay.map((item) => item.count), (index, value) => `${fmtDay.format(Date.parse(`${data.perDay[index].day}T00:00:00Z`))}: ${value} pesan`);
    const axis = el('div', 'bars-axis');
    axis.append(el('span', '', fmtDay.format(Date.parse(`${data.perDay[0].day}T00:00:00Z`))), el('span', '', fmtDay.format(Date.parse(`${data.perDay.at(-1).day}T00:00:00Z`))));
    const wrap = el('div');
    wrap.append(days, axis);
    sections.push(section('Pesan per hari', wrap));
  }
  const hours = el('div');
  const axis = el('div', 'bars-axis');
  axis.append(el('span', '', '00'), el('span', '', '06'), el('span', '', '12'), el('span', '', '18'), el('span', '', '23'));
  hours.append(columns(data.hours, (index, value) => `${String(index).padStart(2, '0')}:00 WIB: ${value} pesan`), axis);
  sections.push(section('Per jam (WIB)', hours));
  sections.push(section('Paling aktif', rows(data.topSenders)));
  sections.push(section('Jenis pesan', rows(Object.entries(data.kinds).sort((a, b) => b[1] - a[1]).map(([kind, count]) => ({ label: KIND_NAMES[kind] || kind, count })))));
  body.replaceChildren(...sections);
}

// chatPath(): the open chat's API path, or null.
export function createStats({ chatPath }) {
  const dialog = $('stats-dialog');
  let request = 0;

  async function load() {
    const path = chatPath();
    if (!path) return;
    const mine = ++request;
    $('stats-feedback').textContent = 'Menghitung…';
    $('stats-body').replaceChildren();
    try {
      const data = await api(`${path}/stats?range=${encodeURIComponent($('stats-range').value)}`);
      if (mine === request && dialog.open) render(data);
    } catch (error) {
      if (mine === request) $('stats-feedback').textContent = `Gagal memuat. ${error.message}`;
    }
  }

  $('open-stats').addEventListener('click', () => {
    dialog.showModal();
    load();
  });
  $('stats-range').addEventListener('change', load);
  dialog.addEventListener('close', () => { request += 1; });
}
