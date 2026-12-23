import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { jidNormalizedUser } from 'baileys';
import { ChatDirectory, ViewOnceCache } from './chatDirectory.js';
import { LINKS_FILE, NOTES_FILE, ROOT_DIR } from './config.js';
import { PendingConfirmStore } from './confirm.js';
import { logger } from './logger.js';
import { sameJid } from './phone.js';
import { ReactionActionStore } from './reactionActions.js';
import { SoundStickerAudioCache } from './soundSticker.js';
import { LocalArchive } from './storage.js';

// Process-wide runtime shared by every command handler: the owner account's state, the worker
// scope that swaps in a worker's own state while its message is handled, and the Web UI command
// context.

export const workerScope = new AsyncLocalStorage();

// Set while a command typed in the Web UI composer runs: see src/webCompose.js.
export const webContext = new AsyncLocalStorage();

export function createSoundStickerCache(dataDir) {
  return new SoundStickerAudioCache({
    file: path.join(dataDir, 'sound-sticker-cache.json'),
    onError: (error) => logger.warn('Sound sticker cache unavailable', { error: error.message })
  });
}

export const ownerState = {
  sock: null,
  connected: false,
  groups: new Map(),
  contactNames: new Map(),
  setupNotices: new Set(),
  localArchive: new LocalArchive(),
  statusInbox: null,
  errorReporter: null,
  sessionPrompts: new Map(),
  tools: null,
  chatDirectory: new ChatDirectory(),
  viewOnceCache: new ViewOnceCache(),
  soundStickerCache: createSoundStickerCache(path.join(ROOT_DIR, 'data')),
  forwardedViewOnceReactions: new Set(),
  scheduler: null,
  reminderScheduler: null,
  pdfSessions: null,
  toVideoSessions: null,
  stimpaSessions: null,
  qrSessions: null,
  restoreSessions: null,
  saveRecorder: null,
  taskRecorder: null,
  backupScheduler: null,
  confirmStore: new PendingConfirmStore(),
  reactionActions: new ReactionActionStore(),
  runtimeConfig: null,
  changedMessages: null,
  statusSave: null,
  commandAccess: null,
  botState: null,
  anticall: null,
  typing: null,
  rejectedCallIds: new Set(),
  ignoredOwnMessageIds: new Set(),
  reconnecting: false,
  notesFile: NOTES_FILE,
  linksFile: LINKS_FILE,
  promptKeysFile: path.join(ROOT_DIR, 'data', 'prompt-keys.json'),
  workerStore: null,
  important: null,
  webhook: null,
  webhookConfig: null,
  workerHelpGif: null
};

// While a worker message is handled, state.<key> reads the worker's own value
// (socket, sessions, data files) when the worker scope defines that key.
export const state = new Proxy(ownerState, {
  get(target, key) {
    const scope = workerScope.getStore();
    if (scope && key in scope.state) return scope.state[key];
    return target[key];
  },
  set(target, key, value) {
    const scope = workerScope.getStore();
    if (scope && key in scope.state) scope.state[key] = value;
    else target[key] = value;
    return true;
  }
});

export function ownUserJid() {
  const raw = state.sock?.user?.id || state.sock?.authState?.creds?.me?.id || '';
  return raw ? jidNormalizedUser(raw) : 'me';
}

export function isBotEnabled() {
  return state.botState?.isEnabled?.() !== false;
}

// Grup sistem/terkonfigurasi (tujuan logs/errors/changedmsg/saved/backup) — jangan masukkan ke
// tab 'me'.
export function isSystemGroupJid(jid) {
  if (!jid || !jid.endsWith('@g.us')) return false;
  for (const key of ['dest.errors', 'dest.logs', 'dest.changedmsg', 'dest.saved', 'dest.backup']) {
    let dest;
    try { dest = state.runtimeConfig?.get?.(key); } catch { dest = null; }
    const dj = typeof dest === 'string' ? dest : dest?.jid;
    if (dj && (sameJid(dj, jid) || dj === jid)) return true;
  }
  return false;
}

export const workerRuntimes = new Map();

export function runAsOwner(fn) {
  return workerScope.exit(fn);
}

// Starts or stops the schedulers to match the bot's on/off state.
export function applyBotRuntimeState() {
  if (!isBotEnabled()) {
    state.scheduler?.stop();
    state.reminderScheduler?.stop();
    state.backupScheduler?.stop();
    return;
  }
  if (state.sock) {
    state.scheduler?.start();
    state.reminderScheduler?.start();
  }
  state.backupScheduler?.start();
}

// The connected worker with the "second" service (lowest id), if any.
export function secondRuntime() {
  const workers = (ownerState.workerStore?.list() || [])
    .filter((worker) => worker.service === 'second' && worker.status !== 'logged_out')
    .sort((a, b) => a.id - b.id);
  for (const worker of workers) {
    const runtime = workerRuntimes.get(worker.id);
    if (runtime?.scope?.state?.connected && runtime.scope.state.sock) return runtime;
  }
  return null;
}
