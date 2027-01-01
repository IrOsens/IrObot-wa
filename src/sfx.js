import { UserInputError } from './errors.js';
import { runToolBinaryOutput } from './tools.js';
import { stickerAudioFilters } from './stickerEffects.js';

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

// The results grid is in document order, so play('/media/sounds/....mp3', ...) calls appear
// left-to-right, top-to-bottom. Each button is followed by its instant-link title, so a title is
// paired with the play() before it (and before the next play()).
const PLAY_RE = /play\(\s*(?:&#39;|&apos;|['"])(\/media\/sounds\/[^'"&]+?\.mp3)/gi;
const TITLE_RE = /class="instant-link[^"]*"[^>]*>([^<]+)</i;

export function parseInstants(html) {
  const text = String(html || '');
  const matches = [...text.matchAll(PLAY_RE)];
  const seen = new Set();
  const results = [];
  matches.forEach((match, i) => {
    const url = BASE + decodeEntities(match[1]);
    if (seen.has(url)) return;
    seen.add(url);
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const titleMatch = TITLE_RE.exec(text.slice(match.index, end));
    results.push({ url, title: titleMatch ? decodeEntities(titleMatch[1]).trim() : null });
  });
  return results;
}

export function parseFirstInstant(html) {
  return parseInstants(html)[0] || null;
}

// Resolve a keyword to a myinstants result's direct mp3 URL (+ its title). `index` picks the Nth
// result (0 = top-left) and wraps around when it runs past the last one; the returned object also
// carries `index` (the one actually used) and `total`. Throws a UserInputError the caller can show
// as-is when the keyword is empty or has no match.
export async function searchSfx(keyword, { fetchImpl = politeFetch, index = 0 } = {}) {
  const query = String(keyword || '').trim();
  if (!query) throw new UserInputError('Kasih kata kunci: ,sb <teks>.');
  const cacheKey = query.toLowerCase();
  let list = cacheGet(cacheKey);
  if (!list) {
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
    list = parseInstants(await response.text());
    if (!list.length) throw new UserInputError(`Tidak ada SFX untuk "${query}".`);
    cacheSet(cacheKey, list);
  }
  const picked = ((Math.trunc(Number(index)) || 0) % list.length + list.length) % list.length;
  return { ...list[picked], index: picked, total: list.length };
}

// ,sb repeat cycling: per scope (chat + user), remember the last keyword and how many times in a
// row it was used. Same keyword again -> next result; a different keyword resets the streak, so
// going back to an earlier keyword starts from the top result again. Small and in-memory only.
const SFX_STREAK_MAX = 1000;
const sfxStreaks = new Map();

function normalizeKeyword(keyword) {
  return String(keyword || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function nextSfxIndex(scope, keyword) {
  const key = String(scope || '');
  const normalized = normalizeKeyword(keyword);
  const prev = sfxStreaks.get(key);
  const index = prev && prev.keyword === normalized ? prev.index + 1 : 0;
  sfxStreaks.delete(key);
  sfxStreaks.set(key, { keyword: normalized, index });
  while (sfxStreaks.size > SFX_STREAK_MAX) sfxStreaks.delete(sfxStreaks.keys().next().value);
  return index;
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
export async function mp3ToOpus(mp3Buffer, ffmpegPath, { run = runToolBinaryOutput, speed = 1 } = {}) {
  if (speed !== 1 && !ffmpegPath) throw new UserInputError('FFmpeg diperlukan untuk mengubah kecepatan.');
  if (!ffmpegPath || !mp3Buffer?.length) return { buffer: mp3Buffer, mimetype: 'audio/mpeg', ext: 'mp3' };
  try {
    const { stdout } = await run(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
      '-vn', ...(speed !== 1 ? ['-af', stickerAudioFilters({ speed }).join(',')] : []), '-c:a', 'libopus', '-b:a', '96k', '-application', 'audio', '-f', 'ogg', 'pipe:1'
    ], mp3Buffer);
    if (stdout?.length) return { buffer: stdout, mimetype: 'audio/ogg; codecs=opus', ext: 'opus' };
  } catch {
    // fall through to the untouched mp3
  }
  return { buffer: mp3Buffer, mimetype: 'audio/mpeg', ext: 'mp3' };
}
