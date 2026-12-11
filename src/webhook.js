import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { atomicJson } from './storage.js';
import { WEBHOOK_FILE } from './config.js';
import { vpnHosts } from './importantWeb.js';

// A webhook, Discord-style: another service POSTs to /hook/<token> and the bot relays the text
// to a WhatsApp group. It listens only on loopback and the private VPN addresses (Tailscale and
// NetBird) — never on the LAN or any public interface — and the random token is the only secret.
const LOOPBACK = { ip: '127.0.0.1', kind: 'local' };
const MAX_BODY = 16 * 1024;
const MAX_MESSAGE_CHARS = 4096;
const RETRY_BIND_MS = 60_000;
// A small rate limit so a looping service can never flood the WhatsApp group.
const RATE_WINDOW_MS = 10_000;
const RATE_MAX = 20;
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
      content = String(data.content ?? data.text ?? data.message ?? '');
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

// Persists the webhook's on/off state, secret token and target chat to data/webhook.json.
// The target is whichever chat the admin ran ,webhook on in — any group or DM, not a fixed name.
export class WebhookConfigStore {
  constructor(filePath = WEBHOOK_FILE) {
    this.filePath = filePath;
    this.data = { enabled: false, token: null, targetJid: null, targetName: null, createdAt: null };
  }

  async load() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        this.data = {
          enabled: Boolean(parsed.enabled),
          token: typeof parsed.token === 'string' ? parsed.token : null,
          // Accept the older groupJid/groupName field names from an earlier version.
          targetJid: typeof (parsed.targetJid ?? parsed.groupJid) === 'string' ? (parsed.targetJid ?? parsed.groupJid) : null,
          targetName: typeof (parsed.targetName ?? parsed.groupName) === 'string' ? (parsed.targetName ?? parsed.groupName) : null,
          createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : null
        };
      }
    } catch { /* no file yet: keep defaults */ }
    return this.snapshot();
  }

  snapshot() { return { ...this.data }; }
  get enabled() { return this.data.enabled && Boolean(this.data.token); }

  async save() { await atomicJson(this.filePath, this.data); }

  // Turn on (creating a token if there is none) and bind to the target chat.
  async enable({ targetJid, targetName }) {
    this.data.enabled = true;
    if (!this.data.token) this.data.token = generateWebhookToken();
    if (!this.data.createdAt) this.data.createdAt = new Date().toISOString();
    this.data.targetJid = targetJid;
    this.data.targetName = targetName;
    await this.save();
    return this.snapshot();
  }

  // Issue a fresh token, invalidating every old link; stays enabled, keeps the target.
  async reset() {
    this.data.token = generateWebhookToken();
    this.data.enabled = true;
    this.data.createdAt = new Date().toISOString();
    await this.save();
    return this.snapshot();
  }

  // Turn off and drop the token so old links stop working.
  async disable() {
    this.data = { enabled: false, token: null, targetJid: null, targetName: null, createdAt: null };
    await this.save();
    return this.snapshot();
  }
}

export class WebhookServer {
  constructor({ port = 8791, logger = null, resolveHost = vpnHosts, deliver, targetName = () => '' } = {}) {
    this.port = port;
    this.logger = logger;
    this.resolveHost = resolveHost;
    this.deliver = deliver;
    this.targetName = targetName;
    this.token = null;
    this.servers = new Map();
    this.listening = [];
    this.retryTimer = null;
    this.starting = null;
    this.hits = [];
  }

  get running() { return [...this.servers.values()].some((server) => server.listening); }
  get hosts() { return [...this.listening]; }

  log(level, message, meta) {
    this.logger?.[level]?.(message, meta)?.catch?.(() => {});
  }

  setToken(token) { this.token = token || null; }

  // Full webhook URLs for every address we listen on (loopback first), for the ,webhook command.
  urls() {
    if (!this.token) return [];
    return this.listening.map((host) => ({
      kind: host.kind,
      name: host.name || null,
      url: `http://${host.name || host.ip}:${this.port}/hook/${this.token}`
    }));
  }

  start() {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.starting ||= this.bind().finally(() => { this.starting = null; });
    return this.starting;
  }

  async bind() {
    const vpn = await this.resolveHost().catch(() => []);
    const wanted = [LOOPBACK, ...vpn.filter((item) => item?.ip && item.ip !== LOOPBACK.ip)];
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

  allow() {
    const now = Date.now();
    this.hits = this.hits.filter((time) => now - time < RATE_WINDOW_MS);
    if (this.hits.length >= RATE_MAX) return false;
    this.hits.push(now);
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
    if (!this.token || !tokensMatch(decodeURIComponent(match[1]), this.token)) {
      this.send(res, 401, { error: 'Token webhook salah.' });
      return;
    }
    // Discord-style: GET returns the webhook's identity without sending anything.
    if (req.method === 'GET') {
      this.send(res, 200, { ok: true, name: 'webhook', target: this.targetName() || null });
      return;
    }
    if (req.method !== 'POST') { this.send(res, 405, { error: 'Pakai POST.' }); return; }
    if (!this.allow()) { this.send(res, 429, { error: 'Terlalu banyak pesan, coba lagi sebentar.' }); return; }
    const raw = await this.readBody(req);
    const payload = parseWebhookPayload(req.headers['content-type'], raw);
    try {
      await this.deliver(payload);
    } catch (error) {
      this.send(res, error.status || 503, { error: error.message || 'Gagal mengirim ke grup.' });
      return;
    }
    this.send(res, 200, { ok: true });
  }
}
