import { UserInputError } from './errors.js';
import { runToolBinaryOutput } from './tools.js';

// myinstants sound-effect lookup. We only ever read public pages and the public mp3 file, with a
// plain browser User-Agent; nothing is written to disk by this module — the caller gets a Buffer
// (for a direct send) or just the mp3 URL (to feed the existing audio-link pipeline).
const BASE = 'https://www.myinstants.com';
const SEARCH_URL = `${BASE}/en/search/?name=`;
const USER_AGENT = 'Mozilla/5.0 (compatible; iro-wabot/1.0)';
// SFX are tiny; cap generously so a mislabelled huge file can't blow up memory.
export const SFX_MAX_BYTES = 16 * 1024 * 1024;

// Stay a polite guest so myinstants never has a reason to rate-limit or block our IP:
//  - every outbound request is serialised with a minimum gap (no bursts, no parallel hammering);
//  - each request has a hard timeout so sockets don't pile up;
//  - resolved searches are cached briefly so repeated keywords skip the network entirely;
//  - a 429 is surfaced as a friendly error instead of being retried in a tight loop.
const MIN_REQUEST_GAP_MS = 1500;
const REQUEST_TIMEOUT_MS = 15_000;
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const SEARCH_CACHE_MAX = 300;
const searchCache = new Map();
let requestChain = Promise.resolve();
let lastRequestAt = 0;

async function politeFetch(url, init) {
  const run = requestChain.then(async () => {
    const wait = lastRequestAt + MIN_REQUEST_GAP_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastRequestAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  });
  // Keep the queue flowing whether this request resolves or rejects.
  requestChain = run.then(() => {}, () => {});
  return run;
}

function cacheGet(key) {
  const hit = searchCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > SEARCH_CACHE_TTL_MS) { searchCache.delete(key); return null; }
  // Refresh recency (Map keeps insertion order, so re-set moves it to the end).
  searchCache.delete(key);
  searchCache.set(key, hit);
  return hit.value;
}

function cacheSet(key, value) {
  searchCache.set(key, { value, at: Date.now() });
  while (searchCache.size > SEARCH_CACHE_MAX) searchCache.delete(searchCache.keys().next().value);
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// The results grid is in document order, so the first play('/media/sounds/....mp3', ...) is the
// top-left button — exactly the "first result" we want. The title is the first instant-link text.
export function parseFirstInstant(html) {
  const text = String(html || '');
  const match = /play\(\s*(?:&#39;|&apos;|['"])(\/media\/sounds\/[^'"&]+?\.mp3)/i.exec(text);
  if (!match) return null;
  const titleMatch = /class="instant-link[^"]*"[^>]*>([^<]+)</i.exec(text);
  return {
    url: BASE + decodeEntities(match[1]),
    title: titleMatch ? decodeEntities(titleMatch[1]).trim() : null
  };
}

// Resolve a keyword to the top myinstants result's direct mp3 URL (+ its title). Throws a
// UserInputError the caller can show as-is when the keyword is empty or has no match.
export async function searchSfx(keyword, { fetchImpl = politeFetch } = {}) {
  const query = String(keyword || '').trim();
  if (!query) throw new UserInputError('Kasih kata kunci: ,sb <teks>.');
  const cacheKey = query.toLowerCase();
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  let response;
  try {
    response = await fetchImpl(`${SEARCH_URL}${encodeURIComponent(query)}`, {
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*' }
    });
  } catch (error) {
    throw new Error(`Pencarian SFX gagal: ${error.name === 'AbortError' ? 'timeout' : error.message}`);
  }
  if (response.status === 429) throw new UserInputError('myinstants lagi membatasi permintaan. Coba lagi sebentar.');
  if (!response.ok) throw new Error(`Pencarian SFX gagal: HTTP ${response.status}`);
  const found = parseFirstInstant(await response.text());
  if (!found) throw new UserInputError(`Tidak ada SFX untuk "${query}".`);
  cacheSet(cacheKey, found);
  return found;
}

// Download the mp3 into memory (never to disk). Returns a Buffer.
export async function fetchSfxBuffer(url, { fetchImpl = politeFetch, maxBytes = SFX_MAX_BYTES } = {}) {
  let response;
  try {
    response = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT, accept: 'audio/*,*/*' } });
  } catch (error) {
    throw new Error(`Unduh SFX gagal: ${error.name === 'AbortError' ? 'timeout' : error.message}`);
  }
  if (response.status === 429) throw new UserInputError('myinstants lagi membatasi permintaan. Coba lagi sebentar.');
  if (!response.ok) throw new Error(`Unduh SFX gagal: HTTP ${response.status}`);
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new UserInputError('SFX terlalu besar untuk dikirim.');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new Error('Unduh SFX gagal: file kosong.');
  if (buffer.length > maxBytes) throw new UserInputError('SFX terlalu besar untuk dikirim.');
  return buffer;
}

// Transcode the downloaded mp3 to Ogg/Opus entirely in memory (pipe in, pipe out — no temp file),
// which is WhatsApp's native voice codec and plays inline. Returns the original mp3 bytes if ffmpeg
// is missing or the conversion yields nothing, so the feature still works without ffmpeg.
export async function mp3ToOpus(mp3Buffer, ffmpegPath, { run = runToolBinaryOutput } = {}) {
  if (!ffmpegPath || !mp3Buffer?.length) return { buffer: mp3Buffer, mimetype: 'audio/mpeg', ext: 'mp3' };
  try {
    const { stdout } = await run(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
      '-vn', '-c:a', 'libopus', '-b:a', '96k', '-application', 'audio', '-f', 'ogg', 'pipe:1'
    ], mp3Buffer);
    if (stdout?.length) return { buffer: stdout, mimetype: 'audio/ogg; codecs=opus', ext: 'opus' };
  } catch {
    // fall through to the untouched mp3
  }
  return { buffer: mp3Buffer, mimetype: 'audio/mpeg', ext: 'mp3' };
}
