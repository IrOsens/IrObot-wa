import { UserInputError } from './errors.js';
import fs from 'node:fs/promises';
import { COMMAND_ACCESS_FILE } from './config.js';
import { displayPhoneFromJid, normalizePhoneToJid, sameJid, tryNormalizeJid } from './phone.js';
import { atomicJson, quarantineCorrupt } from './storage.js';

export const PUBLIC_COMMANDS = new Set(['help', 'stext', 's', 'sb', 'm', 'smeme', 'rs', 'resend', 'qr', 'tovideo', 'stimpa', 'dl', 'yt', 'ig', 'tt', 'jadibot', 'game', 'kbbi', 'waifu', 'jokes']);
export const ADMIN_RESTRICTED_COMMANDS = new Set([
  'allow',
  'admin',
  'anticall',
  'pause',
  'resume',
  'worker',
  'cinta',
  'changedmsg',
  'config',
  'webhook',
  'setup',
  'typing',
  'backup',
  'restore',
  'clear',
  'update',
  'pull',
  'restartbot',
  'services'
]);

const DEFAULT_ACCESS = {
  all: false,
  chats: {},
  admins: [],
  nextAdminId: 1,
  nsfwChats: {},
  aiChats: {}
};

export class CommandAccessStore {
  constructor(filePath = COMMAND_ACCESS_FILE) {
    this.filePath = filePath;
    this.data = structuredClone(DEFAULT_ACCESS);
  }

  async load() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      this.data = normalizeAccess(parsed);
    } catch (error) {
      if (error instanceof SyntaxError) await quarantineCorrupt(this.filePath);
      this.data = structuredClone(DEFAULT_ACCESS);
      await this.save();
    }
    return this.data;
  }

  canUse(commandName, jid) {
    const command = String(commandName || '').toLowerCase();
    if (!this.isOpen(jid)) return false;
    if (PUBLIC_COMMANDS.has(command)) return true;
    return false;
  }

  canUseAs(commandName, jid, actorJid, { owner = false } = {}) {
    if (owner) return true;
    const command = String(commandName || '').toLowerCase();
    if (!this.isOpen(jid)) return false;
    if (this.isAdmin(actorJid) && !ADMIN_RESTRICTED_COMMANDS.has(command)) return true;
    // ,ai is open to everyone only in the chats where an admin switched it on.
    if (command === 'ai' && this.isAiChat(jid)) return true;
    return PUBLIC_COMMANDS.has(command);
  }

  isOpen(jid) {
    if (this.data.all) return true;
    return Boolean(jid && this.data.chats?.[jid]);
  }

  isHere(jid) {
    return Boolean(jid && this.data.chats?.[jid]);
  }

  isAdmin(actorJid) {
    return Boolean(findAdmin(this.data.admins, actorJid));
  }

  isAiChat(jid) {
    return Boolean(jid && this.data.aiChats?.[jid]);
  }

  aiChatList() {
    return Object.keys(this.data.aiChats || {});
  }

  async setAiChat(jid, enabled) {
    if (!jid) throw new UserInputError('Chat target tidak valid.');
    this.data.aiChats ||= {};
    if (enabled) this.data.aiChats[jid] = true;
    else delete this.data.aiChats[jid];
    await this.save();
  }

  // Chats where ,waifu -nsfw is allowed; keys come from nsfwKeys in commands/fun.js.
  isNsfwOpen(keys) {
    return keys.some((key) => this.data.nsfwChats?.[key] === true);
  }

  async setNsfw(keys, enabled) {
    for (const key of keys) {
      if (enabled) this.data.nsfwChats[key] = true;
      else delete this.data.nsfwChats[key];
    }
    await this.save();
  }

  async setHere(jid, enabled) {
    if (!jid) throw new UserInputError('Chat target tidak valid.');
    if (enabled) this.data.chats[jid] = true;
    else delete this.data.chats[jid];
    await this.save();
    return this.snapshot();
  }

  async setAll(enabled) {
    this.data.all = Boolean(enabled);
    if (!enabled) this.data.chats = {};
    await this.save();
    return this.snapshot();
  }

  snapshot() {
    return {
      all: Boolean(this.data.all),
      chats: { ...this.data.chats },
      chatCount: Object.keys(this.data.chats || {}).length,
      admins: this.listAdmins(),
      adminCount: this.data.admins.length
    };
  }

  listAdmins() {
    return this.data.admins.map((admin) => ({ ...admin }));
  }

  async addAdmin(input) {
    const jid = normalizePhoneToJid(input);
    const existing = findAdmin(this.data.admins, jid);
    if (existing) throw new UserInputError(`Admin ${existing.title} sudah tersimpan sebagai #${existing.id}.`);
    const item = {
      id: this.data.nextAdminId++,
      title: displayPhoneFromJid(jid),
      jid,
      createdAt: new Date().toISOString()
    };
    this.data.admins.push(item);
    renumberAdmins(this.data);
    await this.save();
    return { ...item };
  }

  async deleteAdmin(query) {
    const item = findAdmin(this.data.admins, query);
    if (!item) throw new UserInputError(`Admin "${query}" tidak ditemukan.`);
    this.data.admins = this.data.admins.filter((admin) => admin.id !== item.id);
    renumberAdmins(this.data);
    await this.save();
    return { ...item };
  }

  async save() {
    await atomicJson(this.filePath, normalizeAccess(this.data));
  }
}

