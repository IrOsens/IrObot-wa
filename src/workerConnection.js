import { makeSignalRepository } from './deviceSentSecret.js';
import pino from 'pino';
import makeWASocket, { DisconnectReason, fetchLatestBaileysVersion, fetchLatestWaWebVersion, useMultiFileAuthState } from 'baileys';

const VERSION_TTL_MS = 6 * 60 * 60 * 1000;
let cachedVersion = null;
let cachedAt = 0;

// WhatsApp rejects an outdated client version with "Connection Failure" (405), so the version comes
// from web.whatsapp.com itself (Baileys' own list lags behind) and is refreshed every few hours.
export async function waWebVersion() {
  if (cachedVersion && Date.now() - cachedAt < VERSION_TTL_MS) return cachedVersion;
  let result = await fetchLatestWaWebVersion().catch(() => null);
  if (!result?.isLatest) result = await fetchLatestBaileysVersion().catch(() => result);
  if (result?.version) {
    cachedVersion = result.version;
    cachedAt = Date.now();
  }
  return cachedVersion || result?.version;
}

const baileysVersion = waWebVersion;

// After a reconnect the server announces pending items (offline_preview) and sends them in batches.
// Baileys asks for one batch of 100 and never for the next one; with more than 100 pending items the
// server then waits forever and holds back every new message until the next reconnect. Here the next
// batch is requested whenever the server goes quiet before saying the backlog is done (ib > offline).
const OFFLINE_BATCH_SIZE = 100;
const OFFLINE_BATCH_IDLE_MS = 2500;
const OFFLINE_BATCH_MAX_REQUESTS = 200;

export function watchOfflineBatches(sock, { idleMs = OFFLINE_BATCH_IDLE_MS, log = null } = {}) {
  let pending = false;
  let requests = 0;
  let timer = null;
  const stop = () => { pending = false; clearTimeout(timer); };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!pending) return;
      if (requests >= OFFLINE_BATCH_MAX_REQUESTS) { stop(); return; }
      requests += 1;
      log?.info('Requesting next offline batch', { request: requests }).catch?.(() => {});
      try {
        await sock.sendNode({ tag: 'ib', attrs: {}, content: [{ tag: 'offline_batch', attrs: { count: String(OFFLINE_BATCH_SIZE) } }] });
      } catch (error) {
        log?.warn('Offline batch request failed', { error: error?.message }).catch?.(() => {});
      }
      arm();
    }, idleMs);
  };
  sock.ws.on('frame', (node) => {
    const children = Array.isArray(node?.content) ? node.content : [];
    if (node?.tag === 'ib') {
      if (children.some((child) => child.tag === 'offline_preview')) { pending = true; requests = 0; arm(); return; }
      if (children.some((child) => child.tag === 'offline')) {
        if (pending) log?.info('Offline backlog done', { extraBatches: requests }).catch?.(() => {});
        stop();
        return;
      }
    }
    if (pending && node?.attrs?.offline !== undefined) arm();
  });
  sock.ev.on('connection.update', ({ connection }) => { if (connection === 'close') stop(); });
  return { get pending() { return pending; }, get requests() { return requests; } };
}

// One WhatsApp connection for a worker (or a pairing attempt) with automatic reconnect.
export class WorkerConnection {
  constructor({ authDir, logger, label, handlers = {} }) {
    this.authDir = authDir;
    this.logger = logger;
    this.label = label;
    this.handlers = handlers;
    this.sock = null;
    this.connected = false;
    this.stopped = false;
    this.reconnectTimer = null;
  }

  async start() {
    if (this.stopped) return;
    const { state: authState, saveCreds } = await useMultiFileAuthState(this.authDir);
    const sock = makeWASocket({
      auth: authState,
      makeSignalRepository,
      version: await baileysVersion(),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      logger: pino({ level: 'silent' }),
      browser: ['My device', 'Chrome', '1.0.0']
    });
    this.sock = sock;
    watchOfflineBatches(sock, {
      log: {
        info: (message, meta) => this.logger.info(message, { worker: this.label, ...meta }),
        warn: (message, meta) => this.logger.warn(message, { worker: this.label, ...meta })
      }
    });

    let inputQueue = Promise.resolve();
    const enqueue = (handler, value) => {
      if (!handler) return;
      inputQueue = inputQueue
        .then(() => handler(value))
        .catch((error) => this.logger.error('Worker handler failed', { worker: this.label, error: error.message }));
    };

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('messages.upsert', (event) => {
      // Game answers are timed, so they are judged before waiting behind a slow command.
      try { this.handlers.onMessagesArrived?.(event); } catch (error) { this.logger.error('Worker handler failed', { worker: this.label, error: error.message }); }
      enqueue(this.handlers.onMessages, event);
    });
    sock.ev.on('messages.reaction', (updates) => enqueue(this.handlers.onReactions, updates));
    if (this.handlers.onContacts) {
      const onContacts = (contacts) => { try { this.handlers.onContacts(contacts); } catch { /* names are best-effort */ } };
      sock.ev.on('contacts.upsert', onContacts);
      sock.ev.on('contacts.update', onContacts);
      sock.ev.on('messaging-history.set', ({ contacts }) => { if (contacts?.length) onContacts(contacts); });
    }
    sock.ev.on('connection.update', (update) => this.onConnectionUpdate(sock, update));
  }

  async onConnectionUpdate(sock, update) {
    if (sock !== this.sock) return;
    const { connection, lastDisconnect, qr } = update;
    try {
      if (qr && this.handlers.onQr) await this.handlers.onQr(qr, sock);
      if (connection === 'open') {
        this.connected = true;
        await this.logger.info('Worker connected', { worker: this.label });
        if (this.handlers.onOpen) await this.handlers.onOpen(sock);
      }
      if (connection === 'close') {
        this.connected = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        if (statusCode === DisconnectReason.loggedOut) {
          this.stopped = true;
          await this.logger.warn('Worker logged out', { worker: this.label });
          if (this.handlers.onLoggedOut) await this.handlers.onLoggedOut();
          return;
        }
        if (this.handlers.onClose) await this.handlers.onClose();
        if (this.stopped) return;
        // restartRequired comes right after a QR scan, so reconnect immediately in that case.
        const delayMs = statusCode === DisconnectReason.restartRequired ? 0 : 3000;
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.start().catch((error) => this.logger.error('Worker reconnect failed', { worker: this.label, error: error.message }));
        }, delayMs);
      }
    } catch (error) {
      await this.logger.error('Worker connection handler failed', { worker: this.label, error: error.message });
    }
  }

  isRegistered() {
    return Boolean(this.sock?.authState?.creds?.me?.id);
  }

  stop() {
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.sock?.end?.(undefined);
  }

  async logout() {
    this.stopped = true;
    try {
      await this.sock?.logout?.();
    } catch (error) {
      await this.logger.warn('Worker logout failed', { worker: this.label, error: error.message });
    }
    this.stop();
  }
}
