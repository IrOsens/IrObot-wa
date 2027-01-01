import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileTypeFromBuffer } from 'file-type';
import { runTool } from './tools.js';
import { isStickerId } from './stickerLibrary.js';
import { ASSISTANT_OFF, ASSISTANT_EFFORTS, ASSISTANT_MAX_EXTRA_CHATS, ASSISTANT_MAX_MESSAGES, ASSISTANT_RANGES, defaultAssistantModel, listAssistantModels, ChatAssistant, MAX_TRANSCRIPT, buildPrompt, buildTranscript, createPeople, checkQuestion, effortFor, extraChatsFor, modelFor, rangeFor } from './chatAssistant.js';
import { aiProviders } from './aiProviders.js';
import { UserInputError } from './errors.js';
import { computeChatStats } from './chatStats.js';

const STATIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'importantWeb');
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/status': ['status.html', 'text/html; charset=utf-8'],
  '/status.html': ['status.html', 'text/html; charset=utf-8'],
  '/status.js': ['status.js', 'text/javascript; charset=utf-8'],
  '/saved': ['saved.html', 'text/html; charset=utf-8'],
  '/saved.html': ['saved.html', 'text/html; charset=utf-8'],
  '/saved.js': ['saved.js', 'text/javascript; charset=utf-8'],
  '/stickers': ['stickers.html', 'text/html; charset=utf-8'],
  '/stickers.html': ['stickers.html', 'text/html; charset=utf-8'],
  '/stickers.js': ['stickers.js', 'text/javascript; charset=utf-8'],
  '/sticker-ui.js': ['sticker-ui.js', 'text/javascript; charset=utf-8'],
  '/assistant.js': ['assistant.js', 'text/javascript; charset=utf-8'],
  '/stats.js': ['stats.js', 'text/javascript; charset=utf-8'],
  '/merge.js': ['merge.js', 'text/javascript; charset=utf-8'],
  '/stickers.css': ['stickers.css', 'text/css; charset=utf-8'],
  '/ui.js': ['ui.js', 'text/javascript; charset=utf-8'],
  '/pwa.js': ['pwa.js', 'text/javascript; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  '/icon-maskable.png': ['icon-maskable.png', 'image/png'],
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png']
};
const COOKIE = 'iw_session';
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store'
};
const MAX_BODY = 16 * 1024;
const STICKER_BULK_MAX_BODY = 4 * 1024 * 1024; // a selection of about 100,000 sticker ids
const UPLOAD_MAX_BODY = 64 * 1024 * 1024;
const RETRY_BIND_MS = 60_000;

function dateRange(params) {
  const parse = (key) => {
    const date = params.get(key);
    if (!date) return null;
    const utc = Date.parse(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(utc)
      || new Date(utc).toISOString().slice(0, 10) !== date) throw new Error('Tanggal tidak valid.');
    return Date.parse(`${date}T00:00:00+07:00`);
  };
  const start = parse('from');
  const end = parse('to');
  if (start !== null && end !== null && end < start) throw new Error('Tanggal akhir harus setelah atau sama dengan tanggal awal.');
  return { since: start ?? -Infinity, before: end === null ? Infinity : end + 86_400_000 };
}

export async function tailscaleIp() {
  try {
    const { stdout } = await runTool('tailscale', ['ip', '-4'], { timeout: 5000 });
    return stdout.split(/\s+/).find((item) => /^100\.\d+\.\d+\.\d+$/.test(item)) || null;
  } catch {
    return null;
  }
}

const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

// NetBird peer address and name (e.g. 100.122.x.x, minipc.netbird.cloud). Falls back to the
// WireGuard interface NetBird creates (wt0) when the CLI is missing or the daemon is slow.
export async function netbirdAddress({ run = runTool, interfaces = os.networkInterfaces } = {}) {
  try {
    const { stdout } = await run('netbird', ['status', '--json'], { timeout: 5000 });
    const status = JSON.parse(stdout);
    const ip = String(status.netbirdIp || '').split('/')[0];
    if (IPV4.test(ip)) return { ip, fqdn: String(status.fqdn || '').replace(/\.$/, '') || null };
  } catch { /* not installed / not connected */ }
  for (const [name, entries] of Object.entries(interfaces() || {})) {
    if (!/^(wt\d+|nb-|netbird)/i.test(name)) continue;
    const entry = (entries || []).find((item) => item.family === 'IPv4' && !item.internal);
    if (entry) return { ip: entry.address, fqdn: null };
  }
  return null;
}

// Every private-network address the Web UI may listen on: Tailscale and NetBird.
export async function vpnHosts() {
  const [tailscale, netbird] = await Promise.all([tailscaleIp(), netbirdAddress()]);
  const hosts = [];
  if (tailscale) hosts.push({ ip: tailscale, kind: 'tailscale' });
  if (netbird && netbird.ip !== tailscale) hosts.push({ ip: netbird.ip, kind: 'netbird', name: netbird.fqdn });
  return hosts;
}

function normalizeHosts(value) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.map((item) => (typeof item === 'string' ? { ip: item, kind: 'fixed' } : item)).filter((item) => item?.ip);
}

function parseCookies(header = '') {
  const result = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0) result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return result;
}

function send(res, status, body, headers = {}) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': typeof body === 'string' || Buffer.isBuffer(body) ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Content-Length': buffer.length,
    ...headers
  });
  res.end(buffer);
}

const json = (res, status, value, headers) => send(res, status, value, headers);

async function readRaw(req, limit) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) throw Object.assign(new Error('File terlalu besar (maks 64 MB).'), { status: 413 });
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('File terlalu besar (maks 64 MB).'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req, limit = MAX_BODY) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('Bad JSON'), { status: 400 }); }
}

// Sends a decrypted buffer; supports Range so audio/video can seek on every browser.
async function sendBinary(req, res, buffer, { fileName = '', download = false } = {}) {
  const type = (await fileTypeFromBuffer(buffer).catch(() => null))?.mime || 'application/octet-stream';
  const headers = { ...SECURITY_HEADERS, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' };
  if (download || fileName) headers['Content-Disposition'] = `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(fileName || 'file')}`;
  const range = String(req.headers.range || '').match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : buffer.length - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : buffer.length - 1;
    start = Math.max(0, start);
    end = Math.min(buffer.length - 1, end);
    if (start > end) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${buffer.length}` });
      res.end();
      return;
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${buffer.length}`, 'Content-Length': end - start + 1 });
    res.end(buffer.subarray(start, end + 1));
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': buffer.length });
  res.end(buffer);
}

