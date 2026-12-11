import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { UserInputError } from './errors.js';
import { ReplyLimiter } from './workerServices.js';

// Cheapest/lightest Codex model ("fast and affordable model for easier tasks").
// Override with AI_CODEX_MODEL in .env to use another model.
const MODEL = process.env.AI_CODEX_MODEL?.trim() || 'gpt-6-luna';
const MAX_QUESTION_LENGTH = 1000;
const MAX_ANSWER_LENGTH = 900;
const USER_WINDOW_MS = 10 * 60_000;
const TOTAL_WINDOW_MS = 60 * 60_000;
const MEMORY_MS = 30 * 60_000;
const INSTRUCTIONS = 'You are IrOBot, a text-only WhatsApp assistant. The input is JSON. Answer question in the user’s language. If provided, use previous only as conversation context. Keep replies concise and under 900 characters.';
const DISABLED_FEATURES = [
  'shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'in_app_browser',
  'computer_use', 'image_generation', 'view_image', 'multi_agent', 'multi_agent_v2',
  'goals', 'sleep_tool', 'fast_mode'
];

export function aiChatEnabled() {
  return process.env.AI_CODEX_ENABLED === '1';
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

export async function askCodex(question, previous) {
  const cwd = await fs.mkdtemp(path.join(tmpdir(), 'irobot-ai-'));
  try {
    // The system service may run as root while Codex uses the login of a normal user.
    await fs.chmod(cwd, 0o755);
    const instructions = path.join(cwd, 'instructions.md');
    await fs.writeFile(instructions, INSTRUCTIONS, { mode: 0o644 });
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

export class AiChat {
  constructor(ask = askCodex) {
    this.ask = ask;
    this.history = new Map();
    this.pending = new Set();
    this.limiter = new ReplyLimiter();
  }

  async reply({ bot, chat, actor, question, prefix }) {
    if (!actor) throw new UserInputError('Pengirim pesan AI tidak dikenali.');
    const key = JSON.stringify([bot, chat, actor]);
    const input = question.trim();
    const usage = `Ketik ${prefix}ai <pesan> untuk ngobrol atau ${prefix}ai reset untuk memulai ulang.`;
    if (!input) return usage;
    if (this.pending.has(key)) throw new UserInputError('Tunggu jawaban AI sebelumnya.');
    if (input.toLowerCase() === 'reset') {
      this.history.delete(key);
      return 'Percakapan AI di chat ini sudah direset.';
    }
    if (Array.from(input).length > MAX_QUESTION_LENGTH) {
      throw new UserInputError(`Pesan AI maksimal ${MAX_QUESTION_LENGTH} karakter.`);
    }
    if (this.pending.size >= 2) throw new UserInputError('AI sedang sibuk. Coba lagi sebentar.');
    const now = Date.now();
    this.limiter.cleanup(TOTAL_WINDOW_MS, now);
    if (!this.limiter.hasRoom('total', 20, TOTAL_WINDOW_MS, now)) {
      throw new UserInputError('Kuota AI bot untuk satu jam sudah tercapai. Coba lagi nanti.');
    }
    if (!this.limiter.allow(`user:${actor}`, 5, USER_WINDOW_MS, now)) {
      throw new UserInputError('Batas AI adalah 5 pesan per 10 menit per pengirim. Coba lagi nanti.');
    }
    this.limiter.allow('total', 20, TOTAL_WINDOW_MS, now);
    for (const [id, entry] of this.history) {
      if (now - entry.at >= MEMORY_MS) this.history.delete(id);
    }
    this.pending.add(key);
    try {
      const characters = Array.from(await this.ask(input, this.history.get(key)?.exchange));
      const answer = characters.length > MAX_ANSWER_LENGTH
        ? `${characters.slice(0, MAX_ANSWER_LENGTH - 1).join('').trimEnd()}…`
        : characters.join('');
      this.history.set(key, { at: Date.now(), exchange: { question: input, answer } });
      return answer;
    } finally {
      this.pending.delete(key);
    }
  }
}
