import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { atomicJson, quarantineCorrupt } from './storage.js';

// ,chat <teks> — tanya model Ollama yang dihost di PC utama (lihat OLLAMA_CHAT_HOST).
// Bisa ganti model/ip/role/opsi lewat flag, bisa baca gambar/stiker (vision),
// dan request dijalankan bergantian (antre) biar balasannya tidak tabrakan.

const STATE_FILE = path.join(DATA_DIR, 'ollama-chat.json');

const DEFAULT_HOST = (process.env.OLLAMA_CHAT_HOST || 'http://100.116.176.90:11434').trim();
const DEFAULT_MODEL = (process.env.OLLAMA_CHAT_MODEL || 'huihui_ai/qwen3.5-abliterated:4B').trim();

// Instruksi/persona default: ngobrol santai ala chat WhatsApp, pakai slang, nggak kaku.
// Ini ditaruh di config (field `instruction`) supaya bisa dilihat & diedit lewat Web UI,
// bukan dikunci di kode.
export const DEFAULT_INSTRUCTION = [
  'Kamu lagi ngobrol santai di WhatsApp kayak temen deket, bukan robot formal.',
  'Jawab dalam Bahasa Indonesia yang natural kecuali pengguna jelas memakai bahasa lain.',
  'Gaya: santai, kocak, sedikit sarkas, nggak kaku. Pakai bahasa sehari-hari dan slang chat kayak "njir", "wkwkwk", "anjir", "gpp", "yagitu", "cuy", "sih", "dong" seperlunya biar kerasa manusiawi (jangan dipaksa, jangan tiap kalimat).',
  'Umpatan/kata kasar kayak "jancok", "kontol", "memek", "anjing", "bangsat" boleh dipakai bebas sebagai bumbu becandaan yang akrab (bukan buat nyerang orang beneran), persis gaya ngobrol kasar santai antar temen.',
  'Nggak harus ringkas atau to-the-point — santai aja, boleh ngalor-ngidul dikit, boleh nyeletuk, yang penting ngobrolnya enak dan pertanyaannya tetap kejawab.',
  'JANGAN mengulang atau menyebut ulang pertanyaannya. Langsung ngobrol aja, tanpa pembukaan kaku seperti "pertanyaan menarik" atau "mari kita lihat".',
  'JANGAN pakai format markdown: nggak ada **tebal**, nggak ada judul/heading pakai #, nggak ada bullet list formal. Kalau mau nebelin kata, WhatsApp cukup pakai satu bintang: *gini*. Biasanya teks polos aja udah cukup.'
].join(' ');

const MAX_ANSWER_LENGTH = 20000;
const REQUEST_TIMEOUT_MS = 120_000;

// Opsi Ollama yang bisa diatur (semua opsional). Nilai diparse jadi angka/boolean.
const NUMERIC_OPTIONS = new Set([
  'num_predict', 'num_ctx', 'temperature', 'top_p', 'top_k', 'repeat_penalty', 'seed', 'num_gpu'
]);
const BOOLEAN_OPTIONS = new Set([]);

export function defaultConfig() {
  return {
    enabled: true,
    host: DEFAULT_HOST,
    model: DEFAULT_MODEL,
    instruction: (process.env.OLLAMA_CHAT_ROLE || '').trim() || DEFAULT_INSTRUCTION,
    think: false,
    options: { num_predict: 1200 }
  };
}

