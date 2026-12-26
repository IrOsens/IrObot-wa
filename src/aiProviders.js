// AI model providers for the assistants (Web UI panel and the ,ai command).
//
// Claude models run through the Claude Code CLI (src/chatAssistant.js). Besides them the owner can
// connect Ollama servers (configured on the dashboard): their models show up in the same model
// list. Connections live in data/ai-providers.json.
//
// Model ids: "haiku" / "claude:haiku" for Claude, "ollama:<connection>:<model>" for Ollama (the
// model name may itself contain ":" as in "llava:13b").
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { UserInputError } from './errors.js';
import { atomicJson } from './storage.js';

export const CLAUDE_MODELS = [
  { id: 'haiku', name: 'Claude Haiku 5.5 (paling ringan)' },
  { id: 'sonnet', name: 'Claude Sonnet 5.5' },
  { id: 'opus', name: 'Claude Opus 5.5' },
  { id: 'fable', name: 'Claude Fable 5.2' }
];
export const AI_PROVIDERS_FILE = path.join(DATA_DIR, 'ai-providers.json');
export const DEFAULT_MODEL = 'haiku';
const MAX_CONNECTIONS = 10;
const MAX_MODELS = 200;
const REQUEST_TIMEOUT_MS = 15_000;
const CHECK_TIMEOUT_MS = 6_000;
const VISION_FAMILIES = ['clip', 'mllama'];

export function parseOllamaModelId(id) {
  const match = /^ollama:([^:]+):(.+)$/.exec(String(id || ''));
  return match ? { connection: match[1], model: match[2] } : null;
}

export const ollamaModelId = (connection, model) => `ollama:${connection}:${model}`;

