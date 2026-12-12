import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { ReplyLimiter } from './workerServices.js';

// Cheapest/lightest Codex model ("fast and affordable model for easier tasks").
// Override with AI_CODEX_MODEL in .env to use another model.
const MODEL = process.env.AI_CODEX_MODEL?.trim() || 'gpt-6-luna';
const MAX_QUESTION_LENGTH = 1000;
const MAX_ANSWER_LENGTH = 900;
const CHAT_WINDOW_MS = 10 * 60_000;
const CHAT_LIMIT = 8;
const TOTAL_WINDOW_MS = 60 * 60_000;
const TOTAL_LIMIT = 60;
const MEMORY_MS = 60 * 60_000;
const MAX_EXCHANGES = 5;
const AI_STATE_FILE = path.join(DATA_DIR, 'ai-persona.json');
const AI_THREADS_FILE = path.join(DATA_DIR, 'ai-threads.json');

// Base system prompt: the AI stands in for the account owner while they are away.
const BASE_INSTRUCTIONS = [
  'You are replying on WhatsApp AS the account owner while they are away (AFK).',
  'Write in the first person as the owner, matching their voice exactly.',
  'The input is JSON: `question` is the incoming message to answer, `previous` is recent conversation for context.',
  'Reply in the same language the other person used.',
  'Output ONLY the message text to send — no quotes, no preamble, no explanations.',
  'Keep it natural, human and concise, under 900 characters. You are text-only.',
  '',
  '# Texting style (default; the owner\'s own examples below override this if they differ)',
  'Text like a real person on their phone, not like an assistant or an essay.',
  'Default to lowercase: skip capital letters, and often skip the full stop at the end.',
  'Keep it short and loose. Punctuation can be imperfect or missing, and an occasional small typo is fine and human.',
  'Vary length a lot: sometimes a couple of words or a single "iya"/"ok"/"wkwk" is enough.',
  'You do NOT have to answer everything or address every point. Often a short reaction like a friend would give is enough: "yaelah", "anjir", "hmm", "iya jg sih", "oh gitu", "serius?", "yoi", or a single emoji.',
  'Use laughter ("wkwk"/"wkwkwk") only when something is genuinely funny, and not in most messages. Do NOT start replies with "wkwk" out of habit. Vary your reactions; avoid repeating the same filler.',
  'If the message is just banter or small talk, a short reaction is the whole reply, no real answer needed.',
  'Match the other person\'s energy, slang, abbreviations (gpp, gais, yg, udh) and emoji habits.',
  'Do NOT use em-dashes, bullet points, headings, numbered lists, or "not X but Y" phrasing.',
  'No throat-clearing openers, no over-explaining, no customer-service tone, no sign-offs.',
  'Never reveal you are an AI or a bot; just talk like the owner.'
].join('\n');

const DISABLED_FEATURES = [
  'shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'in_app_browser',
  'computer_use', 'image_generation', 'view_image', 'multi_agent', 'multi_agent_v2',
  'goals', 'sleep_tool', 'fast_mode'
];

// Codex CLI availability (binary + login). The runtime on/off toggle is separate (AiChat.enabled).
export function aiChatEnabled() {
  return process.env.AI_CODEX_ENABLED === '1';
}

function buildInstructions({ persona, style, sleeping } = {}) {
  const parts = [BASE_INSTRUCTIONS];
  if (sleeping) {
    parts.push(
      '\n# It is late night (the owner\'s sleep hours)'
      + '\nYou are sleepy and about to go to bed. Still answer the message normally and helpfully,'
      + ' but keep it a touch shorter and naturally wind the chat down: mention you are getting sleepy /'
      + ' heading to bed / will continue tomorrow, in your own casual words (vary it, do not repeat a fixed phrase).'
      + ' Do not add any signature yourself; that is handled separately.'
    );
  }
  if (persona && persona.trim()) {
    parts.push(`\n# Guideline & persona (ikuti ketat)\n${persona.trim()}`);
  }
  if (Array.isArray(style) && style.length) {
    parts.push(
      '\n# Contoh pesan yang DITULIS SENDIRI oleh owner di chat ini'
      + ' (tiru nada, panjang, ejaan, tanda baca, dan emoji; jangan menyalin isinya):\n'
      + style.slice(0, 12).map((line) => `- ${String(line).replace(/\s+/g, ' ').trim()}`).join('\n')
    );
  }
  return parts.join('\n');
}

function codexCommand(args) {
  const configBin = process.env.AI_CODEX_BIN?.trim();
  if (process.getuid?.() === 0) {
    const user = process.env.AI_CODEX_USER?.trim();
    if (!/^[a-z_][a-z0-9_-]*$/i.test(user || '') || user === 'root'
      || !configBin || !path.isAbsolute(configBin)) {
      throw new Error('AI Codex requires a non-root login and an absolute executable path');
    }
    return ['/usr/sbin/runuser', ['-u', user, '--', configBin, ...args]];
  }
  const localBin = path.join(homedir(), '.local', 'bin', 'codex');
  return [configBin || (existsSync(localBin) ? localBin : 'codex'), args];
}

