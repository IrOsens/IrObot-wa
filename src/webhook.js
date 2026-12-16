import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { UserInputError } from './errors.js';
import { atomicJson, quarantineCorrupt } from './storage.js';
import { WEBHOOK_FILE } from './config.js';
import { vpnHosts } from './importantWeb.js';

// Webhooks, Discord-style: another service POSTs to /hook/<token> and the bot relays the text to
// WhatsApp. Each webhook has its own link, sending account and target; they are managed on the
// Web UI dashboard (and one per bot with ,webhook in a chat). The server listens only on the
// Tailscale and NetBird addresses, never on the LAN or a public interface, and the random token
// in the link is the only secret.
const MAX_BODY = 16 * 1024;
const MAX_MESSAGE_CHARS = 4096;
const RETRY_BIND_MS = 60_000;
// A small rate limit per webhook so a looping service can never flood a WhatsApp chat.
const RATE_WINDOW_MS = 10_000;
const RATE_MAX = 20;
export const WEBHOOK_LIMIT = 25;
const NAME_MAX = 60;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer'
};

export function generateWebhookToken() {
  return crypto.randomBytes(24).toString('base64url');
}

// Constant-time string compare that never throws on a length mismatch.
export function tokensMatch(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Text of Discord embeds, for services that send only those.
function embedText(embeds) {
  if (!Array.isArray(embeds)) return '';
  return embeds.filter((item) => item && typeof item === 'object').map((item) => [
    item.title && `*${item.title}*`,
    item.description,
    ...(Array.isArray(item.fields) ? item.fields.map((field) => `${field?.name ?? ''}: ${field?.value ?? ''}`) : []),
    item.url
  ].filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
}

// Pull the message text out of a Discord-style JSON body, a plain-text body, or a form post.
export function parseWebhookPayload(contentType, raw) {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  const body = raw.toString('utf8');
  let content = '';
  let username = '';
  if (type === 'application/json') {
    let data;
    try { data = JSON.parse(body || '{}'); } catch { throw Object.assign(new Error('Body JSON tidak valid.'), { status: 400 }); }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      content = [data.content ?? data.text ?? data.message, embedText(data.embeds)].filter(Boolean).join('\n\n');
      username = String(data.username ?? data.source ?? '');
    } else {
      content = String(data ?? '');
    }
  } else if (type === 'application/x-www-form-urlencoded') {
    const params = new URLSearchParams(body);
    content = params.get('content') || params.get('text') || params.get('message') || '';
    username = params.get('username') || params.get('source') || '';
  } else {
    content = body;
  }
  content = content.replace(/\r\n/g, '\n').trim();
  username = username.trim().replace(/[\r\n]+/g, ' ').slice(0, 64);
  if (!content) throw Object.assign(new Error('Pesan kosong. Kirim {"content":"..."} atau teks biasa.'), { status: 400 });
  if (content.length > MAX_MESSAGE_CHARS) content = `${content.slice(0, MAX_MESSAGE_CHARS)}…`;
  return { content, username };
}

// One webhook. sender: 'second' (whichever worker has the "second" service), 'me', or a worker's
// phone number (worker ids are renumbered, numbers are not). target: 'me' (the main account's own
// number) or a chat JID. command: the one managed with ,webhook in a chat.
function normalizeHook(item) {
  if (!item || typeof item.token !== 'string' || !item.token) return null;
  return {
    id: String(item.id || crypto.randomBytes(6).toString('hex')),
    name: cleanName(item.name),
    token: item.token,
    enabled: item.enabled !== false,
    sender: String(item.sender || 'second'),
    target: String(item.target || 'me'),
    targetName: String(item.targetName || ''),
    ...(item.command && { command: true }),
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString()
  };
}

const cleanName = (value) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) || 'Webhook';

// All webhooks, in data/webhook.json.
export class WebhookConfigStore {
  constructor(filePath = WEBHOOK_FILE) {
    this.filePath = filePath;
    this.hooks = [];
  }

  async load() {
    let parsed = null;
    try {
      parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') await quarantineCorrupt(this.filePath);
    }
    if (Array.isArray(parsed?.hooks)) this.hooks = parsed.hooks.map(normalizeHook).filter(Boolean);
    else if (parsed?.token) {
      // Before there could be several: the single ,webhook, sent by the main account.
      this.hooks = [normalizeHook({
        token: parsed.token,
        enabled: Boolean(parsed.enabled),
        name: 'Webhook chat',
        sender: 'me',
        target: parsed.targetJid ?? parsed.groupJid,
        targetName: parsed.targetName ?? parsed.groupName,
        createdAt: parsed.createdAt,
        command: true
      })];
    }
    return this.list();
  }

  async save() { await atomicJson(this.filePath, { hooks: this.hooks }); }

  list() { return this.hooks.map((hook) => ({ ...hook })); }
  get anyEnabled() { return this.hooks.some((hook) => hook.enabled); }
  get commandHook() { return this.hooks.find((hook) => hook.command) || null; }

  get(id) {
    const hook = this.hooks.find((item) => item.id === id);
    if (!hook) throw new UserInputError('Webhook tidak ditemukan.');
    return hook;
  }

  findByToken(token) {
    return this.hooks.find((hook) => hook.enabled && tokensMatch(token, hook.token)) || null;
  }

  async create(fields = {}) {
    if (this.hooks.length >= WEBHOOK_LIMIT) throw new UserInputError(`Maksimal ${WEBHOOK_LIMIT} webhook.`);
    const hook = normalizeHook({ ...fields, id: null, token: generateWebhookToken(), createdAt: null });
    this.hooks.push(hook);
    await this.save();
    return { ...hook };
  }

