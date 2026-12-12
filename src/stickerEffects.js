import { readCommandFlags } from './commandFlags.js';
import { UserInputError } from './errors.js';
import { runTool } from './tools.js';

// Durasi maksimal stiker bergerak/beraudio. Bukan batas format webp/audio (keduanya bebas),
// hanya batas praktis terhadap budget ukuran ~950KB. Bisa diatur lewat env STICKER_MAX_SECONDS
// (default 15, dibatasi 1..30 agar tidak melanggar budget total).
export const STICKER_DURATION_SECONDS = (() => {
  const raw = Number(process.env.STICKER_MAX_SECONDS);
  if (!Number.isFinite(raw) || raw <= 0) return 15;
  return Math.min(30, Math.max(1, Math.round(raw)));
})();

const EFFECTS = new Set(['chipmunk', 'deep', 'earrape', 'off']);
export const MAX_EFFECT_LEVEL = 5;

// An fx value is a name plus an optional level 1–5 (1 = the plain name). A higher level makes
// the effect stronger: chipmunk pitches higher, deep lower, earrape louder and more distorted.
export function parseEffectLevel(effect) {
  const match = String(effect || '').toLowerCase().match(/^([a-z]+)([1-9][0-9]*)?$/);
  if (!match || !EFFECTS.has(match[1])) return { name: null, level: 1 };
  return { name: match[1], level: match[2] ? Number(match[2]) : 1 };
}

// Pitch ratio for a pitched effect at a given level, or null for effects that don't pitch.
function effectPitch(name, level) {
  const step = Math.max(0, level - 1);
  if (name === 'chipmunk') return 1.5 + step * 0.3;             // level 1..5 -> 1.5 .. 2.7
  if (name === 'deep') return Math.max(0.3, 0.7 - step * 0.09); // level 1..5 -> 0.7 .. 0.34
  return null;
}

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
    const { name, level } = parseEffectLevel(flags.fx);
    if (!name || level > MAX_EFFECT_LEVEL) {
      throw new UserInputError(`Pilih -fx chipmunk, deep, earrape, atau off. Level 2–${MAX_EFFECT_LEVEL} ditambahkan ke nama, misalnya -fx deep4.`);
    }
    settings.effect = name === 'off' || level <= 1 ? name : `${name}${level}`;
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
  const { name, level } = parseEffectLevel(effect);
  const pitch = effectPitch(name, level);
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
  if (name === 'earrape') filters.push(`volume=${4 + 4 * level}`, 'asoftclip=type=hard');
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
  return seconds > STICKER_DURATION_SECONDS ? seconds / (STICKER_DURATION_SECONDS - 0.2) : 1;
}
