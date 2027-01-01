import fs from 'node:fs/promises';
import { makeTempPath } from './config.js';
import { UserInputError } from './errors.js';
import { runTool } from './tools.js';
import { stickerAudioFilters } from './stickerEffects.js';

function parsePosition(value, flag) {
  const text = String(value).trim();
  const clock = /^(?:(\d+):)?(\d+):([0-5]\d(?:\.\d+)?)$/.exec(text);
  const units = /^(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i.exec(text);
  let seconds;
  if (/^\d+(?:\.\d+)?$/.test(text)) seconds = Number(text);
  else if (clock && (!clock[1] || Number(clock[2]) < 60)) {
    seconds = Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  } else if (units && (units[1] || units[2])) {
    seconds = Number(units[1] || 0) * 60 + Number(units[2] || 0);
  }
  if (!Number.isFinite(seconds) || seconds > Number.MAX_SAFE_INTEGER / 1000) {
    throw new UserInputError(`Waktu -${flag} tidak valid. Contoh: 65, 1:05, atau 1m5s.`);
  }
  return seconds;
}

export function parseMediaRange({ start, end }, legacyStart) {
  if (start !== undefined && legacyStart !== undefined) throw new UserInputError('Waktu mulai hanya boleh ditulis satu kali.');
  if (start === undefined && end === undefined && legacyStart === undefined) return null;
  const startSec = start === undefined ? legacyStart ?? 0 : parsePosition(start, 'start');
  const endSec = end === undefined ? undefined : parsePosition(end, 'end');
  if (endSec !== undefined && endSec <= startSec) throw new UserInputError('-end harus lebih besar dari -start.');
  return { startSec, endSec };
}

export function mediaRangeLength(range, sourceSeconds) {
  const start = range?.startSec ?? 0;
  if (Number.isFinite(sourceSeconds) && sourceSeconds > 0 && start >= sourceSeconds) {
    throw new UserInputError('Waktu mulai berada di luar durasi media.');
  }
  const end = Math.min(range?.endSec ?? Infinity, sourceSeconds || Infinity);
  return end - start;
}

export async function withTrimmedMedia(tools, media, range, use, { speed: requested = 1 } = {}) {
  const speed = media.kind === 'audio' ? requested : 1; // speed only applies to audio
  if (!range && speed === 1) return use(media);
  range ||= { startSec: 0 };
  if (!tools?.ffmpeg || !tools?.ffprobe) throw new UserInputError('FFmpeg dan FFprobe diperlukan untuk memotong media.');
  const audio = media.kind === 'audio';
  const { stdout } = await runTool(tools.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', media.path]);
  const seconds = Number(String(stdout).trim());
  if (!(seconds > 0)) throw new UserInputError('Durasi media tidak dapat dibaca.');
  const length = mediaRangeLength(range, seconds);
  const file = makeTempPath('media-trim', audio ? '.m4a' : '.mp4');
  try {
    await runTool(tools.ffmpeg, [
      '-y', '-ss', String(range.startSec), '-i', media.path, '-t', String(length / speed),
      ...(audio ? ['-vn', '-map', '0:a:0', ...(speed !== 1 ? ['-af', stickerAudioFilters({ speed }).join(',')] : [])] : ['-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-pix_fmt', 'yuv420p']),
      '-c:a', 'aac', '-movflags', '+faststart', file
    ], { timeout: 120_000 });
    return await use({ ...media, path: file, mimetype: audio ? 'audio/mp4' : 'video/mp4' });
  } finally {
    await fs.rm(file, { force: true });
  }
}