// Normalisasi host jadi http://host:port tanpa trailing slash.
export function normalizeHost(input) {
  let value = String(input || '').trim();
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  value = value.replace(/\/+$/, '');
  // Tambah port default Ollama kalau belum ada port.
  if (!/:\d+(?:\/|$)/.test(value.replace(/^https?:\/\//i, ''))) value = `${value}:11434`;
  return value;
}

export function coerceOptionValue(key, raw) {
  const text = String(raw).trim();
  if (BOOLEAN_OPTIONS.has(key) || /^(true|false)$/i.test(text)) return /^true$/i.test(text);
  if (NUMERIC_OPTIONS.has(key) || /^-?\d+(?:\.\d+)?$/.test(text)) {
    const num = Number(text);
    if (Number.isFinite(num)) return num;
  }
  return text;
}

// Parse string "k1=v1;k2=v2,k3=v3" jadi object opsi. Nilai "default" menghapus opsi.
export function parseOptionString(input) {
  const out = {};
  const removed = [];
  for (const chunk of String(input || '').split(/[;,]/)) {
    const part = chunk.trim();
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!key) continue;
    if (!value || /^(default|reset|clear|hapus)$/i.test(value)) removed.push(key);
    else out[key] = coerceOptionValue(key, value);
  }
  return { options: out, removed };
}

// Terapkan flag ke config, kembalikan config baru + daftar perubahan (untuk pesan balasan).
export function applyChatFlags(config, flags) {
  const next = { ...config, options: { ...config.options } };
  const changes = [];
  if (flags.reset) {
    const base = defaultConfig();
    return { config: base, changes: ['Semua pengaturan dikembalikan ke default.'] };
  }
  if (flags.on) { next.enabled = true; changes.push('tanya ,ai = ON'); }
  if (flags.off) { next.enabled = false; changes.push('tanya ,ai = OFF (owner/admin tetap bisa)'); }
  if (flags.model) { next.model = String(flags.model).trim(); changes.push(`model = ${next.model}`); }
  const hostRaw = flags.ip ?? flags.host;
  if (hostRaw) { next.host = normalizeHost(hostRaw); changes.push(`host = ${next.host}`); }
  // Instruksi/persona utama. `-role`/`-instruction`/Web UI semuanya menulis ke `instruction`.
  const instrRaw = flags.instruction ?? flags.role;
  if (instrRaw !== undefined) {
    const value = String(instrRaw).trim();
    if (/^(clear|hapus|reset|kosong|none|-|default)$/i.test(value)) {
      next.instruction = DEFAULT_INSTRUCTION; changes.push('instruksi dikembalikan ke default');
    } else {
      next.instruction = String(instrRaw); changes.push(`instruksi diset (${value.length} karakter)`);
    }
  }
  if (flags.num !== undefined) {
    const n = Number(flags.num);
    if (Number.isFinite(n) && n > 0) { next.options.num_predict = Math.floor(n); changes.push(`num_predict = ${next.options.num_predict}`); }
  }
  if (flags.temp !== undefined) {
    const t = Number(flags.temp);
    if (Number.isFinite(t)) { next.options.temperature = t; changes.push(`temperature = ${t}`); }
  }
  if (flags.think !== undefined) {
    const on = typeof flags.think === 'boolean' ? flags.think : /^(on|true|1|ya|yes)$/i.test(String(flags.think));
    next.think = on; changes.push(`think = ${on ? 'on' : 'off'}`);
  }
  if (flags.nothink) { next.think = false; changes.push('think = off'); }
  if (flags.opt) {
    const { options, removed } = parseOptionString(flags.opt);
    for (const [k, v] of Object.entries(options)) { next.options[k] = v; changes.push(`${k} = ${v}`); }
    for (const k of removed) { delete next.options[k]; changes.push(`${k} dihapus`); }
  }
  return { config: next, changes };
}

// Rangkai messages untuk /api/chat: system (instruksi + persona ,ai) + history + user (teks + gambar).
export function buildMessages({ instruction, persona, history = [], text, images = [] }) {
  const messages = [];
  const base = String(instruction ?? '').trim() || DEFAULT_INSTRUCTION;
  const extra = (persona || '').trim();
  const system = extra ? `${base}\n\n# Persona tambahan (ikuti)\n${extra}` : base;
  messages.push({ role: 'system', content: system });
  for (const turn of history) {
    if (turn?.role && typeof turn.content === 'string') messages.push({ role: turn.role, content: turn.content });
  }
  const user = { role: 'user', content: String(text ?? '') };
  if (images.length) user.images = images;
  messages.push(user);
  return messages;
}

export function buildRequestBody(config, messages) {
  const body = { model: config.model, messages, stream: false };
  if (config.think === true || config.think === false) body.think = config.think;
  if (config.options && Object.keys(config.options).length) body.options = { ...config.options };
  return body;
}

export function formatConfig(config) {
  const opts = Object.entries(config.options || {}).map(([k, v]) => `${k}=${v}`).join(', ') || '(kosong)';
  const instr = String(config.instruction || '').trim();
  const isDefault = instr === DEFAULT_INSTRUCTION.trim();
  const instrText = isDefault ? '(default)' : `custom (${instr.length} karakter)`;
  return [
    '⚙️ *Pengaturan model ,ai (Ollama)*',
    `• status: ${config.enabled === false ? 'OFF (dimatikan)' : 'ON'}`,
    `• host: ${config.host}`,
    `• model: ${config.model}`,
    `• think: ${config.think ? 'on' : 'off'}`,
    `• options: ${opts}`,
    `• instruksi: ${instrText}`
  ].join('\n');
}

export class OllamaChat {
  constructor({ filePath = STATE_FILE, fetchImpl = globalThis.fetch } = {}) {
    this.filePath = filePath;
    this.fetchImpl = fetchImpl;
    this.config = defaultConfig();
    this.queue = Promise.resolve(); // antre global: request dijalankan bergantian
  }

  async load() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      this.config = { ...defaultConfig(), ...parsed, options: { ...defaultConfig().options, ...(parsed.options || {}) } };
      // Migrasi dari skema lama (`role`) & isi default kalau kosong.
      if (parsed.instruction === undefined) {
        this.config.instruction = (typeof parsed.role === 'string' && parsed.role.trim()) ? parsed.role : DEFAULT_INSTRUCTION;
      }
      delete this.config.role;
    } catch (error) {
      if (error instanceof SyntaxError) await quarantineCorrupt(this.filePath);
      this.config = defaultConfig();
    }
    return this.config;
  }

  async save() {
    await atomicJson(this.filePath, this.config);
  }

  isEnabled() {
    return this.config.enabled !== false;
  }

  async setConfig(flags) {
    const { config, changes } = applyChatFlags(this.config, flags);
    this.config = config;
    await this.save();
    return changes;
  }

  // Jalankan pertanyaan lewat antre global supaya balasan bergantian ("gantian dulu").
  ask(params) {
    const run = () => this.#ask(params);
    const result = this.queue.then(run, run);
    // Jaga rantai antre tetap hidup walau salah satu request gagal.
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  async #ask({ text, images = [], persona = '', think }) {
    const question = String(text ?? '').trim();
    if (!question && !images.length) throw new Error('Pertanyaan kosong.');
    // Stateless: tiap ,chat adalah percakapan baru, tanpa ingatan pesan sebelumnya,
    // supaya gaya/pembuka jawabannya nggak itu-itu terus.
    // Instruksi utama dari config ,chat + persona ,ai (dibagikan) biar gayanya konsisten.
    const messages = buildMessages({
      instruction: this.config.instruction,
      persona,
      history: [],
      text: question || 'Jelaskan gambar ini.',
      images
    });
    // think override per-permintaan (flag -think / -nothink) tanpa mengubah config tersimpan.
    const cfg = typeof think === 'boolean' ? { ...this.config, think } : this.config;
    const body = buildRequestBody(cfg, messages);
    const url = `${normalizeHost(this.config.host)}/api/chat`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('Model tidak merespons (timeout). Pastikan PC/Ollama menyala.');
      throw new Error(`Tidak bisa menghubungi Ollama di ${this.config.host}. Pastikan PC utama & Ollama aktif.`);
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Ollama error ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
    }
    const data = await response.json().catch(() => null);
    const answer = cleanAnswer(data?.message?.content || '');
    if (!answer) throw new Error('Model habis "mikir" sebelum sempat jawab. Coba ulangi, atau naikkan num_predict (,ai -num 2000) / matikan think.');
    return answer.slice(0, MAX_ANSWER_LENGTH);
  }
}

