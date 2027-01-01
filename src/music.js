import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UserInputError } from './errors.js';
import { lyricStart } from './lyrics.js';
import { ensureYtdlp } from './socialAudio.js';
import { runTool } from './tools.js';
import { stickerAudioFilters } from './stickerEffects.js';

// ,m <judul lagu>: the song from YouTube Music as an MP3 audio message.
export const MUSIC_MAX_SECONDS = 15 * 60;
// WhatsApp audio stays well under its media limit; a long song at a high -q is lowered to fit.
export const MUSIC_MAX_BYTES = 15 * 1024 * 1024;
export const MUSIC_MIN_KBPS = 48;
export const MUSIC_MAX_KBPS = 320;
const SEARCH_RESULTS = 10;
const SEARCH_CACHE_MS = 10 * 60 * 1000;
const SEARCH_CACHE_MAX = 200;
// A result longer than 15 minutes is skipped for the next one, a few times at most.
const MAX_ATTEMPTS = 3;
const searchCache = new Map();

// Short songs get high quality, long ones a lower bitrate (smaller file, quicker send).
export function musicBitrate(seconds, requested = null) {
  const duration = Math.max(1, Number(seconds) || 0);
  let kbps = requested ? Number(requested) : duration <= 4 * 60 ? 192 : duration <= 8 * 60 ? 128 : 96;
  const fit = Math.floor((MUSIC_MAX_BYTES * 8) / duration / 1000);
  kbps = Math.min(kbps, fit, MUSIC_MAX_KBPS);
  return Math.max(MUSIC_MIN_KBPS, kbps);
}

export function parseMusicQuality(value) {
  if (value == null || value === '') return null;
  const kbps = Number(String(value).replace(/k(bps)?$/i, ''));
  if (!Number.isInteger(kbps) || kbps < MUSIC_MIN_KBPS || kbps > MUSIC_MAX_KBPS) {
    throw new UserInputError(`-q harus angka kbps ${MUSIC_MIN_KBPS}–${MUSIC_MAX_KBPS}, contoh -q 128.`);
  }
  return kbps;
}

