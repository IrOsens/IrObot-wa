// The AI panel beside an open chat: questions about that chat, answered by Claude on the server
// (src/chatAssistant.js). Read-only: it cannot send or change anything. The conversation lives only
// in this page: it is gone after a reload or when another chat is opened.
import { $, el } from './ui.js';

const MODEL_KEY = 'iw-assistant-model';
const RANGE_KEY = 'iw-assistant-range';
const EFFORT_KEY = 'iw-assistant-effort';
const OFF = 'off';
const FALLBACK_EFFORTS = [{ id: 'low', name: 'Ringan' }, { id: 'medium', name: 'Sedang' }, { id: 'high', name: 'Tinggi' }, { id: 'max', name: 'Maksimal' }];
const fmtTime = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false });
const fmtDay = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short' });
// [#12], [#12 19 Des 14:05], (#12), (#4, #5), [#4][#5] or a bare #12.
const REF = /(\[#\d+[^\]\n]{0,40}\]|\(#\d+(?:\s*(?:,|dan|&)\s*#\d+)*\)|(?<![\p{L}\p{N}])#\d+(?![\p{L}\p{N}]))/gu;
const REF_WHOLE = new RegExp(`^(?:${REF.source})$`, 'u');
const SUGGESTIONS = ['Ringkas pesan 3 jam terakhir', 'Apa saja yang belum saya balas?', 'Siapa yang paling aktif dan membahas apa?'];

// Model text is shown as text, never as HTML: paragraphs, "- " lists, **bold**, and [#12]
// references to messages of the chat, which become links (ref.jump(n)).
function formatAnswer(text, ref) {
  const box = document.createDocumentFragment();
  let list = null;
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const item = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (item) {
      if (!list) box.append(list = el('ul'));
      list.append(inline(el('li'), item[1], ref));
      continue;
    }
    list = null;
    if (!line.trim()) continue;
    box.append(inline(el('p'), line.replace(/^#{1,6}\s+/, ''), ref));
  }
  return box;
}

function inline(node, text, ref) {
  for (const part of text.split(/(\*\*[^*]+\*\*)/g)) {
    if (/^\*\*[^*]+\*\*$/.test(part)) node.append(withRefs(el('strong'), part.slice(2, -2), ref));
    else if (part) withRefs(node, part, ref);
  }
  return node;
}

function withRefs(node, text, ref) {
  for (const part of text.split(REF)) {
    if (!part) continue;
    // A bracket like [#12 19 Des 14:05] points to its first number only.
    const numbers = part.startsWith('[') ? [part.match(/#(\d+)/)?.[1]] : [...part.matchAll(/#(\d+)/g)].map((match) => match[1]);
    const targets = REF_WHOLE.test(part) ? numbers.map((number) => ref.get(number)) : [];
    if (!targets.length || targets.some((target) => !target)) {
      node.append(document.createTextNode(part));
      continue;
    }
    for (const target of targets) {
      const link = el('button', 'ref-link', refLabel(target.ts));
      link.type = 'button';
      link.title = 'Buka pesan ini di chat';
      link.addEventListener('click', () => ref.jump(target));
      node.append(link);
    }
  }
  return node;
}

function refLabel(ts) {
  const date = new Date(ts);
  const time = fmtTime.format(date).replace('.', ':');
  return fmtDay.format(date) === fmtDay.format(new Date()) ? time : `${fmtDay.format(date)} ${time}`;
}

// chatPath(): the open chat's API path, or null. chatName(): its title. chatJid(): its jid.
// listChats(): every chat of the account as { jid, name, group }, for the "+ Chat lain" picker.
// openMessage({ id, ts, chat? }): shows that message (in its chat, when that is another one).
export function createAssistant({ chatPath, chatName, chatJid, listChats, openMessage }) {
  const panel = $('assistant');
  const log = $('assistant-log');
  const input = $('assistant-input');
  const send = $('assistant-send');
  const modelSelect = $('assistant-model');
  const rangeSelect = $('assistant-range');
  const effortSelect = $('assistant-effort');
  const toggle = $('open-assistant');
  let turns = []; // { role: 'user'|'assistant', text }
  let running = null; // AbortController of the request on its way
  let modelsLoaded = false;
  let maxExtra = 5;
  let extras = []; // other chats attached to the questions: { jid, name }
  let focus = null; // the message replied to in the chat: the main context of the questions { id, name, text }
  const focusBox = $('assistant-focus');
  const extrasBox = $('assistant-extras');
  const addButton = $('assistant-add-chat');
  const picker = $('assistant-picker');
  const pickerSearch = $('assistant-picker-search');
  const pickerList = $('assistant-picker-list');

  rangeSelect.value = localStorage.getItem(RANGE_KEY) || '24h';
  if (!rangeSelect.value) rangeSelect.value = '24h';
  effortSelect.replaceChildren(...FALLBACK_EFFORTS.map((effort) => new Option(effort.name, effort.id)));
  effortSelect.value = localStorage.getItem(EFFORT_KEY) || 'low';
  if (!effortSelect.value) effortSelect.value = 'low';
  effortSelect.addEventListener('change', () => localStorage.setItem(EFFORT_KEY, effortSelect.value));
  rangeSelect.addEventListener('change', () => localStorage.setItem(RANGE_KEY, rangeSelect.value));
  modelSelect.addEventListener('change', () => { localStorage.setItem(MODEL_KEY, modelSelect.value); busy(Boolean(running)); });

  // The message the owner is replying to in the chat becomes the main context of the question; it
  // is shown here as a quote that can be dismissed (the reply in the composer stays).
  function renderFocus() {
    focusBox.hidden = !focus;
    if (!focus) { focusBox.replaceChildren(); return; }
    const remove = el('button', '', '×');
    remove.type = 'button';
    remove.title = 'Jangan jadikan konteks utama';
    remove.setAttribute('aria-label', 'Hapus konteks utama');
    remove.addEventListener('click', () => { focus = null; renderFocus(); });
    const jump = el('button', 'assistant-focus-text');
    jump.type = 'button';
    jump.title = 'Buka pesan ini di chat';
    jump.append(el('small', '', `Konteks utama · ${focus.name}`), el('span', '', focus.text));
    const target = { id: focus.id, ts: focus.ts };
    jump.addEventListener('click', () => openMessage(target));
    focusBox.replaceChildren(jump, remove);
  }

  async function loadModels() {
    if (modelsLoaded) return;
    const path = chatPath();
    if (!path) return;
    try {
      const response = await fetch(path.replace(/\/chats\/[^/]+$/, '/assistant'), { headers: { 'X-Requested-With': 'iw' } });
      if (!response.ok) throw new Error();
      const { models, efforts, maxExtraChats } = await response.json();
      if (maxExtraChats) maxExtra = maxExtraChats;
      modelSelect.replaceChildren(...models.map((model) => new Option(model.name, model.id)));
      if (efforts?.length) {
        const chosen = effortSelect.value;
        effortSelect.replaceChildren(...efforts.map((effort) => new Option(effort.name, effort.id)));
        effortSelect.value = efforts.some((effort) => effort.id === chosen) ? chosen : 'low';
      }
      modelsLoaded = true;
    } catch {
      modelSelect.replaceChildren(new Option('Claude Haiku 5.5 (paling ringan)', 'haiku'), new Option('Matikan (tanpa AI, hanya command)', OFF));
    }
    const saved = localStorage.getItem(MODEL_KEY);
    if (saved && [...modelSelect.options].some((option) => option.value === saved)) modelSelect.value = saved;
    busy(Boolean(running));
  }

  function renderExtras() {
    extrasBox.replaceChildren(...extras.map((extra) => {
      const chip = el('span', 'assistant-extra');
      const remove = el('button', '', '×');
      remove.type = 'button';
      remove.title = `Lepas ${extra.name}`;
      remove.setAttribute('aria-label', `Lepas ${extra.name}`);
      remove.addEventListener('click', () => {
        extras = extras.filter((item) => item.jid !== extra.jid);
        renderExtras();
      });
      chip.append(el('span', '', extra.name), remove);
      return chip;
    }));
    addButton.disabled = extras.length >= maxExtra;
  }

  function renderPicker() {
    const query = pickerSearch.value.trim().toLowerCase();
    const taken = new Set([chatJid(), ...extras.map((extra) => extra.jid)]);
    const found = listChats().filter((chat) => !taken.has(chat.jid) && (!query || chat.name.toLowerCase().includes(query))).slice(0, 40);
    pickerList.replaceChildren(...(found.length ? found.map((chat) => {
      const item = el('button', '', chat.name);
      item.type = 'button';
      item.setAttribute('role', 'option');
      item.append(el('small', '', chat.group ? 'Grup' : 'Kontak'));
      item.addEventListener('click', () => {
        if (extras.length < maxExtra) extras.push({ jid: chat.jid, name: chat.name });
        renderExtras();
        renderPicker();
        if (extras.length >= maxExtra) togglePicker(false);
      });
      return item;
    }) : [el('div', 'assistant-picker-empty', query ? 'Tidak ada chat yang cocok.' : 'Tidak ada chat lain.')]));
  }

  function togglePicker(show) {
    picker.hidden = !show;
    addButton.setAttribute('aria-expanded', String(show));
    if (!show) return;
    pickerSearch.value = '';
    renderPicker();
    pickerSearch.focus();
  }
  addButton.addEventListener('click', () => togglePicker(picker.hidden));
  pickerSearch.addEventListener('input', renderPicker);
  pickerSearch.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    togglePicker(false);
    addButton.focus();
  });

  function renderEmpty() {
    if (turns.length || log.querySelector('.assistant-msg')) return;
    const box = el('div', 'assistant-empty');
    box.append(el('p', '', `Tanya apa saja tentang chat ${chatName() || 'ini'}. Tambahkan grup atau kontak lain dengan "+ Chat lain" untuk membandingkan atau merujuknya. AI hanya membaca log chat di rentang Konteks, tidak bisa mengirim atau mengubah apa pun. Ketik command bot diawali koma (mis. ,help) untuk menjalankannya sebagai akun utama: hasilnya muncul di sini dan tidak dikirim ke chat. Pilih model "Matikan" bila tidak ingin dijawab AI. Klik jam berwarna biru di jawaban untuk membuka pesannya. Percakapan ini hilang saat halaman dimuat ulang.`));
    const chips = el('div', 'assistant-chips');
    for (const text of SUGGESTIONS) {
      const chip = el('button', 'chip', text);
      chip.type = 'button';
      chip.addEventListener('click', () => ask(text));
      chips.append(chip);
    }
    box.append(chips);
    log.replaceChildren(box);
  }

  function bubble(role, text = '') {
    log.querySelector('.assistant-empty')?.remove();
    // Not the bare role as a class: "assistant" is the panel's own class.
    const node = el('div', `assistant-msg from-${role}`);
    if (role === 'user') node.textContent = text;
    log.append(node);
    return node;
  }

  function busy(on) {
    send.textContent = on ? 'Berhenti' : modelSelect.value === OFF ? 'Kirim' : 'Tanya';
    send.classList.toggle('ghost', on);
    input.disabled = on;
  }

  // A bot command from the panel: run by the server as the main account, its replies captured here
  // (never sent to the open chat). Not part of the AI conversation.
  function showReplies(box, replies) {
    box.classList.remove('pending');
    box.replaceChildren();
    for (const reply of replies) {
      if (reply.data) {
        const bytes = Uint8Array.from(atob(reply.data), (char) => char.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: reply.mimetype || 'application/octet-stream' }));
        let media = null;
        if (reply.kind === 'image' || reply.kind === 'sticker') media = el('img');
        else if (reply.kind === 'video') { media = el('video'); media.controls = true; }
        else if (reply.kind === 'audio') { media = el('audio'); media.controls = true; }
        if (media) { media.src = url; media.alt = ''; box.append(media); }
        else {
          const link = el('a', '', reply.fileName || 'Unduh file');
          link.href = url;
          link.download = reply.fileName || 'file';
          box.append(link);
        }
      }
      if (reply.text) box.append(el('div', 'bot-text', reply.text));
    }
    if (!box.childNodes.length) box.append(el('div', 'bot-text', '(command selesai tanpa balasan)'));
  }

  async function runCommand(text) {
    const path = chatPath();
    if (!path || running) return;
    bubble('user', text);
    input.value = '';
    const answer = bubble('bot');
    answer.classList.add('pending');
    answer.textContent = 'Menjalankan command…';
    log.scrollTop = log.scrollHeight;
    const controller = new AbortController();
    running = controller;
    busy(true);
    try {
      const response = await fetch(path.replace(/\/chats\/[^/]+$/, '/assistant/command'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'iw' },
        body: JSON.stringify({ text }),
        signal: controller.signal
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status === 401 ? 'Sesi habis, login lagi.' : body.error || `Gagal (${response.status}).`);
      const replies = [...(body.replies || [])];
      for (const error of body.errors || []) if (!replies.some((reply) => reply.text === error)) replies.push({ text: error });
      showReplies(answer, replies);
    } catch (error) {
      answer.remove();
      const stopped = controller.signal.aborted;
      log.append(el('div', `assistant-note${stopped ? '' : ' error'}`, stopped ? 'Dihentikan.' : `❌ ${error.message}`));
      if (!stopped) input.value = text;
    } finally {
      if (running === controller) running = null;
      busy(false);
      input.focus();
    }
  }

  async function ask(question) {
    const path = chatPath();
    const text = String(question || '').trim();
    if (!path || !text || running) return;
    if (text.startsWith(',')) { await runCommand(text); return; }
    if (modelSelect.value === OFF) {
      log.querySelector('.assistant-empty')?.remove();
      log.append(el('div', 'assistant-note', 'Model dimatikan: tidak dijawab AI. Ketik command diawali koma, atau pilih model di atas.'));
      return;
    }
    const history = turns.slice();
    turns.push({ role: 'user', text });
    bubble('user', text);
    input.value = '';
    const answer = bubble('assistant');
    answer.classList.add('pending');
    answer.textContent = 'Membaca chat…';
    // Once, for the question just asked. While the answer streams in, the scroll stays where the
    // owner leaves it.
    log.scrollTop = log.scrollHeight;
    const refs = new Map();
    const ref = { get: (number) => refs.get(String(number)), jump: (target) => openMessage(target) };
    const controller = new AbortController();
    running = controller;
    busy(true);
    let full = '';
    const draw = () => {
      answer.classList.remove('pending');
      answer.replaceChildren(formatAnswer(full, ref));
    };
    try {
      const response = await fetch(`${path}/assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'iw' },
        body: JSON.stringify({ question: text, history, model: modelSelect.value, effort: effortSelect.value, range: rangeSelect.value, extraChats: extras.map((extra) => extra.jid), ...(focus ? { focus: { id: focus.id } } : {}) }),
        signal: controller.signal
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(response.status === 401 ? 'Sesi habis, login lagi.' : body.error || `Gagal (${response.status}).`);
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      let frame = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let at;
        while ((at = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, at);
          buffer = buffer.slice(at + 1);
          if (!line.trim()) continue;
          const item = JSON.parse(line);
          if (item.type === 'refs') for (const [number, target] of Object.entries(item.refs || {})) refs.set(number, target);
          if (item.type === 'text') full += item.text;
          if (item.type === 'error') throw new Error(item.error);
        }
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(draw);
      }
      cancelAnimationFrame(frame);
      if (!full.trim()) throw new Error('Tidak ada jawaban.');
      draw();
      turns.push({ role: 'assistant', text: full });
    } catch (error) {
      if (full.trim()) {
        draw();
        turns.push({ role: 'assistant', text: full });
      } else {
        answer.remove();
        turns.pop(); // the question had no answer: not part of the conversation
      }
      const stopped = controller.signal.aborted;
      const note = el('div', `assistant-note${stopped ? '' : ' error'}`, stopped ? 'Dihentikan.' : `❌ ${error.message}`);
      log.append(note);
      if (!full.trim() && !stopped) input.value = text;
    } finally {
      if (running === controller) running = null;
      busy(false);
      input.focus();
    }
  }

  $('assistant-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (running) running.abort();
    else ask(input.value);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!running) ask(input.value);
    }
  });

  function reset({ keepExtras = false } = {}) {
    running?.abort();
    running = null;
    turns = [];
    if (!keepExtras) extras = [];
    focus = null;
    renderFocus();
    renderExtras();
    togglePicker(false);
    log.replaceChildren();
    busy(false);
    if (!panel.hidden) renderEmpty();
  }
  $('assistant-clear').addEventListener('click', reset);

  function open() {
    panel.hidden = false;
    // The next frame: the slide-in transition needs the panel laid out first.
    requestAnimationFrame(() => panel.classList.add('open'));
    $('chat-view').classList.add('assistant-open');
    toggle.setAttribute('aria-expanded', 'true');
    loadModels();
    renderEmpty();
    input.focus({ preventScroll: true });
  }

  const isOpen = () => panel.classList.contains('open');

  function close() {
    panel.classList.remove('open');
    $('chat-view').classList.remove('assistant-open');
    toggle.setAttribute('aria-expanded', 'false');
    setTimeout(() => { if (!panel.classList.contains('open')) panel.hidden = true; }, 220);
  }

  toggle.addEventListener('click', () => (panel.classList.contains('open') ? close() : open()));
  $('assistant-close').addEventListener('click', () => { close(); toggle.focus(); });
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !running) {
      event.preventDefault();
      close();
      toggle.focus();
    }
  });

  return {
    // Another chat was opened (or the chat closed): its conversation is gone. After a jump from an
    // answer into a referenced chat (from = the chat just left) the conversation stays, and the
    // chat left becomes a referenced one.
    chatChanged({ from = null } = {}) {
      if (!from) { reset(); return; }
      const now = chatJid();
      const kept = extras.filter((extra) => extra.jid !== now);
      if (from.jid !== now && !kept.some((extra) => extra.jid === from.jid)) kept.unshift({ jid: from.jid, name: from.name });
      running?.abort();
      running = null;
      busy(false);
      extras = kept.slice(0, maxExtra);
      renderExtras();
      togglePicker(false);
      if (!panel.hidden && log.querySelector('.assistant-msg')) log.append(el('div', 'assistant-note', `Chat yang dibuka sekarang: ${chatName() || 'chat ini'}. ${from.name} tetap dirujuk.`));
    },
    // The reply in the chat's composer was set (message) or cleared (null).
    setFocus(message) {
      focus = message ? { id: message.id, ts: message.ts, name: message.name, text: message.text } : null;
      renderFocus();
    },
    isOpen,
    close
  };
}
