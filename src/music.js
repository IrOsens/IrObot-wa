import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UserInputError } from './errors.js';
import { ensureYtdlp } from './socialAudio.js';
import { runTool } from './tools.js';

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

// Song results ("Songs" shelf of YouTube Music search), in order: [{ id, url, title }].
export async function searchMusic(tools, query, { run = runTool, now = Date.now() } = {}) {
  const key = normalizeQuery(query);
  const cached = searchCache.get(key);
  if (cached && now - cached.at < SEARCH_CACHE_MS) return cached.list;
  await ensureYtdlp(tools);
  const url = `https://music.youtube.com/search?q=${encodeURIComponent(query)}#songs`;
  let stdout;
  try {
    ({ stdout } = await run(tools.ytdlp, [...YTDLP_BASE, '--flat-playlist', '-J', '--playlist-end', String(SEARCH_RESULTS), url], { timeout: 60_000 }));
  } catch {
    throw new UserInputError('Pencarian YouTube Music gagal, coba lagi sebentar.');
  }
  const data = JSON.parse(String(stdout || '{}'));
  const list = (data.entries || [])
    .filter((entry) => entry?.id)
    .map((entry) => ({ id: entry.id, url: `https://music.youtube.com/watch?v=${entry.id}`, title: entry.title || '' }));
  if (!list.length) throw new UserInputError(`Lagu "${query}" tidak ditemukan di YouTube Music.`);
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

// Downloads one song's best audio and converts it to MP3 (ID3 title/artist/album). Returns null
// when it is longer than 15 minutes. The temp folder is always removed.
export async function downloadMusic(tools, url, { quality = null, run = runTool } = {}) {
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
    const kbps = musicBitrate(duration, quality);
    const title = info.track || info.title || '';
    const artist = artistOf(info);
    const output = path.join(dir, 'song.mp3');
    await run(tools.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', path.join(dir, source),
      '-vn', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', `${kbps}k`, '-ar', '44100',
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
      fileName: `${safeFileName(artist ? `${artist} - ${title}` : title)}.mp3`
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// The index-th search result (wrapping around), skipping songs over 15 minutes.
export async function fetchMusic(tools, query, { index = 0, quality = null, run = runTool } = {}) {
  const list = await searchMusic(tools, query, { run });
  for (let attempt = 0; attempt < Math.min(MAX_ATTEMPTS, list.length); attempt += 1) {
    const position = (index + attempt) % list.length;
    const song = await downloadMusic(tools, list[position].url, { quality, run });
    if (song) return { ...song, index: position, total: list.length };
  }
  throw new UserInputError('Lagu yang ditemukan lebih dari 15 menit. Coba judul yang lebih spesifik.');
}