function normalizeQuery(query) {
  return String(query || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const YTDLP_BASE = ['--no-warnings', '--no-progress', '--socket-timeout', '20'];
// Solving YouTube's JS challenge with node costs ~7 s per song, so it is only the retry when the
// plain download fails.
const JS_RUNTIME = ['--js-runtimes', 'node'];

// Words that say nothing about which song it is, in a title or a query ("x" joins mashups).
const NOISE_WORDS = new Set([
  'x', 'official', 'video', 'music', 'audio', 'lyric', 'lyrics', 'lirik', 'mv', 'hd', 'hq', '4k',
  'ft', 'feat', 'featuring', 'and', 'dan', 'lagu', 'song', 'full', 'version', 'visualizer', 'topic'
]);

export function songTokens(text) {
  return [...new Set(String(text || '')
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !NOISE_WORDS.has(word)))];
}

// How well a result's title matches the query, 0..1 (F1 of the shared words). The channel name
// counts toward covering the query (an artist typed in it) but not against the title.
export function matchScore(query, title, channel = '') {
  const wanted = songTokens(query);
  const titleWords = songTokens(title);
  if (!wanted.length || !titleWords.length) return 0;
  const has = new Set([...titleWords, ...songTokens(channel)]);
  const recall = wanted.filter((word) => has.has(word)).length / wanted.length;
  const wantedSet = new Set(wanted);
  const precision = titleWords.filter((word) => wantedSet.has(word)).length / titleWords.length;
  return recall + precision ? (2 * recall * precision) / (recall + precision) : 0;
}

// YouTube Music songs are clean audio and its search knows artists, but it only lists songs that
// are on YouTube Music; a plain YouTube result wins only when its title is clearly closer.
const MUSIC_BONUS = 0.35;

export function rankCandidates(query, { music = [], youtube = [] } = {}) {
  const seen = new Set();
  const all = [];
  music.forEach((item, order) => all.push({ ...item, source: 'music', order, score: matchScore(query, item.title) + MUSIC_BONUS }));
  youtube.forEach((item, order) => all.push({ ...item, source: 'youtube', order, score: matchScore(query, item.title, item.channel) }));
  return all
    .filter((item) => !(item.duration > MUSIC_MAX_SECONDS))
    .sort((a, b) => b.score - a.score || (a.source === b.source ? a.order - b.order : a.source === 'music' ? -1 : 1))
    .filter((item) => (seen.has(item.id) ? false : seen.add(item.id)))
    .map(({ id, url, title, source, score }) => ({ id, url, title, source, score: Math.round(score * 100) / 100 }));
}

async function flatSearch(tools, target, run) {
  const { stdout } = await run(tools.ytdlp, [...YTDLP_BASE, '--flat-playlist', '-J', '--playlist-end', String(SEARCH_RESULTS), target], { timeout: 60_000 });
  return (JSON.parse(String(stdout || '{}')).entries || []).filter((entry) => entry?.id);
}

// YouTube Music songs and plain YouTube videos, searched together and ranked by how closely the
// title matches: [{ id, url, title, source, score }].
export async function searchMusic(tools, query, { run = runTool, now = Date.now() } = {}) {
  const key = normalizeQuery(query);
  const cached = searchCache.get(key);
  if (cached && now - cached.at < SEARCH_CACHE_MS) return cached.list;
  await ensureYtdlp(tools);
  const [music, youtube] = await Promise.allSettled([
    flatSearch(tools, `https://music.youtube.com/search?q=${encodeURIComponent(query)}#songs`, run),
    flatSearch(tools, `ytsearch${SEARCH_RESULTS}:${query}`, run)
  ]);
  if (music.status === 'rejected' && youtube.status === 'rejected') {
    throw new UserInputError('Pencarian YouTube gagal, coba lagi sebentar.');
  }
  const list = rankCandidates(query, {
    music: (music.value || []).map((entry) => ({ id: entry.id, url: `https://music.youtube.com/watch?v=${entry.id}`, title: entry.title || '' })),
    youtube: (youtube.value || []).map((entry) => ({
      id: entry.id, url: `https://www.youtube.com/watch?v=${entry.id}`, title: entry.title || '', channel: entry.channel || entry.uploader || '', duration: Number(entry.duration) || 0
    }))
  });
  if (!list.length) throw new UserInputError(`Lagu "${query}" tidak ditemukan di YouTube.`);
  searchCache.delete(key);
  searchCache.set(key, { at: now, list });
  while (searchCache.size > SEARCH_CACHE_MAX) searchCache.delete(searchCache.keys().next().value);
  return list;
}

function artistOf(info) {
  if (Array.isArray(info.artists) && info.artists.length) return info.artists.join(', ');
  return info.artist || info.creator || String(info.channel || info.uploader || '').replace(/ - Topic$/, '');
}

function safeFileName(text) {
  return String(text || 'lagu').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'lagu';
}

// The part of the song to keep: cut.lyric starts at that lyric line and runs to the end (or to
// cut.endSec); otherwise cut.startSec/cut.endSec are positions in the song. -> { startSec, endSec, line }
async function resolveCut(cut, song, fetchImpl) {
  if (!cut) return null;
  let startSec = cut.startSec || 0;
  let line = null;
  if (cut.lyric) ({ startSec, line } = await lyricStart(song, cut.lyric, { fetchImpl }));
  if (startSec >= song.duration) throw new UserInputError('Waktu mulai berada di luar durasi lagu.');
  const endSec = cut.endSec === undefined ? undefined : Math.min(cut.endSec, song.duration);
  if (endSec !== undefined && endSec <= startSec) throw new UserInputError('-end harus lebih besar dari waktu mulai.');
  return { startSec, endSec, line };
}

// Downloads one song's best audio and converts it to MP3 (ID3 title/artist/album), cut to `cut`
// when given. Returns null when it is longer than 15 minutes. The temp folder is always removed.
export async function downloadMusic(tools, url, { quality = null, cut = null, speed = 1, run = runTool, fetchImpl = globalThis.fetch } = {}) {
  await ensureYtdlp(tools);
  if (!tools?.ffmpeg) throw new UserInputError('ffmpeg belum terpasang di server.');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'irobot-music-'));
  try {
    let stdout = '';
    const download = (extra) => run(tools.ytdlp, [
      ...YTDLP_BASE, ...extra, '--no-playlist', '--no-mtime', '-f', 'bestaudio/best',
      '--match-filter', `duration <= ${MUSIC_MAX_SECONDS}`,
      '--no-simulate', '-j', '-o', path.join(dir, 'audio.%(ext)s'), url
    ], { timeout: 4 * 60_000, cwd: dir });
    try {
      ({ stdout } = await download([]));
    } catch {
      try {
        ({ stdout } = await download(JS_RUNTIME));
      } catch (error) {
        const text = [error?.stderr, error?.stdout].filter(Boolean).join('\n');
        if (/sign in|age|private|unavailable|removed/i.test(text)) throw new UserInputError('Lagu ini tidak bisa diambil (dibatasi umur/privat/dihapus).');
        throw new UserInputError('Lagu gagal diunduh, coba lagi sebentar.');
      }
    }
    const source = (await fs.readdir(dir)).find((name) => name.startsWith('audio.') && !name.endsWith('.part'));
    const line = String(stdout || '').trim().split('\n').filter(Boolean).at(-1);
    if (!source || !line) return null; // rejected by the 15-minute filter
    const info = JSON.parse(line);
    const duration = Number(info.duration) || 0;
    if (duration > MUSIC_MAX_SECONDS) return null;
    const title = info.track || info.title || '';
    const artist = artistOf(info);
    const range = await resolveCut(cut, { title, artist, duration }, fetchImpl);
    const length = range ? (range.endSec ?? duration) - range.startSec : duration;
    const kbps = musicBitrate(length, quality);
    const output = path.join(dir, 'song.mp3');
    await run(tools.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      ...(range ? ['-ss', String(range.startSec)] : []), '-i', path.join(dir, source),
      ...(range?.endSec !== undefined ? ['-t', String(length)] : []),
      '-vn', ...(speed !== 1 ? ['-af', stickerAudioFilters({ speed }).join(',')] : []), '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', `${kbps}k`, '-ar', '44100',
      '-id3v2_version', '3',
      '-metadata', `title=${title}`, '-metadata', `artist=${artist}`,
      ...(info.album ? ['-metadata', `album=${info.album}`] : []),
      output
    ], { timeout: 4 * 60_000 });
    const buffer = await fs.readFile(output);
    return {
      buffer,
      title,
      artist,
      duration,
      kbps,
      cut: range,
      fileName: `${safeFileName(artist ? `${artist} - ${title}` : title)}.mp3`
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// The index-th search result (wrapping around), skipping songs over 15 minutes.
// onProgress(percent) hears the coarse steps: search done, each download attempt.
// cut: see downloadMusic.
export async function fetchMusic(tools, query, { index = 0, quality = null, cut = null, speed = 1, run = runTool, fetchImpl, onProgress = () => {} } = {}) {
  const list = await searchMusic(tools, query, { run });
  onProgress(30);
  for (let attempt = 0; attempt < Math.min(MAX_ATTEMPTS, list.length); attempt += 1) {
    if (attempt) onProgress(30 + attempt * 10);
    const position = (index + attempt) % list.length;
    const song = await downloadMusic(tools, list[position].url, { quality, cut, speed, run, fetchImpl });
    if (song) return { ...song, index: position, total: list.length };
  }
  throw new UserInputError('Lagu yang ditemukan lebih dari 15 menit. Coba judul yang lebih spesifik.');
}