// The Web UI for workers with the "important" service. Listens only on the private VPN
// addresses (Tailscale and NetBird), never on the LAN or public interfaces.
export class ImportantWeb {
  constructor({ auth, store, workers, config = null, control = null, saved = null, compose = null, status = null, stickers = null, gifs = null, webhooks = null, backup = null, port = 8790, host = '', logger = null, resolveHost = vpnHosts, exportSticker = null, assistant = null, ai = aiProviders }) {
    this.ai = ai;
    this.exportSticker = exportSticker;
    this.assistant = assistant || new ChatAssistant();
    this.auth = auth;
    this.store = store;
    this.workers = workers;
    this.config = config;
    this.control = control;
    this.compose = compose;
    this.statusProvider = status;
    this.saved = saved;
    this.port = port;
    this.fixedHost = host;
    this.logger = logger;
    this.resolveHost = resolveHost;
    this.servers = new Map();
    this.listening = [];
    this.clients = new Set();
    this.retryTimer = null;
    this.static = new Map();
    this.onStoreEvent = (payload) => this.broadcast('message', payload);
    this.onStorePurge = (payload) => this.broadcast('purge', payload);
    this.gifs = gifs;
    this.webhooks = webhooks;
    this.backup = backup;
    this.stickers = stickers;
    // Debounced: a burst of incoming stickers is one refresh in the open sticker panels.
    stickers?.onChange?.(() => {
      clearTimeout(this.stickerTimer);
      this.stickerTimer = setTimeout(() => this.broadcastAll('stickers', {}), 500);
      this.stickerTimer.unref?.();
    });
  }

  get server() { return this.servers.values().next().value || null; }
  get host() { return this.listening[0]?.ip || null; }
  get hosts() { return [...this.listening]; }
  get url() { return this.host ? `http://${this.host}:${this.port}` : null; }
  get running() { return [...this.servers.values()].some((server) => server.listening); }

  log(level, message, meta) {
    this.logger?.[level]?.(message, meta)?.catch?.(() => {});
  }

  start() {
    if (this.retryTimer) return Promise.resolve();
    if (this.servers.size && this.fixedHost) return Promise.resolve();
    this.starting ||= this.bind().finally(() => { this.starting = null; });
    return this.starting;
  }

  async bind() {
    const wanted = normalizeHosts(this.fixedHost || await this.resolveHost());
    for (const [file] of Object.values(STATIC_FILES)) {
      if (!this.static.has(file)) this.static.set(file, await fs.readFile(path.join(STATIC_DIR, file)));
    }
    // Drop listeners whose VPN address went away (e.g. NetBird reassigned its IP).
    for (const [ip, server] of this.servers) {
      if (wanted.some((item) => item.ip === ip)) continue;
      this.servers.delete(ip);
      server.close();
    }
    let lastError = null;
    for (const host of wanted) {
      if (this.servers.has(host.ip)) continue;
      try {
        this.servers.set(host.ip, await this.listen(host.ip));
        this.log('info', 'Important Web UI listening', { url: `http://${host.ip}:${this.port}`, via: host.kind });
      } catch (error) {
        lastError = error;
        this.log('error', 'Important Web UI failed to listen', { host: host.ip, port: this.port, error: error.message });
      }
    }
    const firstStart = !this.listening.length && this.servers.size;
    this.listening = wanted.filter((item) => this.servers.has(item.ip));
    if (firstStart) {
      this.store.on('event', this.onStoreEvent);
      this.store.on('purge', this.onStorePurge);
    }
    if (!wanted.length) this.log('warn', 'Important Web UI waiting for a Tailscale/NetBird IP');
    // Keep checking: a VPN that comes up later (or a failed bind) gets picked up on the next round.
    if (!this.fixedHost || !this.servers.size) {
      this.retryTimer = setTimeout(() => { this.retryTimer = null; this.start().catch(() => {}); }, RETRY_BIND_MS);
      this.retryTimer.unref?.();
    }
    if (!this.servers.size && lastError) throw lastError;
  }