export function parseAllowArgs(args) {
  const [scopeRaw, enabledRaw] = args;
  const scope = String(scopeRaw || '').toLowerCase();
  if (!['here', 'all'].includes(scope)) throw new UserInputError('Format: ,allow here|all on|off');
  const enabledText = String(enabledRaw || '').toLowerCase();
  if (!['on', 'off', 'true', 'false'].includes(enabledText)) throw new UserInputError('Format: ,allow here|all on|off');
  return {
    scope,
    enabled: ['on', 'true'].includes(enabledText)
  };
}

function normalizeAccess(value) {
  const enabledOnly = (map) => (map && typeof map === 'object' && !Array.isArray(map)
    ? Object.fromEntries(Object.entries(map).filter(([jid, enabled]) => jid && enabled === true))
    : {});
  const chats = enabledOnly(value?.chats);
  const admins = [];
  const seen = new Set();
  if (Array.isArray(value?.admins)) {
    for (const raw of value.admins) {
      const jid = tryNormalizeJid(raw?.jid) || (typeof raw === 'string' ? tryNormalizeJid(raw) : null);
      if (!jid || seen.has(jid)) continue;
      seen.add(jid);
      admins.push({
        id: Number.isInteger(raw?.id) && raw.id > 0 ? raw.id : admins.length + 1,
        title: String(raw?.title || displayPhoneFromJid(jid)).trim() || displayPhoneFromJid(jid),
        jid,
        createdAt: raw?.createdAt || null,
        updatedAt: raw?.updatedAt || null
      });
    }
  }
  admins.sort((a, b) => a.id - b.id);
  const normalized = {
    all: value?.all === true,
    chats,
    admins,
    nextAdminId: Number.isInteger(value?.nextAdminId) && value.nextAdminId > 0 ? value.nextAdminId : admins.length + 1,
    nsfwChats: enabledOnly(value?.nsfwChats),
    aiChats: enabledOnly(value?.aiChats)
  };
  renumberAdmins(normalized);
  return normalized;
}

function findAdmin(admins, query) {
  const text = String(query || '').trim();
  if (!text) return null;
  const id = Number(text);
  if (/^\d{1,6}$/.test(text) && Number.isInteger(id)) return admins.find((admin) => admin.id === id) || null;
  const jid = normalizeAdminQuery(text);
  if (!jid) return null;
  return admins.find((admin) => sameJid(admin.jid, jid)) || null;
}

function normalizeAdminQuery(query) {
  return tryNormalizeJid(query) || (() => {
    try {
      return normalizePhoneToJid(query);
    } catch {
      return null;
    }
  })();
}

function renumberAdmins(data) {
  data.admins = [...(data.admins || [])].map((admin, index) => ({
    ...admin,
    id: index + 1
  }));
  data.nextAdminId = data.admins.length + 1;
}
