import { UserInputError } from './errors.js';

// ,m <judul> | <lirik> and ,dl <link> | <lirik>: find where a lyric line is sung, from the timed
// (LRC) lyrics on lrclib.net (free, no key), so the song can be cut to start there.
const LRCLIB_URL = 'https://lrclib.net/api';
const USER_AGENT = 'Mozilla/5.0 (compatible; lyrics-cut/1.0)';
const FETCH_TIMEOUT_MS = 15_000;
// The same song is often listed with timings for several releases; only one whose length is close
// to the downloaded audio lines up with it.
export const LYRICS_MAX_DURATION_GAP = 12;
// Start a little before the line so its first word is not clipped.
export const LYRICS_LEAD_SECONDS = 0.6;
// Share of the typed words that must be found in one to three consecutive lines.
const MIN_MATCH = 0.6;
const MAX_WINDOW = 3;

export function lyricTokens(text) {
  return String(text || '')
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

// "[01:23.45] text" (several stamps on one line allowed) -> [{ time: 83.45, text }] by time.
export function parseLrc(lrc) {
  const lines = [];
  for (const raw of String(lrc || '').split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d{1,2}(?:[.:]\d+)?)\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) continue;
    for (const stamp of stamps) {
      lines.push({ time: Number(stamp[1]) * 60 + Number(stamp[2].replace(':', '.')), text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

function editDistanceAtMostOne(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// A typo of one letter still counts for words of four letters or more.
function wordMatches(word, words) {
  return words.some((other) => other === word || (word.length >= 4 && other.length >= 4 && editDistanceAtMostOne(word, other)));
}

// The first line where the typed lyric is sung (it may run over up to three lines); null when no
// line matches well enough. A chorus that repeats gives its first time.
export function findLyricLine(lines, query) {
  const wanted = lyricTokens(query);
  if (!wanted.length || !lines?.length) return null;
  let best = null;
  for (let start = 0; start < lines.length; start++) {
    for (let size = 1; size <= MAX_WINDOW && start + size <= lines.length; size++) {
      const words = lyricTokens(lines.slice(start, start + size).map((line) => line.text).join(' '));
      const found = wanted.filter((word) => wordMatches(word, words)).length;
      // Prefer the tighter window, and the line that starts with the typed words.
      const startsHere = wordMatches(wanted[0], lyricTokens(lines[start].text)) ? 0.01 : 0;
      const score = found / wanted.length - (size - 1) * 0.02 + startsHere;
      if (!best || score > best.score + 1e-9) best = { score, line: lines[start], found };
    }
  }
  if (!best || best.found / wanted.length < MIN_MATCH) return null;
  return best.line;
}

async function getJson(fetchImpl, url) {
  const response = await fetchImpl(url, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`lrclib ${response.status}`);
  return response.json();
}

// The timed lyrics closest in length to the audio, or null when lrclib has none that fit.
export async function fetchSyncedLyrics({ title, artist = '', duration = 0 }, { fetchImpl = globalThis.fetch } = {}) {
  const queries = [];
  if (title && artist) queries.push(`track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`);
  queries.push(`q=${encodeURIComponent([artist, title].filter(Boolean).join(' '))}`);
  for (const query of queries) {
    let list;
    try {
      list = await getJson(fetchImpl, `${LRCLIB_URL}/search?${query}`);
    } catch {
      continue;
    }
    const timed = (Array.isArray(list) ? list : []).filter((item) => item?.syncedLyrics);
    if (!timed.length) continue;
    const gap = (item) => (duration > 0 && item.duration > 0 ? Math.abs(item.duration - duration) : Infinity);
    const pick = duration > 0
      ? timed.filter((item) => gap(item) <= LYRICS_MAX_DURATION_GAP).sort((a, b) => gap(a) - gap(b))[0]
      : timed[0];
    if (pick) return { lines: parseLrc(pick.syncedLyrics), title: pick.trackName, artist: pick.artistName, duration: pick.duration };
  }
  return null;
}

// Where to start cutting for the lyric: { startSec, line }. Throws a user-facing error when the
// lyrics or the line cannot be found.
// song may be a list of guesses ({ title, artist, duration }), tried in order.
export async function lyricStart(song, query, { fetchImpl = globalThis.fetch } = {}) {
  let lyrics = null;
  for (const guess of [song].flat()) {
    if (!guess?.title) continue;
    lyrics = await fetchSyncedLyrics(guess, { fetchImpl });
    if (lyrics?.lines.length) break;
  }
  if (!lyrics?.lines.length) {
    throw new UserInputError('Lirik bertimestamp untuk lagu ini tidak ditemukan. Pakai -start 1:05 untuk memotong dari waktu tertentu.');
  }
  const line = findLyricLine(lyrics.lines, query);
  if (!line) {
    throw new UserInputError(`Lirik "${String(query).slice(0, 80)}" tidak ditemukan di lagu ini. Cek ejaannya, atau pakai -start 1:05.`);
  }
  return { startSec: Math.max(0, Math.round((line.time - LYRICS_LEAD_SECONDS) * 100) / 100), line };
}

// "judul | lirik" -> { text: 'judul', lyric: 'lirik' }; no "|" -> lyric null.
export function splitLyricQuery(text) {
  const value = String(text || '');
  const at = value.indexOf('|');
  if (at < 0) return { text: value.trim(), lyric: null };
  const lyric = value.slice(at + 1).trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  return { text: value.slice(0, at).trim(), lyric: lyric || null };
}

const TITLE_NOISE = /\s*[([【][^)\]】]*(?:official|video|audio|lyric|lirik|mv|visuali[sz]er|live|hd|4k)[^)\]】]*[)\]】]\s*/gi;

function cleanChannel(name) {
  return String(name || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').replace(/\s*(?:official|music|channel)\s*$/gi, '').trim();
}

// What song a downloaded video probably is, best guess first: yt-dlp's own track/artist, then
// "Artist - Title" from the video title, then the title with the channel as the artist.
export function songGuesses({ title = '', uploader = '', track = '', artist = '', duration = 0 }) {
  const guesses = [];
  const add = (name, by) => {
    const clean = String(name || '').replace(TITLE_NOISE, ' ').replace(/#\S+/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean && !guesses.some((item) => item.title === clean && item.artist === by)) guesses.push({ title: clean, artist: by, duration });
  };
  if (track) add(track, String(artist).split(',')[0].trim());
  const dash = String(title).match(/^(.+?)\s+[-–—|]\s+(.+)$/);
  if (dash) add(dash[2], dash[1].trim());
  add(title, cleanChannel(uploader));
  return guesses;
}