export function normalizeBaseUrl(value) {
  let text = String(value ?? '').trim();
  if (!text) throw new UserInputError('Alamat Ollama wajib diisi, contoh http://192.168.1.10:11434');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && !/^https?:\/\//i.test(text)) throw new UserInputError('Alamat Ollama harus http:// atau https://.');
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
  let url;
  try { url = new URL(text); } catch { throw new UserInputError('Alamat Ollama tidak valid.'); }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new UserInputError('Alamat Ollama harus http:// atau https://.');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

const cleanName = (value, max = 60) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function emptyData() {
  return { connections: [], defaultModel: DEFAULT_MODEL };
}

function normalizeData(raw) {
  const data = emptyData();
  if (!raw || typeof raw !== 'object') return data;
  for (const item of Array.isArray(raw.connections) ? raw.connections.slice(0, MAX_CONNECTIONS) : []) {
    if (!item || typeof item.id !== 'string' || !/^[a-z0-9_-]{1,24}$/i.test(item.id)) continue;
    let baseUrl;
    try { baseUrl = normalizeBaseUrl(item.baseUrl); } catch { continue; }
    const seen = new Set();
    const models = [];
    for (const model of Array.isArray(item.models) ? item.models : []) {
      const name = cleanName(model?.name, 120);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      models.push({ name, enabled: model.enabled !== false, ...(typeof model.vision === 'boolean' ? { vision: model.vision } : {}) });
    }
    data.connections.push({ id: item.id, name: cleanName(item.name) || item.id, baseUrl, apiKey: String(item.apiKey || ''), models: models.slice(0, MAX_MODELS) });
  }
  if (typeof raw.defaultModel === 'string' && raw.defaultModel) data.defaultModel = raw.defaultModel;
  return data;
}

function headers(connection, extra = {}) {
  return { 'Content-Type': 'application/json', ...(connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {}), ...extra };
}

// Whether the model accepts images: Ollama says so in "capabilities" (newer servers) or by its
// families (clip / mllama) and vision entries in model_info (older ones).
export function isVisionInfo(info) {
  if (!info || typeof info !== 'object') return false;
  if (Array.isArray(info.capabilities)) return info.capabilities.includes('vision');
  const families = [info.details?.family, ...(info.details?.families || [])].filter(Boolean).map((name) => String(name).toLowerCase());
  if (families.some((name) => VISION_FAMILIES.includes(name))) return true;
  return Object.keys(info.model_info || {}).some((key) => /\.vision\.|clip\./i.test(key));
}

export class AiProviderStore {
  constructor(filePath = AI_PROVIDERS_FILE, { fetchImpl = (...args) => fetch(...args) } = {}) {
    this.filePath = filePath;
    this.fetch = fetchImpl;
    this.data = null;
    this.visionCache = new Map(); // "<connection>|<model>" -> boolean
    this.mutations = Promise.resolve();
  }

  // Synchronous on first use, so modelFor() can stay synchronous.
  state() {
    if (!this.data) {
      try { this.data = normalizeData(JSON.parse(readFileSync(this.filePath, 'utf8'))); } catch { this.data = emptyData(); }
    }
    return this.data;
  }

  mutate(fn) {
    const task = this.mutations.then(async () => {
      const before = structuredClone(this.state());
      try { const result = await fn(this.data); await atomicJson(this.filePath, this.data); return result; } catch (error) { this.data = before; throw error; }
    });
    this.mutations = task.catch(() => {});
    return task;
  }

  connection(id) {
    return this.state().connections.find((item) => item.id === id) || null;
  }

  defaultModel() {
    const id = this.state().defaultModel;
    try { return this.resolve(id); } catch { return DEFAULT_MODEL; }
  }

  // The canonical model id; throws UserInputError when unknown or switched off.
  resolve(value) {
    const id = String(value || DEFAULT_MODEL).trim();
    const claudeId = id.startsWith('claude:') ? id.slice(7) : id;
    if (CLAUDE_MODELS.some((model) => model.id === claudeId)) return claudeId;
    const parsed = parseOllamaModelId(id);
    if (parsed) {
      const model = this.connection(parsed.connection)?.models.find((item) => item.name === parsed.model);
      if (model?.enabled) return id;
    }
    throw new UserInputError('Model tidak dikenal.');
  }

  // For the dashboard. The API key is never sent back.
  view() {
    const data = this.state();
    return {
      defaultModel: this.defaultModel(),
      claude: CLAUDE_MODELS,
      connections: data.connections.map((item) => ({
        id: item.id, name: item.name, baseUrl: item.baseUrl, hasKey: Boolean(item.apiKey),
        models: item.models.map((model) => ({ name: model.name, enabled: model.enabled, vision: model.vision ?? null, id: ollamaModelId(item.id, model.name) }))
      }))
    };
  }

  add({ name, baseUrl, apiKey = '' }) {
    return this.mutate(async (data) => {
      if (data.connections.length >= MAX_CONNECTIONS) throw new UserInputError(`Maksimal ${MAX_CONNECTIONS} koneksi.`);
      const url = normalizeBaseUrl(baseUrl);
      let id;
      do id = `o${Math.random().toString(36).slice(2, 7)}`; while (data.connections.some((item) => item.id === id));
      const connection = { id, name: cleanName(name) || new URL(url).host, baseUrl: url, apiKey: String(apiKey || '').trim(), models: [] };
      data.connections.push(connection);
      return connection.id;
    });
  }

  remove(id) {
    return this.mutate(async (data) => {
      if (!data.connections.some((item) => item.id === id)) throw new UserInputError('Koneksi tidak ditemukan.');
      data.connections = data.connections.filter((item) => item.id !== id);
      if (parseOllamaModelId(data.defaultModel)?.connection === id) data.defaultModel = DEFAULT_MODEL;
    });
  }

  async getJson(connection, pathname, init = {}) {
    const response = await this.fetch(`${connection.baseUrl}${pathname}`, { ...init, headers: headers(connection), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new UserInputError(`Ollama menjawab ${response.status} untuk ${pathname}.`);
    return response.json();
  }

  // Tests an address (and key) without saving anything: reads /api/tags with a short timeout and
  // says in plain words what went wrong.
  async check({ baseUrl, apiKey } = {}) {
    const url = normalizeBaseUrl(baseUrl);
    const connection = { baseUrl: url, apiKey: String(apiKey ?? '').trim() };
    let response;
    try {
      response = await this.fetch(`${url}/api/tags`, { headers: headers(connection), signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new UserInputError(`Tidak ada jawaban dari ${url} dalam ${CHECK_TIMEOUT_MS / 1000} detik.`);
      throw new UserInputError(`Tidak bisa terhubung ke ${url}: ${error.cause?.code || error.message}`);
    }
    if (response.status === 401 || response.status === 403) throw new UserInputError('Server menolak akses (401/403). Periksa API key.');
    if (!response.ok) throw new UserInputError(`Server menjawab ${response.status}. Pastikan ini alamat Ollama.`);
    let tags;
    try { tags = await response.json(); } catch { throw new UserInputError('Jawaban server bukan Ollama (bukan JSON).'); }
    if (!Array.isArray(tags?.models)) throw new UserInputError('Jawaban server bukan Ollama (tidak ada daftar model).');
    const names = [...new Set(tags.models.map((item) => cleanName(item?.name || item?.model, 120)).filter(Boolean))];
    return { ok: true, url, count: names.length, models: names.slice(0, 8) };
  }

  async detectVision(connection, model) {
    const key = `${connection.id}|${model}`;
    if (this.visionCache.has(key)) return this.visionCache.get(key);
    try {
      const info = await this.getJson(connection, '/api/show', { method: 'POST', body: JSON.stringify({ model }) });
      const vision = isVisionInfo(info);
      this.visionCache.set(key, vision);
      return vision;
    } catch {
      return false; // not cached: asked again next time
    }
  }

  // Reads the model list of the server, keeps the on/off choice of known models, and detects
  // which of them can see images. Throws when the server cannot be reached.
  async refresh(id) {
    const connection = this.connection(id);
    if (!connection) throw new UserInputError('Koneksi tidak ditemukan.');
    let tags;
    try { tags = await this.getJson(connection, '/api/tags'); } catch (error) {
      if (error instanceof UserInputError) throw error;
      throw new UserInputError(`Tidak bisa terhubung ke ${connection.baseUrl}: ${error.cause?.code || error.message}`);
    }
    const names = [...new Set((tags?.models || []).map((item) => cleanName(item?.name || item?.model, 120)).filter(Boolean))].slice(0, MAX_MODELS);
    for (const name of names) this.visionCache.delete(`${id}|${name}`);
    const vision = new Map();
    for (let at = 0; at < names.length; at += 4) {
      await Promise.all(names.slice(at, at + 4).map(async (name) => vision.set(name, await this.detectVision(connection, name))));
    }
    await this.mutate(async () => {
      const current = this.connection(id);
      if (!current) throw new UserInputError('Koneksi sudah dihapus.');
      const before = new Map(current.models.map((model) => [model.name, model]));
      // Manually added models stay even when the server does not list them (yet).
      const manual = current.models.filter((model) => !names.includes(model.name) && model.manual);
      current.models = [
        ...names.map((name) => ({ name, enabled: before.get(name)?.enabled ?? true, vision: vision.get(name) })),
        ...manual
      ];
    });
    return names.length;
  }

  addModel(id, name) {
    return this.mutate(async () => {
      const connection = this.connection(id);
      if (!connection) throw new UserInputError('Koneksi tidak ditemukan.');
      const clean = cleanName(name, 120);
      if (!clean) throw new UserInputError('Nama model wajib diisi.');
      if (connection.models.length >= MAX_MODELS) throw new UserInputError('Terlalu banyak model.');
      if (!connection.models.some((model) => model.name === clean)) connection.models.push({ name: clean, enabled: true, manual: true });
    });
  }

  setModelEnabled(id, name, enabled) {
    return this.mutate(async (data) => {
      const model = this.connection(id)?.models.find((item) => item.name === name);
      if (!model) throw new UserInputError('Model tidak ditemukan.');
      model.enabled = Boolean(enabled);
      if (!model.enabled && data.defaultModel === ollamaModelId(id, name)) data.defaultModel = DEFAULT_MODEL;
    });
  }

  setDefault(value) {
    return this.mutate(async (data) => { data.defaultModel = this.resolve(value); });
  }

  // Every model that can be chosen, Claude first. `vision` tells whether images may be attached.
  async models() {
    const list = CLAUDE_MODELS.map((model) => ({ ...model, provider: 'claude', vision: true }));
    for (const connection of this.state().connections) {
      for (const model of connection.models) {
        if (!model.enabled) continue;
        const vision = typeof model.vision === 'boolean' ? model.vision : await this.detectVision(connection, model.name);
        list.push({ id: ollamaModelId(connection.id, model.name), name: `${model.name} (${connection.name})`, provider: 'ollama', vision });
      }
    }
    return list;
  }

  async supportsImages(modelId) {
    const parsed = parseOllamaModelId(modelId);
    if (!parsed) return true;
    const connection = this.connection(parsed.connection);
    const model = connection?.models.find((item) => item.name === parsed.model);
    if (!model) return false;
    return typeof model.vision === 'boolean' ? model.vision : this.detectVision(connection, model.name);
  }
}

export const aiProviders = new AiProviderStore();
export const listAssistantModels = () => aiProviders.models();
export const defaultAssistantModel = () => aiProviders.defaultModel();