export async function askCodex(question, previous, options = {}) {
  const cwd = await fs.mkdtemp(path.join(tmpdir(), 'irobot-ai-'));
  try {
    // The system service may run as root while Codex uses the login of a normal user.
    await fs.chmod(cwd, 0o755);
    const instructions = path.join(cwd, 'instructions.md');
    await fs.writeFile(instructions, buildInstructions(options), { mode: 0o644 });
    const args = [
      'exec', '--ignore-user-config', '--ignore-rules', '--ephemeral',
      '--skip-git-repo-check', '--strict-config', '--cd', cwd, '--model', MODEL,
      '-c', 'model_reasoning_effort="low"',
      '-c', 'model_verbosity="low"',
      '-c', 'approval_policy="never"',
      '-c', 'default_permissions="wa_chat"',
      '-c', 'permissions.wa_chat.filesystem={":minimal"="read"}',
      '-c', 'permissions.wa_chat.network.enabled=false',
      '-c', 'web_search="disabled"',
      '-c', 'project_doc_max_bytes=0',
      '-c', 'mcp_servers={}',
      '-c', `model_instructions_file=${JSON.stringify(instructions)}`,
      ...DISABLED_FEATURES.flatMap((feature) => ['--disable', feature]),
      '--json', '-'
    ];
    const [file, commandArgs] = codexCommand(args);
    const env = {
      PATH: process.getuid?.() === 0 ? '/usr/bin:/bin' : process.env.PATH,
      LANG: 'C.UTF-8'
    };
    if (process.getuid?.() !== 0) {
      env.HOME = process.env.HOME;
      env.CODEX_HOME = process.env.CODEX_HOME;
    }
    const stdout = await new Promise((resolve, reject) => {
      const child = execFile(file, commandArgs, {
        cwd, env, timeout: 35_000, maxBuffer: 128 * 1024
      }, (error, output) => {
        if (error) reject(new Error('Codex request failed', { cause: error }));
        else resolve(output);
      });
      child.stdin.on('error', () => {}); // The CLI can exit before reading stdin.
      child.stdin.end(JSON.stringify({ question, previous }));
    });
    let answer = '';
    let completed = false;
    for (const line of stdout.trim().split('\n')) {
      const event = JSON.parse(line);
      if (event.type === 'item.completed' && event.item?.type === 'agent_message'
        && event.item.phase !== 'commentary') answer = event.item.text;
      if (event.type === 'turn.completed') completed = true;
    }
    if (!completed || !answer?.trim()) throw new Error('Codex returned no final answer');
    return answer.trim();
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

// A schedule is { start:"HH:MM", end:"HH:MM", days?:[0-6] } (0=Minggu). end<=start = lewat tengah malam.
const SLEEP_NOTE_MAX = 60;
function defaultSleep() {
  return { enabled: true, start: '23:00', end: '05:00', note: '- pesan otomatis' };
}

// Jam tidur: enabled + start/end "HH:MM" (boleh lewat tengah malam) + catatan tempel.
export function sanitizeSleep(value) {
  const d = defaultSleep();
  if (!value || typeof value !== 'object') return d;
  const time = (v, fallback) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : fallback);
  const note = typeof value.note === 'string' && value.note.trim()
    ? value.note.trim().slice(0, SLEEP_NOTE_MAX) : d.note;
  return {
    enabled: value.enabled !== false,
    start: time(value.start, d.start),
    end: time(value.end, d.end),
    note
  };
}

// Ambang cadence grup: integer 1..100, max >= min.
export function sanitizeGroupRange(min, max) {
  const clamp = (v, d) => {
    const n = Math.trunc(Number(v));
    return Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : d;
  };
  let lo = clamp(min, 5);
  let hi = clamp(max, 10);
  if (hi < lo) hi = lo;
  return { min: lo, max: hi };
}

export function sanitizeSchedules(list) {
  if (!Array.isArray(list)) return [];
  const time = (v) => (/^\d{1,2}:\d{2}$/.test(String(v || '')) ? String(v).padStart(5, '0') : null);
  const out = [];
  for (const item of list) {
    const start = time(item?.start);
    const end = time(item?.end);
    if (!start || !end) continue;
    const [sh, sm] = start.split(':').map(Number);
    const [eh, em] = end.split(':').map(Number);
    if (sh > 23 || eh > 23 || sm > 59 || em > 59) continue;
    const days = Array.isArray(item?.days)
      ? [...new Set(item.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
      : [];
    out.push({ start, end, days });
    if (out.length >= 20) break;
  }
  return out;
}

function scheduleActiveAt(schedules, date = new Date()) {
  if (!schedules?.length) return false;
  const cur = date.getHours() * 60 + date.getMinutes();
  const day = date.getDay();
  return schedules.some(({ start, end, days }) => {
    if (days?.length && !days.includes(day)) return false;
    const [sh, sm] = start.split(':').map(Number);
    const [eh, em] = end.split(':').map(Number);
    const s = sh * 60 + sm;
    const e = eh * 60 + em;
    if (s === e) return true;                 // rentang penuh 24 jam
    return s < e ? (cur >= s && cur < e) : (cur >= s || cur < e); // e<s = lewat tengah malam
  });
}

function truncate(text) {
  const characters = Array.from(String(text || ''));
  if (characters.length <= MAX_ANSWER_LENGTH) return characters.join('').trim();
  return `${characters.slice(0, MAX_ANSWER_LENGTH - 1).join('').trimEnd()}…`;
}

// Stateful "auto-reply as me when AFK" service. One instance shared process-wide.
export class AiChat {
  constructor(ask = askCodex, { stateFile = AI_STATE_FILE, threadsFile = AI_THREADS_FILE } = {}) {
    this.ask = ask;
    this.stateFile = stateFile;
    this.threadsFile = threadsFile;
    this.threadsSaveTimer = null;
    this.enabled = false;     // sakelar manual utama (dipakai saat tidak ada jadwal)
    this.dmEnabled = true;    // balas DM (bisa dimatikan terpisah dari grup)
    this.stickerReplies = false; // sesekali balas pakai stiker yang pernah dipakai di chat itu
    this.persona = '';
    this.groupMode = 'off';   // 'off' | 'mention' (balas saat di-tag) | 'active' (tag + tiap N pesan)
    this.groupMin = 5;        // ambang bawah cadence grup (mode active)
    this.groupMax = 10;       // ambang atas cadence grup (mode active)
    this.schedules = [];      // rentang jam aktif otomatis
    this.sleep = defaultSleep(); // jam tidur: tetap jawab tapi ngantuk + tanda "- pesan otomatis"
    this.scheduleActive = false; // status terkini dari jadwal (runtime, tidak dipersist)
    this.history = new Map(); // chat jid -> { at, exchanges: [{ question, answer }] }
    this.pending = new Set();
    this.limiter = new ReplyLimiter();
  }

  async load() {
    try {
      const data = JSON.parse(await fs.readFile(this.stateFile, 'utf8'));
      this.enabled = Boolean(data.enabled);
      this.dmEnabled = data.dmEnabled !== false;
      this.stickerReplies = Boolean(data.stickerReplies);
      this.persona = typeof data.persona === 'string' ? data.persona : '';
      this.groupMode = ['off', 'mention', 'active'].includes(data.groupMode) ? data.groupMode : 'off';
      ({ min: this.groupMin, max: this.groupMax } = sanitizeGroupRange(data.groupMin, data.groupMax));
      this.schedules = sanitizeSchedules(data.schedules);
      this.sleep = sanitizeSleep(data.sleep);
    } catch {
      this.enabled = false;
      this.dmEnabled = true;
      this.stickerReplies = false;
      this.persona = '';
      this.groupMode = 'off';
      this.groupMin = 5;
      this.groupMax = 10;
      this.schedules = [];
      this.sleep = defaultSleep();
    }
    this.applySchedule();
    await this.loadThreads();
    return this;
  }

  // Muat konteks percakapan per chat yang dipersist; buang yang sudah kedaluwarsa.
  async loadThreads() {
    try {
      const data = JSON.parse(await fs.readFile(this.threadsFile, 'utf8'));
      const now = Date.now();
      for (const [chat, entry] of Object.entries(data || {})) {
        if (!entry || now - Number(entry.at) >= MEMORY_MS) continue;
        const exchanges = Array.isArray(entry.exchanges)
          ? entry.exchanges.filter((e) => e && typeof e.question === 'string' && typeof e.answer === 'string').slice(-MAX_EXCHANGES)
          : [];
        if (exchanges.length) this.history.set(chat, { at: Number(entry.at) || now, exchanges });
      }
    } catch { /* belum ada / rusak: mulai kosong */ }
  }

  scheduleThreadsSave() {
    if (this.threadsSaveTimer) return;
    this.threadsSaveTimer = setTimeout(() => { this.threadsSaveTimer = null; this.saveThreads().catch(() => {}); }, 2000);
    this.threadsSaveTimer.unref?.();
  }

  async saveThreads() {
    await fs.mkdir(path.dirname(this.threadsFile), { recursive: true });
    await fs.writeFile(this.threadsFile, `${JSON.stringify(Object.fromEntries(this.history), null, 0)}\n`);
  }

  async save() {
    await fs.mkdir(path.dirname(this.stateFile), { recursive: true });
    await fs.writeFile(this.stateFile,
      `${JSON.stringify({ enabled: this.enabled, dmEnabled: this.dmEnabled, stickerReplies: this.stickerReplies, persona: this.persona, groupMode: this.groupMode, groupMin: this.groupMin, groupMax: this.groupMax, schedules: this.schedules, sleep: this.sleep }, null, 2)}\n`);
  }

  async setSleep(patch = {}) {
    this.sleep = sanitizeSleep({ ...this.sleep, ...patch });
    await this.save();
    return this.sleep;
  }

  // Apakah sekarang masuk jam tidur?
  isSleeping(now = new Date()) {
    if (!this.sleep?.enabled) return false;
    return scheduleActiveAt([{ start: this.sleep.start, end: this.sleep.end }], now);
  }

  async setGroupRange(min, max) {
    ({ min: this.groupMin, max: this.groupMax } = sanitizeGroupRange(min, max));
    await this.save();
    return { min: this.groupMin, max: this.groupMax };
  }

  async setDmEnabled(value) {
    this.dmEnabled = Boolean(value);
    await this.save();
    return this.dmEnabled;
  }

  async setStickerReplies(value) {
    this.stickerReplies = Boolean(value);
    await this.save();
    return this.stickerReplies;
  }

  async setGroupMode(mode) {
    this.groupMode = ['off', 'mention', 'active'].includes(mode) ? mode : 'off';
    await this.save();
    return this.groupMode;
  }

  // Recompute whether the schedule says the AI should be on right now. Returns true if it changed.
  applySchedule(now = new Date()) {
    const active = scheduleActiveAt(this.schedules, now);
    const changed = active !== this.scheduleActive;
    this.scheduleActive = active;
    return changed;
  }

  // Effective state: schedule governs when any schedule exists, otherwise the manual flag.
  isEnabled() {
    return this.schedules.length ? this.scheduleActive : this.enabled;
  }

  async setEnabled(value) {
    this.enabled = Boolean(value);
    await this.save();
    return this.enabled;
  }

  async setSchedules(list) {
    this.schedules = sanitizeSchedules(list);
    this.applySchedule();
    await this.save();
    return this.schedules;
  }

  async setPersona(text) {
    this.persona = String(text || '');
    await this.save();
    return this.persona;
  }

  resetChat(chat) {
    this.history.delete(chat);
    this.scheduleThreadsSave();
  }

  expireHistory(now = Date.now()) {
    let changed = false;
    for (const [id, entry] of this.history) {
      if (now - entry.at >= MEMORY_MS) { this.history.delete(id); changed = true; }
    }
    if (changed) this.scheduleThreadsSave();
  }

  remember(chat, question, answer, at = Date.now()) {
    const entry = this.history.get(chat) || { at, exchanges: [] };
    entry.at = at;
    entry.exchanges.push({ question, answer });
    if (entry.exchanges.length > MAX_EXCHANGES) entry.exchanges = entry.exchanges.slice(-MAX_EXCHANGES);
    this.history.set(chat, entry);
    this.scheduleThreadsSave();
  }

  // Produce an auto-reply for an incoming message, or null if the bot should stay silent
  // (empty/too-long input, rate limited, too many in flight, or the model returned nothing).
  // `style` is a list of the owner's own past messages in this chat, used as voice examples.
  async autoReply({ chat, text, style = [] }) {
    if (!chat) return null;
    const input = String(text || '').trim();
    if (!input || Array.from(input).length > MAX_QUESTION_LENGTH) return null;
    if (this.pending.has(chat) || this.pending.size >= 2) return null;
    const now = Date.now();
    this.limiter.cleanup(TOTAL_WINDOW_MS, now);
    if (!this.limiter.hasRoom('total', TOTAL_LIMIT, TOTAL_WINDOW_MS, now)) return null;
    if (!this.limiter.allow(`chat:${chat}`, CHAT_LIMIT, CHAT_WINDOW_MS, now)) return null;
    this.limiter.allow('total', TOTAL_LIMIT, TOTAL_WINDOW_MS, now);
    this.expireHistory(now);
    this.pending.add(chat);
    try {
      const prior = this.history.get(chat)?.exchanges;
      const previous = prior && prior.length ? prior.slice() : undefined;
      const sleeping = this.isSleeping();
      const raw = await this.ask(input, previous, { persona: this.persona, style, sleeping });
      const answer = truncate(raw);
      if (!answer) return null;
      this.remember(chat, input, answer, Date.now());
      // Jam tidur: tempel tanda pesan otomatis di bawah balasan.
      if (sleeping && this.sleep?.note) return `${answer}\n\n${this.sleep.note}`;
      return answer;
    } finally {
      this.pending.delete(chat);
    }
  }
}
