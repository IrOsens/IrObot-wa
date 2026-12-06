import { UserInputError } from './errors.js';
import { runTool } from './tools.js';

export const STICKER_DURATION_SECONDS = 10;

const PITCH = { chipmunk: 1.5, deep: 0.7 };
const EFFECTS = new Set(['chipmunk', 'deep', 'earrape', 'off']);

export function parseStickerEffects(input, { allowFull = false } = {}) {
  const rest = [];
  const settings = {};
  for (const word of String(input || '').trim().split(/\s+/)) {
    const match = word.match(/^(fx|speed|slow)(?:=(.*))?$/i);
    if (word.toLowerCase() === '--full') {
      if (!allowFull || settings.full) throw new UserInputError('Pakai --full satu kali saat membuat stiker dengan ,s.');
      settings.full = true;
    } else if (!match || match[2] === undefined) {
      if (word) rest.push(word);
    } else if (match[1].toLowerCase() === 'fx') {
      const effect = match[2].toLowerCase();
      if (settings.effect !== undefined || !EFFECTS.has(effect)) {
        throw new UserInputError('Pilih satu efek: fx=chipmunk, fx=deep, fx=earrape, atau fx=off.');
      }
      settings.effect = effect;
    } else {
      const factor = Number(match[2]);
      if (settings.speed !== undefined || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(match[2]) || factor < 1 || factor > 4) {
        throw new UserInputError('Pilih speed=1–4 atau slow=1–4, misalnya speed=2 atau slow=1.5.');
      }
      settings.speed = match[1].toLowerCase() === 'slow' ? 1 / factor : factor;
    }
  }
  if (settings.full && settings.speed !== undefined) {
    throw new UserInputError('--full menghitung kecepatan otomatis. Hapus speed= atau slow=.');
  }
  return { settings, rest: rest.join(' ') };
}

export function stickerAudioFilters({ effect, speed = 1 } = {}) {
  const filters = [];
  const pitch = PITCH[effect];
  if (pitch) filters.push('aresample=48000', `asetrate=${Math.round(48_000 * pitch)}`, 'aresample=48000');
  let tempo = speed / (pitch || 1);
  while (tempo > 2) {
    filters.push('atempo=2');
    tempo /= 2;
  }
  while (tempo < 0.5) {
    filters.push('atempo=0.5');
    tempo *= 2;
  }
  if (Math.abs(tempo - 1) > 0.000001) filters.push(`atempo=${tempo.toFixed(7)}`);
  if (effect === 'earrape') filters.push('volume=8', 'asoftclip=type=hard');
  return filters;
}

export async function probeStickerStream(tools, file, stream) {
  if (!tools?.ffprobe) throw new UserInputError('FFprobe diperlukan untuk pengaturan durasi dan audio stiker.');
  const { stdout } = await runTool(tools.ffprobe, [
    '-v', 'error', '-select_streams', stream, '-show_entries', 'stream=index,duration:format=duration',
    '-of', 'json', file
  ], { timeout: 15_000 });
  const { streams, format } = JSON.parse(stdout);
  if (!streams?.length) return null;
  return { seconds: [streams[0].duration, format?.duration].map(Number).find((value) => Number.isFinite(value) && value > 0) || null };
}

export function fullStickerSpeed(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new UserInputError('Durasi media tidak terbaca untuk --full.');
  // Leave room for the final WebP frame at the lowest encoder frame rate.
  return seconds > STICKER_DURATION_SECONDS ? seconds / 9.8 : 1;
}