  async listen(host) {
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : 'Server error' });
        else res.destroy();
        if (!error.status) this.log('error', 'Important Web UI request failed', { error: error.message });
      });
    });
    server.requestTimeout = 60_000;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, host, () => { server.off('error', reject); resolve(); });
    });
    return server;
  }

  async stop() {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.store.off('event', this.onStoreEvent);
    this.store.off('purge', this.onStorePurge);
    for (const client of this.clients) client.end();
    this.clients.clear();
    const servers = [...this.servers.values()];
    this.servers.clear();
    this.listening = [];
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(() => resolve()))));
  }

  // Called after ,worker key reset: open live streams belong to logged-out sessions.
  dropSessions() {
    for (const client of this.clients) client.end();
    this.clients.clear();
  }

  // The read-only assistant (src/chatAssistant.js): the chat log of the chosen range goes to
  // Claude, the answer streams back as NDJSON lines { type: 'text', text } … { type: 'done' }.
  // The message the owner is replying to: its text goes to the prompt as the main context. Only
  // for an image, sticker or video with stored media (and a model that can see) one first frame
  // is attached; the chat log itself never carries media.
  async assistantFocus(workerId, jid, focus, { contacts, worker, model }) {
    const id = typeof focus?.id === 'string' ? focus.id.slice(0, 200) : '';
    if (!id) return null;
    const [message] = await this.store.messages(workerId, jid, { limit: 1, matches: (item) => item.id === id });
    if (!message) throw new UserInputError('Pesan yang dibalas tidak ditemukan.');
    const people = createPeople([message], { contacts, isGroup: jid.endsWith('@g.us'), chatName: '', meName: worker?.pushName || worker?.name || 'Saya', meIds: [worker?.phone].filter(Boolean) });
    const result = { message: { who: people.of(message), ts: message.ts, kind: message.kind, text: message.text, note: '' }, images: [] };
    if (!['image', 'sticker', 'video', 'gif'].includes(message.kind) || !message.media?.id) return result;
    const providers = this.assistant.providers || aiProviders;
    try {
      if (!await providers.supportsImages(model)) { result.message.note = '(gambar tidak disertakan: model ini tidak bisa membaca gambar)'; return result; }
      const buffer = await this.store.readMedia(workerId, message.media.id);
      if (!buffer) { result.message.note = '(media tidak tersimpan)'; return result; }
      const { firstFrameJpeg } = await import('./frameImage.js');
      const frame = await firstFrameJpeg(buffer, message.media.mimetype || '');
      result.images = [{ mediaType: 'image/jpeg', base64: frame.toString('base64') }];
      result.message.note = message.kind === 'image' ? '(gambar terlampir)' : '(frame pertama terlampir)';
    } catch (error) {
      this.log('warn', 'Assistant focus media failed', { workerId, error: error.message });
      result.message.note = '(gambar tidak bisa dilampirkan)';
    }
    return result;
  }

  // Dashboard: Ollama connections and which of their models the assistants may use.
  //   GET /api/ai-providers                              the connections, their models, the default
  //   POST /api/ai-providers {name, baseUrl, apiKey}     add one (and read its models)
  //   POST /api/ai-providers/check {baseUrl, apiKey}     test an address before saving (saves nothing)
  //   DELETE /api/ai-providers/<id>
  //   POST /api/ai-providers/<id>/refresh                test the connection and re-read the models
  //   POST /api/ai-providers/<id>/models {name}          add a model by hand
  //   PUT /api/ai-providers/<id>/models {name, enabled}  switch a model on or off
  //   PUT /api/ai-providers/default {model}
  async handleAiProviders(req, res, parts) {
    try {
      const [first, second] = parts;
      if (!first && req.method === 'GET') { json(res, 200, this.ai.view()); return; }
      if (first === 'check' && !second && req.method === 'POST') {
        const body = await readJson(req);
        json(res, 200, await this.ai.check({ baseUrl: body?.baseUrl, apiKey: body?.apiKey }));
        return;
      }
      if (!first && req.method === 'POST') {
        const body = await readJson(req);
        const id = await this.ai.add({ name: body?.name, baseUrl: body?.baseUrl, apiKey: body?.apiKey });
        let warning = '';
        try { await this.ai.refresh(id); } catch (error) { warning = error.message; }
        json(res, 200, { ...this.ai.view(), warning });
        return;
      }
      if (first === 'default' && req.method === 'PUT') {
        await this.ai.setDefault((await readJson(req))?.model);
        json(res, 200, this.ai.view());
        return;
      }
      if (first && !second && req.method === 'DELETE') { await this.ai.remove(first); json(res, 200, this.ai.view()); return; }
      if (first && second === 'refresh' && req.method === 'POST') {
        const count = await this.ai.refresh(first);
        json(res, 200, { ...this.ai.view(), message: `Terhubung. ${count} model ditemukan.` });
        return;
      }
      if (first && second === 'models' && req.method === 'POST') {
        await this.ai.addModel(first, (await readJson(req))?.name);
        json(res, 200, this.ai.view());
        return;
      }
      if (first && second === 'models' && req.method === 'PUT') {
        const body = await readJson(req);
        await this.ai.setModelEnabled(first, String(body?.name || ''), body?.enabled);
        json(res, 200, this.ai.view());
        return;
      }
      json(res, 404, { error: 'Tidak ditemukan' });
    } catch (error) {
      json(res, 400, { error: error.message || 'Gagal.' });
    }
  }

  async answerAssistant(req, res, token, workerId, jid) {
    let body;
    let prompt;
    let model;
    let effort;
    let images = [];
    const refs = {};
    try {
      body = await readJson(req);
      if (body?.model === ASSISTANT_OFF) throw new UserInputError('Asisten AI dimatikan. Pilih model, atau ketik command diawali koma.');
      const question = checkQuestion(body?.question);
      model = modelFor(body?.model);
      effort = effortFor(body?.effort);
      const range = rangeFor(body?.range);
      const now = Date.now();
      const extraJids = extraChatsFor(body?.extraChats, jid);
      const [contacts, chats, workers] = await Promise.all([
        this.store.contacts(workerId),
        this.store.chats(workerId),
        this.workers.list()
      ]);
      const worker = workers.find((item) => String(item.id) === String(workerId));
      const known = new Map(chats.map((item) => [item.jid, item]));
      if (extraJids.some((extra) => !known.has(extra))) throw new UserInputError('Salah satu chat rujukan tidak ditemukan.');
      // Every chat gets an equal share of the size budget; reference numbers run on across chats.
      const share = Math.floor(MAX_TRANSCRIPT / (1 + extraJids.length));
      const read = async (chatJid, fallbackName) => {
        const chat = known.get(chatJid);
        const messages = await this.store.messages(workerId, chatJid, { since: now - range.ms, limit: ASSISTANT_MAX_MESSAGES });
        const used = messages.filter((message) => !message.deletedForMe || message.text);
        const name = chat?.displayName || chat?.phone || fallbackName || chatJid.split('@')[0];
        const people = createPeople(used, {
          contacts,
          isGroup: chatJid.endsWith('@g.us'),
          chatName: name,
          meName: worker?.pushName || worker?.name || 'Saya',
          meIds: [worker?.phone].filter(Boolean)
        });
        const transcript = buildTranscript(used, { people, refs, offset: Object.keys(refs).length, chat: chatJid, maxChars: share });
        return { name, transcript };
      };
      const main = await read(jid);
      const extras = [];
      for (const extra of extraJids) extras.push(await read(extra));
      const chatName = main.name;
      const transcript = main.transcript;
      const focus = await this.assistantFocus(workerId, jid, body?.focus, { contacts, worker, model });
      images = focus?.images || [];
      prompt = buildPrompt({ question, history: body?.history, transcript, chatName, rangeLabel: range.label, now, extras, focus: focus?.message || null });
    } catch (error) {
      json(res, 400, { error: error.message || 'Permintaan tidak valid.' });
      return;
    }
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    let started = false;
    const write = (item) => {
      if (!started) {
        started = true;
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
      }
      res.write(`${JSON.stringify(item)}\n`);
    };
    try {
      // Which message each [#n] of the answer points to, for the links in the page.
      write({ type: 'refs', refs });
      await this.assistant.ask({ session: token, model, effort, prompt, images, signal: controller.signal, onText: (text) => write({ type: 'text', text }) });
      write({ type: 'done' });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (!started) { json(res, error.name === 'UserInputError' ? 429 : 502, { error: error.message }); return; }
      write({ type: 'error', error: error.message });
    }
    if (!res.writableEnded) res.end();
  }

  broadcast(type, payload) {
    if (!this.workers.isImportant(payload.workerId)) return;
    const data = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      if (!this.auth.check(client.token)) { client.end(); this.clients.delete(client); continue; }
      client.write(data);
    }
  }


  broadcastAll(type, payload) {
    const data = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      if (!this.auth.check(client.token)) { client.end(); this.clients.delete(client); continue; }
      client.write(data);
    }
  }

  // The sticker library: every sticker once, plus the ids of each tab. One tab per account that
  // collects stickers (main account first; the "second" worker too, although it has no chat tab),
  // named after the account's WhatsApp name; favorites and packs are shared.
  async stickerLibrary() {
    const { accounts, ...library } = await this.stickers.view();
    const sources = this.workers.stickerAccounts
      ? await this.workers.stickerAccounts()
      : (await this.workers.list()).filter((item) => this.workers.isImportant(item.id));
    return {
      ...library,
      accounts: sources.map((item) => ({
        id: item.id,
        name: item.pushName || item.name || (item.id === 'me' ? 'Saya' : `Worker ${item.id}`),
        ids: accounts[String(item.id)] || []
      }))
    };
  }

  // Changes to stickers, packs and the limit. Every bulk change answers { count }.
  async handleStickerChange(req, pathname, params) {
    const body = async () => await readJson(req, STICKER_BULK_MAX_BODY) || {};
    const idsOf = (value) => {
      if (!Array.isArray(value) || !value.length || !value.every((id) => typeof id === 'string' && isStickerId(id))) throw new Error('Pilihan stiker tidak valid.');
      return value;
    };
    if (pathname === '/api/stickers/bulk' && req.method === 'POST') {
      const { action, ids: rawIds, account = null, pack = null } = await body();
      const ids = idsOf(rawIds);
      const actions = {
        favorite: () => this.stickers.setFavorites(ids, true),
        unfavorite: () => this.stickers.setFavorites(ids, false),
        'pack-add': () => this.stickers.addToPack(String(pack), ids),
        'pack-remove': () => this.stickers.removeFromPack(String(pack), ids),
        block: () => this.stickers.block(ids),
        // account "all" = everywhere, favorites and packs included
        delete: () => {
          if (!/^(?:all|me|\d+)$/.test(String(account ?? ''))) throw new Error('Akun stiker tidak valid.');
          return this.stickers.remove(account === 'all' ? null : account, ids);
        }
      };
      if (!Object.hasOwn(actions, String(action))) throw new Error('Aksi stiker tidak dikenal.');
      return { ok: true, count: await actions[action]() };
    }
    if (pathname === '/api/stickers/limit') {
      // ?preview=N: how many stickers limit N would delete.
      if (req.method === 'GET') return { removes: await this.stickers.countOverLimit(params.get('preview')) };
      if (req.method === 'PUT') return { ok: true, ...(await this.stickers.setLimit((await body()).limit)) };
    }
    if (pathname === '/api/sticker-packs' && req.method === 'POST') {
      const { name, ids = [] } = await body();
      return { ok: true, pack: await this.stickers.createPack(name, ids.length ? idsOf(ids) : []) };
    }
    const [, packId] = pathname.match(/^\/api\/sticker-packs\/([a-f0-9]{12})$/) || [];
    if (packId && req.method === 'PUT') return { ok: true, pack: await this.stickers.renamePack(packId, (await body()).name) };
    if (packId && req.method === 'DELETE') return { ok: true, count: await this.stickers.removePack(packId) };
    return null;
  }

  // Webhook management: every change answers with the fresh list.
  async handleWebhooks(req, res, rest, params) {
    const [, id, action] = rest.match(/^\/([a-f0-9]{12})(?:\/(regenerate|test))?$/) || [];
    const route = `${req.method} ${id ? `:id${action ? `/${action}` : ''}` : rest}`;
    const routes = {
      'GET ': () => this.webhooks.list(),
      'POST ': async () => this.webhooks.create(await readJson(req)),
      'GET /groups': async () => ({ groups: await this.webhooks.groups(params.get('sender') || 'second') }),
      'PUT :id': async () => this.webhooks.update(id, await readJson(req)),
      'DELETE :id': () => this.webhooks.remove(id),
      'POST :id/regenerate': () => this.webhooks.regenerate(id),
      'POST :id/test': async () => { await this.webhooks.test(id); return { ok: true }; }
    };
    if (!Object.hasOwn(routes, route)) { json(res, 404, { error: 'Not found' }); return; }
    try {
      json(res, 200, await routes[route]());
    } catch (error) {
      json(res, error.status || 400, { error: error.message || 'Gagal.' });
    }
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://local');
    const pathname = url.pathname;
    if (req.method === 'GET' && STATIC_FILES[pathname]) {
      const [file, type] = STATIC_FILES[pathname];
      send(res, 200, this.static.get(file), { 'Content-Type': type });
      return;
    }
    if (pathname === '/favicon.ico') { send(res, 200, this.static.get('icon-192.png'), { 'Content-Type': 'image/png' }); return; }
    if (!pathname.startsWith('/api/')) { json(res, 404, { error: 'Not found' }); return; }

    // Writes must come from this page (blocks cross-site form posts on top of SameSite).
    if (req.method !== 'GET') {
      const origin = req.headers.origin;
      // https and the forwarded host too: the page may come through an HTTPS proxy (tailscale serve)
      // for the home-screen app. Cross-site requests are still stopped by the custom header below.
      const hosts = [req.headers.host, req.headers['x-forwarded-host']].filter(Boolean);
      if (origin && !hosts.some((host) => origin === `http://${host}` || origin === `https://${host}`)) { json(res, 403, { error: 'Origin ditolak' }); return; }
      if (req.headers['x-requested-with'] !== 'iw') { json(res, 403, { error: 'Header tidak valid' }); return; }
    }

    const ip = req.socket.remoteAddress || 'unknown';
    if (pathname === '/api/login' && req.method === 'POST') {
      const body = await readJson(req);
      if (!this.auth.hasKey()) { json(res, 409, { error: 'Key belum dibuat. Ketik ,worker key di WhatsApp.' }); return; }
      const result = await this.auth.login(body.key, ip);
      if (result.retryAfter) { json(res, 429, { error: `Terlalu banyak percobaan. Coba lagi ${Math.ceil(result.retryAfter / 60)} menit lagi.` }); return; }
      if (!result.token) { json(res, 401, { error: 'Key salah.' }); return; }
      json(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=${result.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${result.maxAge}` });
      return;
    }

    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!this.auth.check(token)) { json(res, 401, { error: 'Belum login.' }); return; }

    if (pathname === '/api/logout' && req.method === 'POST') {
      await this.auth.logout(token);
      json(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
      return;
    }
    if (pathname === '/api/workers' && req.method === 'GET') {
      json(res, 200, { workers: await this.workers.list() });
      return;
    }
    if (pathname === '/api/worker-services' && req.method === 'GET') {
      json(res, 200, this.workers.services ? await this.workers.services() : { services: [], workers: [] });
      return;
    }
    const serviceMatch = pathname.match(/^\/api\/worker-services\/(\d+)$/);
    if (serviceMatch && req.method === 'DELETE') {
      if (!this.workers.remove) { json(res, 404, { error: 'Tidak tersedia.' }); return; }
      try {
        json(res, 200, { ok: true, ...(await this.workers.remove(Number(serviceMatch[1]))) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return;
    }
    if (serviceMatch && req.method === 'PUT') {
      if (!this.workers.setService) { json(res, 404, { error: 'Tidak tersedia.' }); return; }
      const body = await readJson(req);
      try {
        // { defaultCommands: true|false } toggles the worker's default commands; { service } switches service.
        if (typeof body?.defaultCommands === 'boolean') {
          if (!this.workers.setDefaultCommands) { json(res, 404, { error: 'Tidak tersedia.' }); return; }
          json(res, 200, { ok: true, ...(await this.workers.setDefaultCommands(Number(serviceMatch[1]), body.defaultCommands)) });
          return;
        }
        json(res, 200, { ok: true, ...(await this.workers.setService(Number(serviceMatch[1]), body?.service ?? null)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return;
    }
    if (pathname === '/api/ai-providers' || pathname.startsWith('/api/ai-providers/')) {
      await this.handleAiProviders(req, res, pathname.slice('/api/ai-providers'.length).split('/').filter(Boolean).map(decodeURIComponent));
      return;
    }
    if (pathname === '/api/triggers') {
      if (!this.workers.triggerSettings) { json(res, 404, { error: 'Tidak tersedia.' }); return; }
      try {
        if (req.method === 'GET') { json(res, 200, await this.workers.triggerSettings()); return; }
        if (req.method === 'PUT') {
          const body = await readJson(req);
          json(res, 200, { ok: true, ...(await this.workers.setTriggers(body?.triggers ?? '')) });
          return;
        }
      } catch (error) {
        json(res, 400, { error: error.message });
        return;
      }
    }
    if (pathname === '/api/config') {
      if (!this.config) { json(res, 404, { error: 'Config tidak tersedia.' }); return; }
      if (req.method === 'GET') { json(res, 200, { items: this.config.list() }); return; }
      if (req.method === 'PUT') {
        const body = await readJson(req);
        try {
          const value = await this.config.set(String(body?.key || ''), body?.value);
          json(res, 200, { ok: true, key: body.key, value });
        } catch (error) {
          json(res, 400, { error: error.message || 'Gagal menyimpan config.' });
        }
        return;
      }
      json(res, 405, { error: 'Method tidak didukung' });
      return;
    }
    if (pathname === '/api/status' && req.method === 'GET') {
      if (!this.statusProvider) { json(res, 404, { error: 'Status tidak tersedia.' }); return; }
      json(res, 200, await this.statusProvider.get());
      return;
    }
    if (pathname === '/api/status/action' && req.method === 'POST') {
      if (!this.statusProvider) { json(res, 404, { error: 'Status tidak tersedia.' }); return; }
      const body = await readJson(req);
      try {
        json(res, 200, { ok: true, message: await this.statusProvider.action(String(body.action || '')) });
      } catch (error) {
        json(res, 400, { error: error.message || 'Gagal.' });
      }
      return;
    }
    if (pathname === '/api/backup') {
      if (!this.backup) { json(res, 404, { error: 'Backup tidak tersedia.' }); return; }
      if (!['GET', 'PUT'].includes(req.method)) { json(res, 405, { error: 'Method tidak didukung' }); return; }
      try {
        json(res, 200, req.method === 'GET' ? await this.backup.get() : await this.backup.update(await readJson(req)));
      } catch (error) {
        json(res, error.status || 400, { error: error.message || 'Gagal menyimpan.' });
      }
      return;
    }
    if (pathname === '/api/webhooks' || pathname.startsWith('/api/webhooks/')) {
      if (!this.webhooks) { json(res, 404, { error: 'Webhook tidak tersedia.' }); return; }
      await this.handleWebhooks(req, res, pathname.slice('/api/webhooks'.length), url.searchParams);
      return;
    }
    if (pathname === '/api/control/restart' && req.method === 'POST') {
      if (!this.control) { json(res, 404, { error: 'Kontrol tidak tersedia.' }); return; }
      json(res, 200, { ok: true });
      setTimeout(() => this.control.restart(), 300);
      return;
    }
    if (pathname === '/api/stickers' && req.method === 'GET') {
      if (!this.stickers) { json(res, 404, { error: 'Stiker tidak tersedia.' }); return; }
      json(res, 200, await this.stickerLibrary());
      return;
    }
    if (this.stickers && (/^\/api\/stickers\/(?:bulk|limit)$/.test(pathname) || /^\/api\/sticker-packs(?:\/|$)/.test(pathname))) {
      try {
        const result = await this.handleStickerChange(req, pathname, url.searchParams);
        json(res, result ? 200 : 404, result || { error: 'Not found' });
      } catch (error) {
        json(res, error.status || 400, { error: error.message || 'Gagal.' });
      }
      return;
    }
    // GIF search (KLIPY + GIPHY). Pictures go through this server: the page may only load its own.
    if (pathname === '/api/gifs' && req.method === 'GET') {
      if (!this.gifs) { json(res, 404, { error: 'Cari GIF tidak tersedia.' }); return; }
      try {
        json(res, 200, await this.gifs.search(url.searchParams.get('q'), url.searchParams.get('page')));
      } catch (error) {
        this.log('warn', 'GIF search failed', { error: error.message });
        json(res, 400, { error: error.message });
      }
      return;
    }
    const gifPreview = pathname.match(/^\/api\/gifs\/([kg]-[\w-]{1,64})\/preview$/);
    if (gifPreview && req.method === 'GET' && this.gifs) {
      let media;
      try {
        media = await this.gifs.preview(gifPreview[1]);
      } catch (error) {
        json(res, 502, { error: error.message });
        return;
      }
      if (!media) { json(res, 404, { error: 'GIF tidak ditemukan. Cari lagi.' }); return; }
      send(res, 200, media.buffer, { 'Content-Type': media.mimetype, 'Cache-Control': 'private, max-age=3600' });
      return;
    }
    const stickerRoute = pathname.match(/^\/api\/stickers\/([a-f0-9]{32})(?:\/(audio))?$/);
    if (stickerRoute && this.stickers) {
      const [, id, action] = stickerRoute;
      if (!action && req.method === 'GET') {
        // Content-addressed: the same id is always the same picture.
        const etag = `"${id}"`;
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, max-age=31536000, immutable' });
          res.end();
          return;
        }
        const buffer = await this.stickers.readPicture(id);
        if (!buffer) { json(res, 404, { error: 'Stiker tidak ditemukan.' }); return; }
        send(res, 200, buffer, { 'Content-Type': 'image/webp', ETag: etag, 'Cache-Control': 'private, max-age=31536000, immutable' });
        return;
      }
      // Sound sticker preview in the sticker panel (Ogg Opus, as stored).
      if (action === 'audio' && req.method === 'GET') {
        const item = await this.stickers.read(id);
        if (!item?.audio) { json(res, 404, { error: 'Stiker ini tidak bersuara.' }); return; }
        send(res, 200, item.audio, { 'Content-Type': 'audio/ogg', 'Cache-Control': 'private, max-age=31536000, immutable' });
        return;
      }
      json(res, 405, { error: 'Method tidak didukung' });
      return;
    }
    const savedEntry = pathname.match(/^\/api\/saved\/(\d+)\/entries\/(\d+)$/);
    if (savedEntry && req.method === 'GET' && this.saved?.entryFile) {
      const file = await this.saved.entryFile(savedEntry[1], savedEntry[2]);
      if (!file) { json(res, 404, { error: 'Media tidak ditemukan.' }); return; }
      const safe = file.fileName.replace(/[^\w.-]+/g, '_');
      send(res, 200, file.buffer, {
        'Content-Type': file.mimetype,
        'Content-Disposition': `${url.searchParams.get('download') ? 'attachment' : 'inline'}; filename="${safe}"`
      });
      return;
    }
    if (pathname === '/api/saved' && req.method === 'GET') {
      if (!this.saved) { json(res, 404, { error: 'Media tersimpan tidak tersedia.' }); return; }
      json(res, 200, { items: await this.saved.list() });
      return;
    }
    const savedAction = pathname.match(/^\/api\/saved\/([^/]+)(?:\/(send))?$/);
    if (savedAction && this.saved) {
      const id = decodeURIComponent(savedAction[1]);
      try {
        if (savedAction[2] === 'send' && req.method === 'POST') {
          const title = await this.saved.send(id);
          json(res, 200, { ok: true, title });
          return;
        }
        if (!savedAction[2] && req.method === 'GET' && this.saved.detail) {
          const detail = await this.saved.detail(id);
          if (!detail) { json(res, 404, { error: 'Save tidak ditemukan.' }); return; }
          json(res, 200, detail);
          return;
        }
        if (!savedAction[2] && req.method === 'DELETE') {
          const title = await this.saved.remove(id);
          json(res, 200, { ok: true, title });
          return;
        }
      } catch (error) {
        json(res, 400, { error: error.message || 'Gagal.' });
        return;
      }
      json(res, 405, { error: 'Method tidak didukung' });
      return;
    }
    if (pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      const client = res;
      client.token = token;
      this.clients.add(client);
      const ping = setInterval(() => {
        if (this.auth.check(token)) client.write('event: heartbeat\ndata: {}\n\n');
        else client.end();
      }, 25_000);
      req.on('close', () => { clearInterval(ping); this.clients.delete(client); });
      return;
    }

    const match = pathname.match(/^\/api\/w\/(\d+|me)\/(.+)$/);
    if (!match) { json(res, 404, { error: 'Not found' }); return; }
    const workerId = match[1] === 'me' ? 'me' : Number(match[1]);
    const rest = match[2];
    if (!this.workers.isImportant(workerId)) { json(res, 404, { error: 'Worker tidak memakai service important.' }); return; }

    if (rest === 'avatar' && req.method === 'GET') {
      const buffer = await this.workers.avatar(workerId);
      if (!buffer) { json(res, 404, { error: 'Tidak ada foto' }); return; }
      await sendBinary(req, res, buffer);
      return;
    }
    if (rest === 'chats' && req.method === 'GET') {
      const [chats, contacts] = await Promise.all([this.store.chats(workerId), this.store.contacts(workerId)]);
      json(res, 200, { chats: chats, contacts });
      return;
    }
    const discovery = rest.match(/^chats(?:\/([^/]+))?\/(search|media)$/);
    if (discovery && req.method === 'GET') {
      const jid = discovery[1] ? decodeURIComponent(discovery[1]) : null;
      const gallery = discovery[2] === 'media';
      let range;
      try { range = dateRange(url.searchParams); } catch (error) { json(res, 400, { error: error.message }); return; }
      const query = (url.searchParams.get('q') || '').trim().toLowerCase();
      const kind = url.searchParams.get('kind');
      const direction = url.searchParams.get('direction');
      const status = url.searchParams.get('status');
      const senderQuery = (url.searchParams.get('sender') || '').trim().toLowerCase();
      const senderDigits = senderQuery.replace(/\D/g, '');
      const [chats, contacts] = gallery ? [[], {}] : await Promise.all([this.store.chats(workerId), this.store.contacts(workerId)]);
      const byJid = new Map(chats.map((chat) => [chat.jid, chat]));
      // One specific person: their saved name, WhatsApp name or number (in groups: who wrote it).
      const fromSender = (message) => {
        if (message.fromMe) return false;
        const chat = byJid.get(message.chat);
        const dm = !chat?.isGroup;
        const names = [contacts[message.sender], contacts[message.senderAlt], message.pushName, dm && chat?.displayName];
        if (names.some((name) => String(name || '').toLowerCase().includes(senderQuery))) return true;
        if (senderDigits.length < 3) return false;
        const numbers = [message.sender, message.senderAlt, dm && chat?.phone, dm && message.chat].map((value) => String(value || '').split('@')[0].replace(/\D/g, ''));
        const wanted = senderDigits.replace(/^0/, '62');
        return numbers.some((number) => number && (number.includes(senderDigits) || number.includes(wanted)));
      };
      const matches = (message) => {
        if (gallery && !message.media?.id) return false;
        if (kind === 'visual' ? !['image', 'video', 'gif'].includes(message.kind)
          : kind === 'sound' ? !['audio', 'voice'].includes(message.kind)
            : kind && kind !== message.kind) return false;
        if (direction && Boolean(message.fromMe) !== (direction === 'out')) return false;
        if (status === 'edited' && !message.edited) return false;
        if (status === 'deleted' && !message.deleted) return false;
        if (senderQuery && !fromSender(message)) return false;
        const chat = byJid.get(message.chat);
        return !query || [message.text, message.media?.fileName, message.pushName, chat?.displayName, chat?.phone, message.chat]
          .some((value) => String(value || '').toLowerCase().includes(query));
      };
      const cursor = Number(url.searchParams.get('before'));
      const list = await this.store.messages(workerId, jid, {
        ...range, before: cursor || range.before, beforeId: url.searchParams.get('beforeId'),
        beforeChat: url.searchParams.get('beforeChat'), limit: 41, matches
      });
      json(res, 200, { messages: list.slice(-40).reverse(), hasMore: list.length > 40 });
      return;
    }
    const messages = rest.match(/^chats\/([^/]+)\/messages$/);
    if (messages && req.method === 'GET') {
      let range;
      try { range = dateRange(url.searchParams); } catch (error) { json(res, 400, { error: error.message }); return; }
      const before = Number(url.searchParams.get('before')) || range.before;
      const beforeId = url.searchParams.get('beforeId');
      const anchorId = url.searchParams.get('anchor');
      const anchor = anchorId && Number.isFinite(before) ? { ts: before, id: anchorId } : null;
      const limit = Math.min(200, Math.max(1, Math.trunc(Number(url.searchParams.get('limit'))) || 60));
      const jid = decodeURIComponent(messages[1]);
      // Newer page: the messages right after a cursor, so a jump to an old message can keep reading forward.
      const after = Number(url.searchParams.get('after'));
      if (Number.isFinite(after) && url.searchParams.has('after')) {
        const afterId = url.searchParams.get('afterId') || '';
        const newer = (await this.store.messages(workerId, jid, { since: after, limit: Infinity }))
          .filter((message) => message.ts > after || (message.ts === after && message.id > afterId));
        json(res, 200, { messages: newer.slice(0, limit), hasNewer: newer.length > limit });
        return;
      }
      const [list, chat] = await Promise.all([this.store.messages(workerId, jid, { since: range.since, before: anchor ? before + 1 : before, beforeId, anchor, limit: limit + 1 }), this.store.chat(workerId, jid)]);
      json(res, 200, { messages: list.slice(-limit), chat, hasMore: list.length > limit });
      return;
    }
    // Download one chat with an optional WIB date range.
    const exported = rest.match(/^chats\/([^/]+)\/export$/);
    if (exported && req.method === 'GET') {
      const jid = decodeURIComponent(exported[1]);
      let range;
      try { range = dateRange(url.searchParams); } catch (error) { json(res, 400, { error: error.message }); return; }
      const format = url.searchParams.get('format') || 'txt';
      if (!['txt', 'json'].includes(format)) { json(res, 400, { error: 'Format tidak valid.' }); return; }
      let title;
      let content;
      if (format === 'json') {
        const chat = await this.store.chat(workerId, jid);
        title = chat?.name || chat?.pushName || jid;
        const messages = await this.store.messages(workerId, jid, { ...range, limit: Infinity });
        content = JSON.stringify({ title, jid, messages }, null, 2);
      } else {
        const worker = (await this.workers.list()).find((item) => item.id === workerId);
        ({ title, text: content } = await this.store.exportText(workerId, jid, { ...range, meName: worker?.name || '' }));
      }
      const safe = String(title || 'chat').replace(/[^\p{L}\p{N} _.-]+/gu, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'chat';
      const fallback = safe.replace(/[^A-Za-z0-9_.-]/g, '_');
      const body = Buffer.from(content, 'utf8');
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': format === 'json' ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
        'Content-Length': body.length,
        'Content-Disposition': `attachment; filename="chat-${fallback}.${format}"; filename*=UTF-8''${encodeURIComponent(`chat-${safe}.${format}`)}`
      });
      res.end(body);
      return;
    }
    // Composer "delete for me" mode of this account (stored per account on the server).
    if (rest === 'compose-mode') {
      if (!this.compose?.getDeleteForMe) { json(res, 501, { error: 'Tidak tersedia' }); return; }
      if (req.method === 'GET') { json(res, 200, { deleteForMe: this.compose.getDeleteForMe(workerId) }); return; }
      if (req.method === 'PUT') {
        const body = await readJson(req);
        try {
          json(res, 200, { deleteForMe: await this.compose.setDeleteForMe(workerId, Boolean(body?.deleteForMe)) });
        } catch (error) {
          json(res, 400, { error: error.message });
        }
        return;
      }
    }
    // Composer: send from this account. JSON { text, quotedId } or a raw file upload with
    // X-File-Name / X-Caption / X-Quoted-Id headers.
    const stickerSend = rest.match(/^chats\/([^/]+)\/send-sticker$/);
    if (stickerSend && req.method === 'POST') {
      if (!this.compose?.sendSticker) { json(res, 501, { error: 'Kirim stiker tidak tersedia' }); return; }
      const body = await readJson(req);
      // The account tab it was sent from; from any other tab (all, favorites, a pack) it moves up wherever it is.
      const from = body.from === 'me' ? 'me' : (/^\d+$/.test(String(body.from ?? '')) ? Number(body.from) : null);
      try {
        json(res, 200, await this.compose.sendSticker(workerId, decodeURIComponent(stickerSend[1]), {
          sticker: String(body.sticker || ''),
          from,
          quotedId: body.quotedId ? String(body.quotedId) : null
        }));
      } catch (error) {
        this.log('warn', 'Web sticker send failed', { workerId, error: error.message });
        json(res, 400, { error: error.message || 'Gagal mengirim stiker.' });
      }
      return;
    }
    const revoke = rest.match(/^chats\/([^/]+)\/delete-message$/);
    if (revoke && req.method === 'POST') {
      if (!this.compose?.deleteForEveryone) { json(res, 501, { error: 'Hapus pesan tidak tersedia' }); return; }
      const body = await readJson(req);
      try {
        json(res, 200, await this.compose.deleteForEveryone(workerId, decodeURIComponent(revoke[1]), String(body.id || '')));
      } catch (error) {
        this.log('warn', 'Web delete for everyone failed', { workerId, error: error.message });
        json(res, 400, { error: error.message || 'Gagal menghapus pesan.' });
      }
      return;
    }
    if (rest === 'assistant' && req.method === 'GET') {
      json(res, 200, { models: [...await listAssistantModels(), { id: ASSISTANT_OFF, name: 'Matikan (tanpa AI, hanya command)' }], defaultModel: defaultAssistantModel(), efforts: ASSISTANT_EFFORTS, ranges: Object.keys(ASSISTANT_RANGES), maxExtraChats: ASSISTANT_MAX_EXTRA_CHATS });
      return;
    }
    // A bot command typed in the assistant panel: captured, never sent to a chat (main account only).
    if (rest === 'assistant/command' && req.method === 'POST') {
      if (workerId !== 'me') { json(res, 403, { error: 'Command dari panel hanya untuk akun utama.' }); return; }
      if (!this.compose?.assistantCommand) { json(res, 501, { error: 'Tidak tersedia' }); return; }
      const body = await readJson(req);
      try {
        json(res, 200, await this.compose.assistantCommand(workerId, String(body?.text || '')));
      } catch (error) {
        json(res, error.name === 'UserInputError' ? 400 : 500, { error: error.message || 'Command gagal.' });
      }
      return;
    }
    const assistantRoute = rest.match(/^chats\/([^/]+)\/assistant$/);
    if (assistantRoute && req.method === 'POST') {
      await this.answerAssistant(req, res, token, workerId, decodeURIComponent(assistantRoute[1]));
      return;
    }
    const statsRoute = rest.match(/^chats\/([^/]+)\/stats$/);
    if (statsRoute && req.method === 'GET') {
      try {
        const chatJid = decodeURIComponent(statsRoute[1]);
        const range = rangeFor(url.searchParams.get('range') || '7d');
        const [messages, contacts, chats, workers] = await Promise.all([
          this.store.messages(workerId, chatJid, { since: Date.now() - range.ms, limit: 50_000 }),
          this.store.contacts(workerId),
          this.store.chats(workerId),
          this.workers.list()
        ]);
        const chat = chats.find((item) => item.jid === chatJid);
        const worker = workers.find((item) => String(item.id) === String(workerId));
        const people = createPeople(messages, {
          contacts,
          isGroup: chatJid.endsWith('@g.us'),
          chatName: chat?.displayName || chat?.phone || '',
          meName: worker?.pushName || worker?.name || 'Saya',
          meIds: [worker?.phone].filter(Boolean)
        });
        json(res, 200, { range: range.key, ...computeChatStats(messages, { people }) });
      } catch (error) {
        json(res, 400, { error: error.message || 'Gagal menghitung statistik.' });
      }
      return;
    }
    const mediaDelete = rest.match(/^chats\/([^/]+)\/delete-media$/);
    if (mediaDelete && req.method === 'POST') {
      const body = await readJson(req);
      const removed = await this.store.removeMedia(workerId, decodeURIComponent(mediaDelete[1]), String(body?.id || ''));
      if (!removed) { json(res, 404, { error: 'Media tidak ditemukan di arsip.' }); return; }
      json(res, 200, { ok: true });
      return;
    }
    const allMediaDelete = rest.match(/^chats\/([^/]+)\/delete-all-media$/);
    if (allMediaDelete && req.method === 'POST') {
      const count = await this.store.removeAllMedia(workerId, decodeURIComponent(allMediaDelete[1]));
      json(res, 200, { ok: true, count });
      return;
    }
    const gifSend = rest.match(/^chats\/([^/]+)\/send-gif$/);
    if (gifSend && req.method === 'POST') {
      if (!this.compose?.sendGif) { json(res, 501, { error: 'Kirim GIF tidak tersedia' }); return; }
      const body = await readJson(req);
      try {
        json(res, 200, await this.compose.sendGif(workerId, decodeURIComponent(gifSend[1]), {
          id: String(body.id || ''),
          as: body.as === 'gif' ? 'gif' : 'sticker',
          quotedId: body.quotedId ? String(body.quotedId) : null
        }));
      } catch (error) {
        this.log('warn', 'Web GIF send failed', { workerId, error: error.message });
        json(res, 400, { error: error.message || 'Gagal mengirim GIF.' });
      }
      return;
    }
    const compose = rest.match(/^chats\/([^/]+)\/(send|send-media)$/);
    if (compose && req.method === 'POST') {
      if (!this.compose) { json(res, 501, { error: 'Composer tidak tersedia' }); return; }
      const jid = decodeURIComponent(compose[1]);
      let payload;
      if (compose[2] === 'send') {
        const body = await readJson(req);
        payload = { text: String(body.text || ''), quotedId: body.quotedId ? String(body.quotedId) : null };
      } else {
        const header = (name) => { try { return decodeURIComponent(String(req.headers[name] || '')); } catch { return ''; } };
        const buffer = await readRaw(req, UPLOAD_MAX_BODY);
        payload = {
          text: header('x-caption'),
          quotedId: header('x-quoted-id') || null,
          upload: { buffer, mimetype: String(req.headers['content-type'] || '').split(';')[0].trim(), fileName: header('x-file-name') }
        };
      }
      try {
        json(res, 200, await this.compose.send(workerId, jid, payload));
      } catch (error) {
        this.log('warn', 'Web compose failed', { workerId, error: error.message });
        json(res, 400, { error: error.message || 'Gagal mengirim.' });
      }
      return;
    }
    // Turn recording of one chat on or off.
    const logging = rest.match(/^chats\/([^/]+)\/logging$/);
    if (logging && req.method === 'PUT') {
      const body = await readJson(req);
      const chat = await this.store.setLogging(workerId, decodeURIComponent(logging[1]), Boolean(body.enabled));
      json(res, 200, { ok: true, logging: !chat.paused });
      return;
    }
    // Keep or skip the media files of one chat.
    const mediaSaving = rest.match(/^chats\/([^/]+)\/media-saving$/);
    if (mediaSaving && req.method === 'PUT') {
      const body = await readJson(req);
      const chat = await this.store.setMediaSaving(workerId, decodeURIComponent(mediaSaving[1]), Boolean(body.enabled));
      json(res, 200, { ok: true, mediaSaving: !chat.mediaOff });
      return;
    }
    // Move one chat to or out of the Web UI archive.
    const archive = rest.match(/^chats\/([^/]+)\/archive$/);
    if (archive && req.method === 'PUT') {
      const body = await readJson(req);
      const chat = await this.store.setArchived(workerId, decodeURIComponent(archive[1]), Boolean(body.archived));
      if (!chat) { json(res, 404, { error: 'Chat tidak ditemukan.' }); return; }
      json(res, 200, { ok: true, archived: Boolean(chat.archived) });
      return;
    }
    const media = rest.match(/^media\/([A-Za-z0-9_-]+)$/);
    if (media && req.method === 'GET') {
      const buffer = await this.store.readMedia(workerId, media[1]);
      if (!buffer) { json(res, 404, { error: 'Media tidak ada' }); return; }
      await sendBinary(req, res, buffer, { fileName: url.searchParams.get('name') || '', download: url.searchParams.get('download') === '1' });
      return;
    }
    // /sticker/<stickerMediaId>[?audio=<audioMediaId>] -> mp4 (with sound), gif (animated) or png.
    const sticker = rest.match(/^sticker\/([A-Za-z0-9_-]+)$/);
    if (sticker && req.method === 'GET') {
      if (!this.exportSticker) { json(res, 501, { error: 'Konversi stiker tidak tersedia' }); return; }
      const image = await this.store.readMedia(workerId, sticker[1]);
      if (!image) { json(res, 404, { error: 'Stiker tidak ada' }); return; }
      const audioId = url.searchParams.get('audio');
      const audio = audioId ? await this.store.readMedia(workerId, audioId) : null;
      const result = await this.exportSticker(image, audio);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': result.mimetype,
        'Content-Length': result.buffer.length,
        'Content-Disposition': `attachment; filename="sticker-${sticker[1].slice(-8)}.${result.ext}"`
      });
      res.end(result.buffer);
      return;
    }
    // Block a sticker seen in this chat: same list as the sticker tab's "Blokir".
    const blockSticker = rest.match(/^sticker\/([A-Za-z0-9_-]+)\/block$/);
    if (blockSticker && req.method === 'POST') {
      if (!this.stickers?.blockMedia) { json(res, 501, { error: 'Blokir stiker tidak tersedia' }); return; }
      const image = await this.store.readMedia(workerId, blockSticker[1]);
      if (!image) { json(res, 404, { error: 'Stiker tidak ada' }); return; }
      const body = await readJson(req).catch(() => ({})) || {};
      const audioId = typeof body.audio === 'string' && /^[A-Za-z0-9_-]+$/.test(body.audio) ? body.audio : null;
      const audio = audioId ? await this.store.readMedia(workerId, audioId) : null;
      json(res, 200, { ok: true, count: await this.stickers.blockMedia(image, audio) });
      return;
    }
    const avatar = rest.match(/^avatar\/([a-f0-9]{40})$/);
    if (avatar && req.method === 'GET') {
      const buffer = await this.store.readAvatar(workerId, avatar[1]);
      if (!buffer) { json(res, 404, { error: 'Tidak ada foto' }); return; }
      await sendBinary(req, res, buffer);
      return;
    }
    if (rest === 'data' && req.method === 'DELETE') {
      await this.store.purgeAll(workerId);
      json(res, 200, { ok: true });
      return;
    }
    if (rest === 'settings' && req.method === 'GET') {
      const breakdown = await this.store.usageDetails(workerId);
      const usage = breakdown.messages + breakdown.media + breakdown.avatars + breakdown.other;
      json(res, 200, { retention7d: this.workers.retention(workerId), usage, breakdown });
      return;
    }
    if (rest === 'retention' && req.method === 'PUT') {
      // Stored per worker; the main account has nowhere to keep it, so it must not purge either.
      if (workerId === 'me') { json(res, 400, { error: 'Auto-hapus hanya tersedia untuk worker.' }); return; }
      const body = await readJson(req);
      await this.workers.setRetention(workerId, Boolean(body.enabled));
      if (body.enabled) await this.store.purgeOlderThan(workerId, 7);
      json(res, 200, { ok: true, retention7d: Boolean(body.enabled) });
      return;
    }
    json(res, 404, { error: 'Not found' });
  }
}
