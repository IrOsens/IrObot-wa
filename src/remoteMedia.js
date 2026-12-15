import fs from 'node:fs/promises';
import { UserInputError } from './errors.js';
import { makeTempPath } from './config.js';
import { cleanupFiles } from './media.js';
import { runTool } from './tools.js';

// Small, bounded downloads from a fixed set of public services. Every URL that came out of an API
// answer is checked against the hosts of that service, and redirects are refused, so a service can
// never point the server at some other address.
// An honest client name: nekos.best refuses anything that poses as a browser, and prefers
// "AppName (contact)", which the owner can set in .env.
const USER_AGENT = process.env.MEDIA_USER_AGENT?.trim() || 'whatsapp-bot/1.0';
const TIMEOUT_MS = 15_000;

// Errors name the host only: some APIs carry the key in the URL.
async function request(url, { fetchImpl, accept }) {
  const { hostname } = new URL(url);
  let response;
  try {
    response = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT, accept }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new Error(`${hostname}: ${error.name === 'TimeoutError' ? 'timeout' : 'tidak bisa dihubungi'}`, { cause: error.name });
  }
  if (!response.ok) throw new Error(`${hostname}: HTTP ${response.status}`);
  return response;
}

export async function fetchJson(url, { fetchImpl = fetch } = {}) {
  const response = await request(url, { fetchImpl, accept: 'application/json' });
  return response.json();
}

export function isAllowedUrl(value, hosts) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && hosts.some((host) => (host instanceof RegExp ? host.test(url.hostname) : host === url.hostname));
  } catch {
    return false;
  }
}

export async function fetchBuffer(url, { hosts, maxBytes = 20 * 1024 * 1024, fetchImpl = fetch } = {}) {
  if (!isAllowedUrl(url, hosts)) throw new Error('Alamat media tidak dikenal.');
  const response = await request(url, { fetchImpl, accept: 'image/*,video/*' });
  const tooBig = () => new UserInputError('File media terlalu besar.');
  if (Number(response.headers.get('content-length') || 0) > maxBytes) throw tooBig();
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw tooBig();
    chunks.push(chunk);
  }
  if (!size) throw new Error('File media kosong.');
  return { buffer: Buffer.concat(chunks), mimetype: String(response.headers.get('content-type') || '').split(';')[0].trim() };
}

// WhatsApp only plays a GIF that is sent as a silent MP4.
export async function gifToMp4(gifPath, tools) {
  if (!tools?.ffmpeg) throw new UserInputError('FFmpeg belum tersedia di server, GIF tidak bisa dikirim.');
  const output = makeTempPath('gif-video', '.mp4');
  try {
    await runTool(tools.ffmpeg, [
      '-y', '-i', gifPath, '-an', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-movflags', '+faststart', output
    ]);
    return await fs.readFile(output);
  } finally {
    await cleanupFiles([output]);
  }
}

// Remembers what was sent last per key (chat, genre, ...) so random picks do not repeat.
export class RecentPicks {
  constructor({ limit = 50, maxKeys = 500 } = {}) {
    this.limit = limit;
    this.maxKeys = maxKeys;
    this.keys = new Map();
  }

  has(key, value) { return Boolean(this.keys.get(key)?.includes(value)); }

  add(key, value) {
    const list = [...(this.keys.get(key) || []).filter((item) => item !== value), value].slice(-this.limit);
    this.keys.delete(key);
    this.keys.set(key, list);
    while (this.keys.size > this.maxKeys) this.keys.delete(this.keys.keys().next().value);
  }

  // A random value not sent recently; when all were, the one sent longest ago.
  pick(key, values, random = Math.random) {
    const fresh = values.filter((value) => !this.has(key, value));
    if (fresh.length) return fresh[Math.floor(random() * fresh.length)];
    const recent = this.keys.get(key) || [];
    return [...values].sort((a, b) => recent.indexOf(a) - recent.indexOf(b))[0];
  }
}
