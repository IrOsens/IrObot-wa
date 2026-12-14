import fs from 'node:fs/promises';
import { BOT_STATE_FILE } from './config.js';
import { atomicJson, quarantineCorrupt } from './storage.js';
import { normalizeNotifyMode, parseTriggers } from './notifications.js';

const DEFAULT_STATE = {
  enabled: true,
  updatedAt: null,
  webDeleteForMe: false,
  webNotifyMode: 'all',
  notifyTriggers: []
};

export class BotStateStore {
  constructor(filePath = BOT_STATE_FILE) {
    this.filePath = filePath;
    this.data = { ...DEFAULT_STATE };
  }

  async load() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      this.data = normalizeState(parsed);
    } catch (error) {
      if (error instanceof SyntaxError) await quarantineCorrupt(this.filePath);
      this.data = { ...DEFAULT_STATE };
      await this.save();
    }
    return this.snapshot();
  }

  isEnabled() {
    return this.data.enabled !== false;
  }

  async setEnabled(enabled) {
    this.data.enabled = Boolean(enabled);
    this.data.updatedAt = new Date().toISOString();
    await this.save();
    return this.snapshot();
  }

  // Web UI composer mode of the main account: everything sent from the web is deleted for me.
  webDeleteForMe() {
    return this.data.webDeleteForMe === true;
  }

  async setWebDeleteForMe(enabled) {
    this.data.webDeleteForMe = Boolean(enabled);
    await this.save();
    return this.webDeleteForMe();
  }

  // Web UI notifications of the main account (on for every message by default), and the
  // trigger words shared by all accounts.
  webNotifyMode() {
    return normalizeNotifyMode(this.data.webNotifyMode, 'all');
  }

  async setWebNotifyMode(mode) {
    this.data.webNotifyMode = normalizeNotifyMode(mode, 'all');
    await this.save();
    return this.webNotifyMode();
  }

  notifyTriggers() {
    return [...(this.data.notifyTriggers || [])];
  }

  async setNotifyTriggers(input) {
    this.data.notifyTriggers = parseTriggers(input);
    await this.save();
    return this.notifyTriggers();
  }

  snapshot() {
    return {
      enabled: this.isEnabled(),
      updatedAt: this.data.updatedAt || null
    };
  }

  async save() {
    await atomicJson(this.filePath, normalizeState(this.data));
  }
}

function normalizeState(value) {
  return {
    enabled: value?.enabled !== false,
    updatedAt: value?.updatedAt || null,
    webDeleteForMe: value?.webDeleteForMe === true,
    webNotifyMode: normalizeNotifyMode(value?.webNotifyMode, 'all'),
    notifyTriggers: safeTriggers(value?.notifyTriggers)
  };
}

function safeTriggers(value) {
  try {
    return parseTriggers(Array.isArray(value) ? value : []);
  } catch {
    return [];
  }
}