  async update(id, patch = {}) {
    const hook = this.get(id);
    for (const key of ['sender', 'target', 'targetName']) if (patch[key] !== undefined) hook[key] = String(patch[key]);
    if (patch.name !== undefined) hook.name = cleanName(patch.name);
    if (patch.enabled !== undefined) hook.enabled = Boolean(patch.enabled);
    await this.save();
    return { ...hook };
  }

  // A fresh token: every old link of this webhook stops working.
  async regenerate(id) {
    const hook = this.get(id);
    hook.token = generateWebhookToken();
    await this.save();
    return { ...hook };
  }

  async remove(id) {
    this.get(id);
    this.hooks = this.hooks.filter((hook) => hook.id !== id);
    await this.save();
  }

  // ,webhook on: the command's own webhook, (re)bound to the chat it was typed in.
  async bindCommandHook({ target, targetName }) {
    const existing = this.commandHook;
    if (existing) return this.update(existing.id, { target, targetName, enabled: true });
    return this.create({ name: 'Webhook chat', sender: 'me', target, targetName, command: true });
  }
}

export class WebhookServer {
  // findHook(token) gives the enabled webhook for a link; deliver(hook, payload) sends the message.
  constructor({ port = 8791, logger = null, resolveHost = vpnHosts, findHook, deliver } = {}) {
    this.port = port;
    this.logger = logger;
    this.resolveHost = resolveHost;
    this.findHook = findHook;
    this.deliver = deliver;
    this.active = false;
    this.servers = new Map();
    this.listening = [];
    this.retryTimer = null;
    this.starting = null;
    this.hits = new Map();
  }

  get running() { return [...this.servers.values()].some((server) => server.listening); }
  get hosts() { return [...this.listening]; }

  log(level, message, meta) {
    this.logger?.[level]?.(message, meta)?.catch?.(() => {});
  }

  // A webhook's link on every address we listen on.
  urls(token) {
    return this.listening.map((host) => ({ kind: host.kind, url: `http://${host.name || host.ip}:${this.port}/hook/${token}` }));
  }

  start() {
    this.active = true;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.starting ||= this.bind().finally(() => { this.starting = null; });
    return this.starting;
  }

  async bind() {
    const wanted = (await this.resolveHost().catch(() => [])).filter((item) => item?.ip);
    if (!wanted.length) this.log('warn', 'Webhook waiting for a Tailscale/NetBird IP');
    for (const [ip, server] of this.servers) {
      if (wanted.some((item) => item.ip === ip)) continue;
      this.servers.delete(ip);
      server.close();
    }
    for (const host of wanted) {
      if (this.servers.has(host.ip)) continue;
      try {
        this.servers.set(host.ip, await this.listen(host.ip));
        this.log('info', 'Webhook listening', { url: `http://${host.ip}:${this.port}`, via: host.kind });
      } catch (error) {
        this.log('error', 'Webhook failed to listen', { host: host.ip, port: this.port, error: error.message });
      }
    }
    this.listening = wanted.filter((item) => this.servers.has(item.ip));
    if (!this.active) { await this.stop(); return; } // switched off while it was starting
    // A VPN address can come up after the bot starts; keep re-checking for it.
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.start().catch(() => {}); }, RETRY_BIND_MS);
    this.retryTimer.unref?.();
  }

  async listen(host) {
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        if (!res.headersSent) this.send(res, error.status || 500, { error: error.status ? error.message : 'Server error' });
        else res.destroy();
        if (!error.status) this.log('error', 'Webhook request failed', { error: error.message });
      });
    });
    server.requestTimeout = 30_000;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, host, () => { server.off('error', reject); resolve(); });
    });
    return server;
  }

  async stop() {
    this.active = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const servers = [...this.servers.values()];
    this.servers.clear();
    this.listening = [];
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(() => resolve()))));
  }

  send(res, status, body) {
    const buffer = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
      'Content-Length': buffer.length
    });
    res.end(buffer);
  }

  allow(hookId) {
    const now = Date.now();
    const recent = (this.hits.get(hookId) || []).filter((time) => now - time < RATE_WINDOW_MS);
    this.hits.set(hookId, recent);
    if (recent.length >= RATE_MAX) return false;
    recent.push(now);
    return true;
  }

  async readBody(req) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw Object.assign(new Error('Body terlalu besar.'), { status: 413 });
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://local');
    const match = url.pathname.match(/^\/hook\/([^/]+)\/?$/);
    if (!match) { this.send(res, 404, { error: 'Not found' }); return; }
    const hook = this.findHook(match[1]);
    if (!hook) {
      this.send(res, 401, { error: 'Token webhook salah.' });
      return;
    }
    // Discord-style: GET returns the webhook's identity without sending anything.
    if (req.method === 'GET') {
      this.send(res, 200, { ok: true, name: hook.name, target: hook.target === 'me' ? 'akun utama' : hook.targetName || null });
      return;
    }
    if (req.method !== 'POST') { this.send(res, 405, { error: 'Pakai POST.' }); return; }
    if (!this.allow(hook.id)) { this.send(res, 429, { error: 'Terlalu banyak pesan, coba lagi sebentar.' }); return; }
    const raw = await this.readBody(req);
    const payload = parseWebhookPayload(req.headers['content-type'], raw);
    try {
      await this.deliver(hook, payload);
    } catch (error) {
      this.send(res, error.status || 503, { error: error.message || 'Gagal mengirim pesan.' });
      return;
    }
    this.send(res, 200, { ok: true });
  }
}
