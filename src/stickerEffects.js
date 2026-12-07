import { readCommandFlags } from './commandFlags.js';
import { UserInputError } from './errors.js';
import { runTool } from './tools.js';

export const STICKER_DURATION_SECONDS = 10;

const PITCH = { chipmunk: 1.5, deep: 0.7 };
const EFFECTS = new Set(['chipmunk', 'deep', 'earrape', 'off']);

export function parseStickerEffects(input, { allowFull = false } = {}) {
  const { flags, positional } = readCommandFlags(input, {
    values: ['fx', 'speed', 'slow'], switches: ['full'], legacyEquals: ['fx', 'speed', 'slow']
  });
  if (flags.full && !allowFull) throw new UserInputError('Pakai -full saat membuat stiker dengan ,s.');
  return { settings: stickerEffectSettings(flags), rest: positional.map(({ raw }) => raw).join(' ') };
}

export function stickerEffectSettings(flags) {
  const settings = {};
  if (flags.full) settings.full = true;
  if (flags.fx !== undefined) {
    const effect = flags.fx.toLowerCase();
    if (!EFFECTS.has(effect)) throw new UserInputError('Pilih -fx chipmunk, deep, earrape, atau off.');
    settings.effect = effect;
  }
  const value = flags.speed ?? flags.slow;
  if (value !== undefined) {
    if (flags.full) throw new UserInputError('-full menghitung kecepatan otomatis. Hapus -speed atau -slow.');
    const factor = Number(value);
    if ((flags.speed !== undefined && flags.slow !== undefined) ||
        !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) || factor < 1 || factor > 4) {
      throw new UserInputError('Pilih -speed 1–4 atau -slow 1–4, misalnya -speed 2 atau -slow 1.5.');
    }
    settings.speed = flags.slow === undefined ? factor : 1 / factor;
  }
  return settings;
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
  if (!Number.isFinite(seconds) || seconds <= 0) throw new UserInputError('Durasi media tidak terbaca untuk -full.');
  // Leave room for the final WebP frame at the lowest encoder frame rate.
  return seconds > STICKER_DURATION_SECONDS ? seconds / 9.8 : 1;
}
