import fs from 'node:fs/promises';
import path from 'node:path';
import mime from 'mime-types';
import { makeTempPath } from './config.js';
import { UserInputError } from './errors.js';
import os from 'node:os';
import { fileExists, runTool } from './tools.js';

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
export const LOCAL_YTDLP = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
let installing = null;

// Downloads the official yt-dlp binary to ~/.local/bin (no sudo needed).
async function installYtdlp() {
  if (process.platform === 'win32') return null;
  const response = await fetch(YTDLP_URL, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  await fs.mkdir(path.dirname(LOCAL_YTDLP), { recursive: true });
  const temp = `${LOCAL_YTDLP}.download`;
  await fs.writeFile(temp, Buffer.from(await response.arrayBuffer()), { mode: 0o755 });
  await fs.rename(temp, LOCAL_YTDLP);
  return LOCAL_YTDLP;
}

// Tools are detected once at startup; yt-dlp may be installed later, so look again
// (and install it once) before giving up. The found path is stored on `tools`.
export async function ensureYtdlp(tools, { find = () => fileExists(LOCAL_YTDLP).then((ok) => (ok ? LOCAL_YTDLP : null)), install = installYtdlp } = {}) {
  if (tools?.ytdlp) return tools.ytdlp;
  let found = await find();
  if (!found) {
    installing ||= install().catch(() => null).finally(() => { installing = null; });
    found = await installing;
  }
  if (!found) throw new UserInputError('yt-dlp belum terpasang dan gagal dipasang otomatis. Di server jalankan: `cd ~/projects/IrObot-wa && npm run setup:full`');
  if (tools) tools.ytdlp = found;
  return found;
}

const SOCIAL_HOSTS = [
  'tiktok.com', 'instagram.com', 'youtube.com', 'youtu.be', 'x.com', 'twitter.com',
  'facebook.com', 'fb.watch', 'fb.com', 'threads.net', 'threads.com', 'soundcloud.com',
  'pinterest.com', 'pin.it', 'snapchat.com', 'vimeo.com', 'dailymotion.com', 'reddit.com',
  'bilibili.com', 'likee.video', 'capcut.com'
];
const DOWNLOAD_TIMEOUT_MS = 90_000;
// A few seconds more than the 10 s sticker audio, so the cut never lands short.
const SECTION_SECONDS = 12;

export function isSocialUrl(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return SOCIAL_HOSTS.some((item) => host === item || host.endsWith(`.${item}`));
}

// "1:05", "65", "0:01:05", "1m5s" -> seconds. Anything else -> 0.
export function parseStartTime(text) {
  const value = String(text || '').trim();
  if (!value) return 0;
  const clock = value.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})$/);
  if (clock) return Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  if (/^\d+$/.test(value)) return Number(value);
  const units = value.match(/^(?:(\d+)m)?(?:(\d+)s)?$/i);
  if (units && (units[1] || units[2])) return Number(units[1] || 0) * 60 + Number(units[2] || 0);
  return 0;
}

// Takes the first time-like word after the link, e.g. ",stimpa <link> 1:05".
export function startTimeFromArgs(rawArgs, url) {
  const rest = String(rawArgs || '').replace(url || '', ' ').trim().split(/\s+/);
  for (const word of rest) {
    const seconds = parseStartTime(word);
    if (seconds > 0) return seconds;
  }
  return 0;
}

function describeFailure(error, video = false) {
  // execFile includes the command (and its --socket-timeout flag) in error.message.
  const output = [error?.stderr, error?.stdout].filter(Boolean).join('\n');
  const text = output || (error?.cmd ? '' : error?.message || '');
  if (error?.killed || /timed? ?out|timeout/i.test(text)) return 'Link kelamaan diunduh, coba lagi atau pakai link lain.';
  if (/private|log[ -]?in|sign in|authentication|cookies are required|age.restricted|401 Unauthorized/i.test(text)) return 'Konten ini privat atau butuh login.';
  if (/max-filesize|filesize-max|larger than|maximum file size/i.test(text)) return 'File di link terlalu besar.';
  const what = video ? 'videonya' : 'audionya';
  if (/unsupported url|no video|no media|not available|removed|404/i.test(text)) return `Link ini tidak bisa diambil ${what} (privat/dihapus?).`;
  return `Link ini tidak bisa diambil ${what}.`;
}

