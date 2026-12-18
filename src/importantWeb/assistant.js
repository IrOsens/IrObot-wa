// The AI panel beside an open chat: questions about that chat, answered by Claude on the server
// (src/chatAssistant.js). Read-only: it cannot send or change anything. The conversation lives only
// in this page: it is gone after a reload or when another chat is opened.
import { $, el } from './ui.js';

const MODEL_KEY = 'iw-assistant-model';
const RANGE_KEY = 'iw-assistant-range';
const EFFORT_KEY = 'iw-assistant-effort';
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

// chatPath(): the open chat's API path, or null. chatName(): its title. openMessage({ id, ts }):
// shows that message in the chat.
export function createAssistant({ chatPath, chatName, openMessage }) {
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

  rangeSelect.value = localStorage.getItem(RANGE_KEY) || '24h';
  if (!rangeSelect.value) rangeSelect.value = '24h';
  effortSelect.replaceChildren(...FALLBACK_EFFORTS.map((effort) => new Option(effort.name, effort.id)));
  effortSelect.value = localStorage.getItem(EFFORT_KEY) || 'low';
  if (!effortSelect.value) effortSelect.value = 'low';
  effortSelect.addEventListener('change', () => localStorage.setItem(EFFORT_KEY, effortSelect.value));
  rangeSelect.addEventListener('change', () => localStorage.setItem(RANGE_KEY, rangeSelect.value));
  modelSelect.addEventListener('change', () => localStorage.setItem(MODEL_KEY, modelSelect.value));

  async function loadModels() {
    if (modelsLoaded) return;
    const path = chatPath();
    if (!path) return;
    try {
      const response = await fetch(path.replace(/\/chats\/[^/]+$/, '/assistant'), { headers: { 'X-Requested-With': 'iw' } });
      if (!response.ok) throw new Error();
      const { models, efforts } = await response.json();
      modelSelect.replaceChildren(...models.map((model) => new Option(model.name, model.id)));
      if (efforts?.length) {
        const chosen = effortSelect.value;
        effortSelect.replaceChildren(...efforts.map((effort) => new Option(effort.name, effort.id)));
        effortSelect.value = efforts.some((effort) => effort.id === chosen) ? chosen : 'low';
      }
      modelsLoaded = true;
    } catch {
      modelSelect.replaceChildren(new Option('Claude Haiku 5.5 (paling ringan)', 'haiku'));
    }
    const saved = localStorage.getItem(MODEL_KEY);
    if (saved && [...modelSelect.options].some((option) => option.value === saved)) modelSelect.value = saved;
  }

  function renderEmpty() {
    if (turns.length || log.querySelector('.assistant-msg')) return;
    const box = el('div', 'assistant-empty');
    box.append(el('p', '', `Tanya apa saja tentang chat ${chatName() || 'ini'}. AI hanya membaca log chat di rentang Konteks, tidak bisa mengirim atau mengubah apa pun. Klik jam berwarna biru di jawaban untuk membuka pesannya. Percakapan ini hilang saat halaman dimuat ulang.`));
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
    send.textContent = on ? 'Berhenti' : 'Tanya';
    send.classList.toggle('ghost', on);
    input.disabled = on;
  }

  async function ask(question) {
    const path = chatPath();
    const text = String(question || '').trim();
    if (!path || !text || running) return;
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
        body: JSON.stringify({ question: text, history, model: modelSelect.value, effort: effortSelect.value, range: rangeSelect.value }),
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

  function reset() {
    running?.abort();
    running = null;
    turns = [];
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
    // Another chat was opened (or the chat closed): its conversation is gone.
    chatChanged() {
      reset();
    },
    isOpen,
    close
  };
}