// Pecah teks panjang jadi beberapa potongan <= max karakter, pisah di batas paragraf/baris/
// kalimat/spasi supaya tidak terpotong di tengah kata. Dipakai untuk kirim bertahap ke WhatsApp.
export function splitMessage(text, max = 3500) {
  const value = String(text ?? '');
  if (value.length <= max) return value.trim() ? [value] : [];
  const chunks = [];
  let rest = value;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = -1;
    for (const sep of ['\n\n', '\n', '. ', '! ', '? ', ' ']) {
      const idx = window.lastIndexOf(sep);
      if (idx > max * 0.5) { cut = idx + (sep === ' ' ? 0 : sep.length); break; }
    }
    if (cut <= 0) cut = max;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut);
  }
  if (rest.trim()) chunks.push(rest.trim());
  return chunks.filter(Boolean);
}

// Buang blok <think>…</think> (model reasoning) lalu rapikan markdown jadi format WhatsApp.
// Model ini "thinking-capable": kadang semua teks ada di dalam <think> dan generasi berhenti
// sebelum </think> keluar. Jangan sampai balik kosong — ambil teks setelah </think> terakhir,
// atau kalau nggak ada, pakai isi reasoning-nya daripada nggak ada jawaban sama sekali.
export function cleanAnswer(text) {
  const raw = String(text || '');
  let out = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<think>[\s\S]*$/i, '').trim();
  if (!out && /<\/think>/i.test(raw)) out = raw.split(/<\/think>/i).pop().trim();
  if (!out) out = raw.replace(/<\/?think>/gi, '').trim(); // last resort: keep reasoning text
  return toWhatsappFormat(out);
}

export function toWhatsappFormat(text) {
  return String(text || '')
    .replace(/\*\*\*(.+?)\*\*\*/g, '*$1*')   // ***x*** -> *x*
    .replace(/\*\*(.+?)\*\*/g, '*$1*')        // **x**  -> *x*
    .replace(/^#{1,6}\s*(.+?)\s*$/gm, '*$1*') // ## Judul -> *Judul*
    .replace(/^\s*[-*]\s+/gm, '• ')           // bullet "- " / "* " -> "• "
    .trim();
}