// Downloads a short section of a social media link with yt-dlp, hands the file to `use`,
// then removes the whole download folder (also .part files) no matter what happens.
async function withSocialSection(tools, url, { startSec = 0, seconds = SECTION_SECONDS, video = false, exact = false, run = runTool, ytdlp = {} } = {}, use) {
  await ensureYtdlp(tools, ytdlp);
  const dir = makeTempPath(video ? 'sosmed-clip' : 'sosmed');
  await fs.mkdir(dir, { recursive: true });
  try {
    const start = Math.max(0, Number(startSec) || 0);
    const args = [
      '--no-playlist', '--no-progress', '--no-warnings', '--no-mtime',
      '--socket-timeout', '20',
      '--max-filesize', '80M',
      '-f', video ? CLIP_FORMAT : 'bestaudio/best',
      ...(video ? ['--merge-output-format', 'mp4'] : []),
      '--download-sections', `*${start}-${start + seconds}`,
      ...(exact ? ['--force-keyframes-at-cuts'] : []),
      '-o', path.join(dir, `${video ? 'clip' : 'audio'}.%(ext)s`)
    ];
    if (tools.ffmpeg) args.push('--ffmpeg-location', tools.ffmpeg);
    args.push('--', url);
    try {
      await run(tools.ytdlp, args, { timeout: DOWNLOAD_TIMEOUT_MS, cwd: dir });
    } catch (error) {
      throw new UserInputError(describeFailure(error, video));
    }
    const files = (await fs.readdir(dir)).filter((name) => !/\.(part|ytdl|temp)$/i.test(name));
    if (!files.length) throw new UserInputError(video ? 'Link ini tidak punya video yang bisa diambil.' : 'Link ini tidak bisa diambil audionya.');
    const file = path.join(dir, files[0]);
    const mimetype = mime.lookup(file) || (video ? 'video/mp4' : 'audio/mpeg');
    if (video) {
      if (!/^video\//.test(mimetype)) throw new UserInputError('Link ini bukan video. Untuk foto pakai `,dl <link>` lalu reply `,s`.');
      return await use({ path: file, mimetype, type: 'videoMessage', ext: path.extname(file), node: {} });
    }
    const media = { path: file, mimetype: /^video\//.test(mimetype) ? mimetype : (/^audio\//.test(mimetype) ? mimetype : 'audio/mpeg'), type: 'audioMessage', ext: path.extname(file) };
    return await use(media);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
  }
}

// ~12 s of audio for a sticker sound.
export function withSocialAudio(tools, url, options = {}, use) {
  return withSocialSection(tools, url, { ...options, video: false }, use);
}

// ~12 s of video (small, with sound) to turn into an animated sticker.
export function withSocialClip(tools, url, options = {}, use) {
  return withSocialSection(tools, url, { ...options, video: true }, use);
}

// Only clock-like times ("1:05", "0:01:05", "1m5s", "30s"), so plain numbers in other args are left alone.
export function clipStartFromArgs(rawArgs, url) {
  const rest = String(rawArgs || '').replace(url || '', ' ').trim().split(/\s+/);
  const word = rest.find((item) => /^(?:\d+:)?\d{1,2}:\d{2}$|^(?:\d+m)(?:\d+s)?$|^\d+s$/i.test(item));
  return { startSec: word ? parseStartTime(word) : 0, word: word || '' };
}

export const SOCIAL_DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;
const VIDEO_FORMAT = [
  'bv*[height<=720][vcodec^=avc]+ba[ext=m4a]',
  'b[height<=720][vcodec^=avc]',
  'bv*[height<=720]+ba',
  'b[height<=720]',
  'b'
].join('/');
// Stickers are 512 px, so a small (<=480p) clip is plenty and downloads fast.
const CLIP_FORMAT = [
  'bv*[height<=480][vcodec^=avc]+ba[ext=m4a]',
  'b[height<=480][vcodec^=avc]',
  'bv*[height<=480]+ba',
  'b[height<=480]',
  'bv*[height<=720]+ba',
  'b'
].join('/');
const MEDIA_EXT = {
  video: new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']),
  image: new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.avif']),
  audio: new Set(['.m4a', '.mp3', '.opus', '.ogg', '.aac', '.wav'])
};

function kindOfFile(file) {
  const ext = path.extname(file).toLowerCase();
  return Object.keys(MEDIA_EXT).find((kind) => MEDIA_EXT[kind].has(ext)) || null;
}

async function downloadedSocialFiles(dir, { byItem = false, visualOnly = false, videoItems = new Set() } = {}) {
  const names = (await fs.readdir(dir)).filter((name) => {
    const kind = kindOfFile(name);
    if (kind === 'image' && videoItems.has(Number(name.split('.')[0]))) return false;
    return kind && (!visualOnly || kind !== 'audio');
  });
  names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const files = new Map();
  let oversized = false;
  for (const name of names) {
    const file = path.join(dir, name);
    const { size } = await fs.stat(file);
    if (size > SOCIAL_DOWNLOAD_MAX_BYTES) { oversized = true; continue; }
    const kind = kindOfFile(name);
    const key = byItem ? name.split('.')[0] : name;
    if (kind === 'video' || !files.has(key)) {
      files.set(key, { path: file, kind, mimetype: mime.lookup(file) || 'application/octet-stream', size });
    }
  }
  return { files: [...files.values()], oversized };
}

// Downloads a TikTok/Instagram/YouTube/... post (video, or every photo of a carousel) with yt-dlp.
// `use` gets { title, uploader, files: [{ path, kind, mimetype, size }] }; the folder is always removed afterwards.
export async function withSocialDownload(tools, url, {
  audioOnly = false, sticker = false, postImages = false, instagramCookies, run = runTool, ytdlp = {}
} = {}, use) {
  await ensureYtdlp(tools, ytdlp);
  const dir = makeTempPath('sosmed-dl');
  await fs.mkdir(dir, { recursive: true });
  try {
    const args = [
      '--no-progress', '--no-warnings', '--no-mtime',
      '--socket-timeout', '20',
      '--max-filesize', `${Math.floor(SOCIAL_DOWNLOAD_MAX_BYTES / 1024 / 1024)}M`,
      ...(postImages
        ? ['--ignore-config', '--ignore-no-formats-error', '--no-abort-on-error', '--write-thumbnail', '--playlist-items', '1-10', '--retries', '1']
        : sticker ? ['--no-playlist', '--playlist-items', '1', '--retries', '1'] : ['--playlist-items', '1-10']),
      '-f', audioOnly ? 'ba[ext=m4a]/ba/b' : sticker ? CLIP_FORMAT : VIDEO_FORMAT,
      '--merge-output-format', 'mp4',
      '--no-simulate', '--print', postImages ? 'before_dl:%(playlist_index,autonumber)s:%(vcodec|photo)s' : 'before_dl:%(uploader|)s\t%(title|)s\t%(track|)s\t%(artist|)s',
      '-o', path.join(dir, postImages ? '%(playlist_index,autonumber)02d.%(ext)s' : '%(autonumber)02d.%(ext)s')
    ];
    if (instagramCookies) {
      const cookies = path.join(dir, 'instagram-cookies.txt');
      await fs.copyFile(instagramCookies, cookies).catch(() => {
        throw new UserInputError('File cookie Instagram tidak bisa dibaca di server.');
      });
      await fs.chmod(cookies, 0o600);
      args.push('--cookies', cookies);
    }
    if (tools.ffmpeg) args.push('--ffmpeg-location', tools.ffmpeg);
    args.push('--', url);
    let stdout = '';
    let stderr = '';
    let downloadError;
    try {
      ({ stdout, stderr } = await run(tools.ytdlp, args, { timeout: sticker ? 90_000 : 4 * 60_000, cwd: dir }));
    } catch (error) {
      if (!postImages) throw new UserInputError(describeFailure(error, sticker));
      // yt-dlp can exit nonzero for photo entries after writing their images.
      downloadError = error;
      ({ stdout = '', stderr = '' } = error);
    }
    const videoItems = new Set();
    if (postImages) {
      for (const [, index, codec] of String(stdout).matchAll(/^(\d+):([^\s]+)$/gm)) {
        if (!['photo', 'none', 'NA'].includes(codec)) videoItems.add(Number(index));
      }
    }
    const { files, oversized } = await downloadedSocialFiles(dir, { byItem: postImages, visualOnly: postImages, videoItems });
    if (!files.length) {
      if (oversized || /max-filesize|larger than/i.test(`${stdout}\n${stderr}`)) {
        throw new UserInputError('File-nya terlalu besar untuk dikirim lewat WhatsApp (maks 64 MB).');
      }
      if (downloadError) throw new UserInputError(describeFailure(downloadError, true));
      throw new UserInputError('Tidak ada video/foto yang bisa diambil dari link ini.');
    }
    const [uploader = '', title = '', track = '', artist = ''] = String(stdout).split('\n').find((row) => row.includes('\t'))?.split('\t') || [];
    return await use({ title: title.trim(), uploader: uploader.trim(), track: track.trim(), artist: artist.trim(), files });
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
  }
}

export function instagramPostUrl(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(url.hostname) ||
      url.username || url.password || url.port || !/^https?:$/.test(url.protocol)) return null;
  const match = url.pathname.match(/^\/(?:[\w.]+\/)?(p|reel|reels|tv)\/([\w-]+)\/?$/i);
  if (!match) return null;
  const kind = match[1].toLowerCase();
  return { kind, url: `https://www.instagram.com/${kind === 'reels' ? 'reel' : kind}/${match[2]}/` };
}

async function withInstagramGallery(tools, url, { run, instagramCookies }, use) {
  const dir = makeTempPath('instagram-sticker');
  await fs.mkdir(dir, { recursive: true });
  try {
    const args = [
      '--config-ignore', '--no-input', '--http-timeout', '15', '--retries', '1',
      '--range', '1-10', '--directory', dir, '--filename', '{num}.{media_id}.{extension}',
      '--filesize-max', '64M'
    ];
    if (instagramCookies) {
      if (!await fileExists(instagramCookies)) throw new UserInputError('File cookie Instagram tidak bisa dibaca di server.');
      args.push('--cookies', path.resolve(instagramCookies));
    }
    let output;
    try {
      output = await run(tools.galleryDl, [...args, '--', url], { timeout: 90_000, cwd: dir });
    } catch (error) {
      throw new UserInputError(describeFailure(error, true));
    }
    const { files, oversized } = await downloadedSocialFiles(dir, { byItem: true, visualOnly: true });
    if (!files.length) {
      const message = oversized ? 'File di link terlalu besar.' : describeFailure(output, true);
      throw new UserInputError(message);
    }
    return await use(files);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
  }
}

export async function withInstagramStickerMedia(tools, post, { run = runTool, instagramCookies = process.env.INSTAGRAM_COOKIES_FILE } = {}, use) {
  let started = false;
  const convert = (files) => {
    started = true;
    return use(files);
  };
  const isPost = post.kind === 'p';
  try {
    return await withSocialDownload(tools, post.url, {
      run, instagramCookies, sticker: true, postImages: isPost
    }, ({ files }) => {
      const media = isPost ? files : files.filter((file) => file.kind === 'video');
      if (!media.length) throw new UserInputError('Link Instagram ini tidak punya video yang bisa diambil.');
      return convert(media);
    });
  } catch (error) {
    if (started || !tools.galleryDl) throw error;
    try {
      return await withInstagramGallery(tools, post.url, { run, instagramCookies }, convert);
    } catch (fallbackError) {
      if (started) throw fallbackError;
      if (/login|terlalu besar/i.test(fallbackError.message)) throw fallbackError;
      throw error;
    }
  }
}
