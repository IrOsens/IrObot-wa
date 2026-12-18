import { parseMediaRange } from './mediaRange.js';
import { clipStartFromArgs } from './socialAudio.js';
import { commandTokens, readCommandFlags } from './commandFlags.js';
import { UserInputError } from './errors.js';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseEmoji } from '@twemoji/parser';
import sharp from 'sharp';
import webp from 'node-webpmux';
import { DEFAULT_STICKER_AUTHOR, DEFAULT_STICKER_TITLE, TEMP_DIR, makeTempPath } from './config.js';
import { cleanupFiles, isLikelyAnimated } from './media.js';
import { STICKER_DURATION_SECONDS, stickerEffectSettings } from './stickerEffects.js';
import { runTool } from './tools.js';

const require = createRequire(import.meta.url);
const TWEMOJI_SVG_DIR = path.dirname(require.resolve('@twemoji/svg/package.json'));
const GRAPHEME_SEGMENTER = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('und', { granularity: 'grapheme' })
  : null;
const emojiSvgCache = new Map();

const IMPACT_FONT = fileURLToPath(new URL('../data/fonts/impact.ttf', import.meta.url));
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

// Dimensi stiker yang menjaga rasio aspek: sisi terpanjang = max, sisi lain proporsional,
// dibulatkan genap (syarat yuv420/webp animasi), minimal 2px. Sumber kecil ikut di-upscale ke
// max supaya stiker mengisi bubble, bukan dipaksa ke kanvas persegi dengan padding transparan.
export function fitStickerDimensions(width, height, max = 512) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return { width: max, height: max };
  const scale = max / Math.max(w, h);
  const even = (value) => Math.max(2, Math.round(value * scale / 2) * 2);
  return { width: even(w), height: even(h) };
}

// Ekspresi scale ffmpeg untuk memuat ke kotak `max` menjaga aspek: sisi terpanjang = max,
// sisi lain -2 (otomatis genap). Berlaku untuk perkecil maupun perbesar sumber kecil.
function ffmpegFitScale(max = 512) {
  return `scale=w='if(gt(iw,ih),${max},-2)':h='if(gt(iw,ih),-2,${max})'`;
}

// -crop: the largest centred square of the source, scaled to max x max (ffmpeg's crop is centred
// by default). Same result as sharp's fit 'cover', which the still and animated WebP paths use.
function ffmpegStickerScale(max, square) {
  return square ? `crop='min(iw,ih)':'min(iw,ih)',scale=${max}:${max}` : ffmpegFitScale(max);
}

function stickerTarget(width, height, canvas, square) {
  return square ? { width: canvas, height: canvas } : fitStickerDimensions(width, height, canvas);
}

export const SMEME_STYLE = {
  baseSize: 512,
  minCanvasSize: 64,
  maxDurationSeconds: STICKER_DURATION_SECONDS,
  fps: 15,
  fontScale: 0.12,
  paddingScale: 0.06,
  maxTextBlockScale: 0.34,
  maxLines: 6,
  emojiScale: 1.08,
  webpQuality: 90
};

const STICKER_MAX_BYTES = 950 * 1024;
const STATIC_STICKER_FALLBACKS = [
  { canvas: 512, quality: 95 },
  { canvas: 512, quality: 90 },
  { canvas: 448, quality: 82 },
  { canvas: 384, quality: 74 }
];
// durationSeconds relatif terhadap cap (STICKER_DURATION_SECONDS): makin ke bawah makin pendek
// agar klip panjang tetap muat budget 950KB. frac = fraksi dari cap.
const ANIMATED_STICKER_FALLBACKS = [
  { canvas: 512, quality: 88, fps: 15, frac: 1 },
  { canvas: 512, quality: 76, fps: 12, frac: 0.8 },
  { canvas: 448, quality: 68, fps: 10, frac: 0.6 },
  { canvas: 384, quality: 60, fps: 8, frac: 0.5 },
  { canvas: 320, quality: 52, fps: 8, frac: 0.4 }
].map((preset) => ({ ...preset, durationSeconds: Math.max(1, Math.round(STICKER_DURATION_SECONDS * preset.frac)) }));

export function buildStickerExif(author, title) {
  const json = Buffer.from(JSON.stringify({
    'sticker-pack-id': 'com.iro.wabot',
    'sticker-pack-name': title,
    'sticker-pack-publisher': author,
    emojis: [':3']
  }), 'utf8');
  const header = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  header.writeUIntLE(json.length, 14, 4);
  return Buffer.concat([header, json]);
}

export async function applyStickerMetadata(input, {
  author = DEFAULT_STICKER_AUTHOR, title, fallbackTitle = DEFAULT_STICKER_TITLE
} = {}) {
  const image = new webp.Image();
  await image.load(input);
  image.exif = buildStickerExif(author || DEFAULT_STICKER_AUTHOR, title || fallbackTitle);
  return image.save(null);
}

export async function makeSticker(media, { author, title, tools, quality = 100, px, blur, crop = false, animated, speed = 1, startSec = 0, endSec }) {
  animated ??= await isAnimatedMedia(media);
  // A still webp that only carries the isAnimated flag (e.g. a static sound sticker) must render as
  // a still: the animated/ffmpeg path can't build frames from one static image, so -q/-px/-blur
  // would fail and the sticker (with its audio) would be lost. Trust the webp's real content.
  if (animated && isWebpMedia(media) && !(await isAnimatedWebpPath(media.path))) animated = false;
  const metadata = { author, title };
  const untouched = quality === 100 && (px == null || px >= 100) && (blur == null || blur >= 100);
  if (media.type === 'stickerMessage' && isWebpMedia(media) && untouched && speed === 1 && !startSec && endSec === undefined) {
    const image = new webp.Image();
    await image.load(media.path);
    const duration = image.frames?.reduce((ms, frame) => ms + normalizeFrameDelay(frame.delay), 0) || 0;
    // Terima stiker webp yang sudah pas: sisi terpanjang <=512, kedua sisi genap (non-persegi ok),
    // durasi dalam batas, ukuran aman. Tak perlu di-reencode.
    const fits = image.width > 0 && image.height > 0
      && Math.max(image.width, image.height) <= 512
      && image.width % 2 === 0 && image.height % 2 === 0
      && (!crop || image.width === image.height);
    if (fits && duration <= STICKER_DURATION_SECONDS * 1000
        && (await fs.stat(media.path)).size <= STICKER_MAX_BYTES) {
      const sticker = await applyStickerMetadata(media.path, metadata);
      if (sticker.length <= STICKER_MAX_BYTES) return sticker;
    }
  }
  // A video source (mp4 from GIPHY/KLIPY, a WhatsApp video or GIF message) is already lossy: a
  // lossless animated WebP of it is many times over the size limit and slow to encode (most of the
  // time of a GIF sticker), so it starts at the best lossy preset instead.
  const videoSource = animated && isVideoMedia(media);
  const presets = stickerPresets(animated, quality)
    .filter((preset) => !(videoSource && preset.lossless))
    .map((preset) => ({ ...preset, px, blur, square: crop }));
  let smallestOversize = Infinity;
  let lastError = null;

  for (const preset of presets) {
    const temp = [];
    try {
      const rawSticker = makeTempPath('sticker', '.webp');
      temp.push(rawSticker);
      if (animated) await renderAnimatedStickerWebp(media, rawSticker, tools, {
        ...preset, speed, startSec,
        durationSeconds: Math.min(speed !== 1 || startSec || endSec !== undefined ? STICKER_DURATION_SECONDS : preset.durationSeconds,
          endSec === undefined ? Infinity : (endSec - startSec) / speed)
      });
      else await renderStaticStickerWebp(media, rawSticker, preset);

      const sticker = await applyStickerMetadata(rawSticker, metadata);
      if (sticker.length <= STICKER_MAX_BYTES) return sticker;
      smallestOversize = Math.min(smallestOversize, sticker.length);
    } catch (error) {
      lastError = error;
    } finally {
      await cleanupFiles(temp);
    }
  }

  if (Number.isFinite(smallestOversize)) {
    throw new Error(`Sticker hasil konversi masih terlalu besar (${formatStickerBytes(smallestOversize)}). Coba URL/media yang lebih pendek atau lebih kecil.`);
  }
  throw lastError || new Error('Sticker gagal dibuat.');
}

async function renderStaticStickerWebp(media, outPath, preset) {
  const meta = await sharp(media.path, { animated: false }).metadata();
  const { width, height } = stickerTarget(meta.width, meta.height, preset.canvas, preset.square);
  let image = sharp(media.path, { animated: false })
    .resize(width, height, { fit: preset.square ? 'cover' : 'fill' });
  image = await pixelateAndBlur(image, preset);
  if (preset.jpegQuality) image = await crushBitrateRelative(image, preset.stickerQuality);
  await image
    .webp(preset.lossless
      ? { lossless: true, effort: 6 }
      : { quality: preset.quality, alphaQuality: 100, effort: 6 })
    .toFile(outPath);
}

// Low q = low bitrate, not fewer pixels: the colour channels go through a JPEG at that quality
// while the alpha channel stays sharp. Real codecs bottom out (big black-on-white text survives
// even their worst setting), so below q=35 the 8x8 DCT blocks are also starved first: only the
// lowest frequencies survive, coarsely quantised, which is what a near-zero bitrate looks like.
async function crushBitrate(image, jpegQuality, quality = jpegQuality) {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: 4 };
  const alpha = await sharp(data, { raw }).extractChannel(3).raw().toBuffer();
  if (quality < 35) starveDctBlocks(data, info.width, info.height, quality);
  // The very bottom gets re-compressed a few times (generation loss) so q=1 is truly wrecked.
  const passes = jpegQuality <= 3 ? 3 : jpegQuality <= 10 ? 2 : 1;
  let jpeg = await sharp(data, { raw }).removeAlpha()
    .jpeg({ quality: jpegQuality, chromaSubsampling: '4:2:0' }).toBuffer();
  for (let pass = 1; pass < passes; pass += 1) {
    jpeg = await sharp(jpeg).jpeg({ quality: jpegQuality, chromaSubsampling: '4:2:0' }).toBuffer();
  }
  return sharp(jpeg).joinChannel(alpha, { raw: { width: info.width, height: info.height, channels: 1 } });
}

// Guess the source's CURRENT effective linear resolution: the smallest box it can be shrunk into
// and nearest-upscaled back from without losing anything (MSE within epsilon). A sharp 512px image
// reads as ~512; one already pixelated to 8x8 blocks reads as ~8. -px uses this so each pass shrinks
// relative to the last, letting repeated `-px 1` march all the way down to a single pixel.
async function effectiveResolution(data, raw) {
  const dim = Math.max(raw.width, raw.height);
  const ref = await sharp(data, { raw }).removeAlpha().raw().toBuffer();
  let best = dim;
  for (let k = dim; k >= 1; k = Math.floor(k / 1.3)) {
    const kw = Math.max(1, Math.round(raw.width * k / dim));
    const kh = Math.max(1, Math.round(raw.height * k / dim));
    if (kw === raw.width && kh === raw.height) continue;
    const small = await sharp(data, { raw }).resize(kw, kh, { fit: 'fill' }).raw().toBuffer();
    const back = await sharp(small, { raw: { width: kw, height: kh, channels: 4 } })
      .resize(raw.width, raw.height, { fit: 'fill', kernel: 'nearest' }).removeAlpha().raw().toBuffer();
    let sum = 0;
    for (let i = 0; i < ref.length; i += 1) { const d = ref[i] - back[i]; sum += d * d; }
    if (sum / ref.length <= 6) best = k; else break;
  }
  return best;
}

// Blur 1-100 -> Gaussian sigma. 100 = none (skipped), 1 = heavy. Re-running blurs more each time.
export function stickerBlurSigma(blur) {
  const b = Math.min(100, Math.max(1, Number(blur)));
  return 0.3 + (100 - b) / 99 * 18;
}

// -px pixelates relative to the source's current detail; -blur applies a Gaussian. Both keep the
// sticker at its canvas size (no change to WhatsApp's 512px box): -px just makes the pixels bigger.
export async function pixelateAndBlur(image, { px, blur } = {}) {
  const wantPx = px != null && px < 100;
  const wantBlur = blur != null && blur < 100;
  if (!wantPx && !wantBlur) return image;
  let { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const raw = { width, height, channels: 4 };
  if (wantPx) {
    const dim = Math.max(width, height);
    const source = await effectiveResolution(data, raw);
    const k = Math.max(1, Math.min(dim, Math.round(source * px / 100)));
    const kw = Math.max(1, Math.round(width * k / dim));
    const kh = Math.max(1, Math.round(height * k / dim));
    if (kw < width || kh < height) {
      const small = await sharp(data, { raw }).resize(kw, kh, { fit: 'fill' }).raw().toBuffer();
      data = await sharp(small, { raw: { width: kw, height: kh, channels: 4 } })
        .resize(width, height, { fit: 'fill', kernel: 'nearest' }).raw().toBuffer();
    }
  }
  let out = sharp(data, { raw });
  if (wantBlur) out = out.blur(stickerBlurSigma(blur));
  return out;
}

// Relative crush: q is a FRACTION of whatever the source already is, not an absolute target.
// We measure the source's own colour detail (a near-clean JPEG of it) and aim for q% of that,
// so q=99 ~= the source, q=1 ~= 1% of it. Re-crushing an already-small sticker measures its now
// smaller detail again and shrinks it further, instead of re-encoding at a fixed quality and
// landing back on the same image (which is why `-q 1` on a `-q 1` sticker used to be identical).
// To keep dropping below the JPEG floor while staying 512px, the colour detail is also pixelated
// (down- then up-scaled) on the lowest rungs; the alpha channel stays sharp throughout.
async function crushBitrateRelative(image, quality) {
  const fraction = Math.min(0.99, Math.max(0.0001, Number(quality) / 100));
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const raw = { width, height, channels: 4 };
  const color3 = { width, height, channels: 3 };
  const pixels = width * height;
  const alpha = await sharp(data, { raw }).extractChannel(3).raw().toBuffer();
  const baseColor = await sharp(data, { raw }).removeAlpha().raw().toBuffer();
  // How much colour information the source actually carries right now.
  const reference = (await sharp(baseColor, { raw: color3 })
    .jpeg({ quality: 92, chromaSubsampling: '4:2:0' }).toBuffer()).length;
  const target = Math.max(1, Math.round(reference * fraction));

  const trial = async ({ jpegQuality, starve, passes, shrink }) => {
    let color = baseColor;
    if (shrink && shrink < width) {
      const sw = shrink;
      const sh = Math.max(1, Math.round(height * shrink / width));
      const small = await sharp(baseColor, { raw: color3 }).resize(sw, sh, { fit: 'fill' }).raw().toBuffer();
      color = await sharp(small, { raw: { width: sw, height: sh, channels: 3 } })
        .resize(width, height, { fit: 'fill' }).raw().toBuffer();
    }
    if (starve != null) {
      const four = Buffer.alloc(pixels * 4);
      for (let i = 0; i < pixels; i += 1) {
        four[i * 4] = color[i * 3]; four[i * 4 + 1] = color[i * 3 + 1]; four[i * 4 + 2] = color[i * 3 + 2];
      }
      starveDctBlocks(four, width, height, starve);
      color = Buffer.from(color);
      for (let i = 0; i < pixels; i += 1) {
        color[i * 3] = four[i * 4]; color[i * 3 + 1] = four[i * 4 + 1]; color[i * 3 + 2] = four[i * 4 + 2];
      }
    }
    let jpeg = await sharp(color, { raw: color3 }).jpeg({ quality: jpegQuality, chromaSubsampling: '4:2:0' }).toBuffer();
    for (let pass = 1; pass < passes; pass += 1) {
      jpeg = await sharp(jpeg).jpeg({ quality: jpegQuality, chromaSubsampling: '4:2:0' }).toBuffer();
    }
    return jpeg;
  };

  // Gentle -> brutal; every rung produces fewer bytes than the one before it. Take the first that
  // meets the target. Below the JPEG floor we pixelate the colour harder while keeping 512px.
  const ladder = [];
  for (const jpegQuality of [92, 80, 70, 60, 50, 42, 34, 26, 18, 12, 8, 5, 3, 2, 1]) {
    ladder.push({ jpegQuality, starve: jpegQuality < 35 ? jpegQuality : null,
      passes: jpegQuality <= 3 ? 3 : jpegQuality <= 10 ? 2 : 1 });
  }
  for (const shrink of [320, 256, 192, 144, 112, 88, 64, 48, 36, 24]) {
    ladder.push({ jpegQuality: 2, starve: 2, passes: 2, shrink });
  }

  let chosen = null;
  for (const rung of ladder) {
    chosen = await trial(rung);
    if (chosen.length <= target) break;
  }
  return sharp(chosen).joinChannel(alpha, { raw: { width, height, channels: 1 } });
}

const DCT_TABLES = new Map();
function dctTable(n) {
  if (!DCT_TABLES.has(n)) {
    DCT_TABLES.set(n, Array.from({ length: n }, (_, u) => Float64Array.from({ length: n }, (__, x) => (
      (u === 0 ? Math.sqrt(1 / n) : Math.sqrt(2 / n)) * Math.cos(((2 * x + 1) * u * Math.PI) / (2 * n))
    ))));
  }
  return DCT_TABLES.get(n);
}

// Low-pass through an orthonormal n x n DCT: only coefficients with u, v < keep are ever computed
// (the rest would be zeroed anyway), so it costs ~n*n*keep per block instead of n^3.
function lowPassBlock(block, n, keep, limit, step) {
  const c = dctTable(n);
  const tmp = new Float64Array(n * keep);
  for (let y = 0; y < n; y += 1) {
    for (let u = 0; u < keep; u += 1) {
      let sum = 0;
      for (let x = 0; x < n; x += 1) sum += block[y * n + x] * c[u][x];
      tmp[y * keep + u] = sum;
    }
  }
  const coeffs = new Float64Array(keep * keep);
  for (let v = 0; v < keep; v += 1) {
    for (let u = 0; u + v < limit && u < keep; u += 1) {
      let sum = 0;
      for (let y = 0; y < n; y += 1) sum += tmp[y * keep + u] * c[v][y];
      coeffs[v * keep + u] = Math.round(sum / step) * step;
    }
  }
  const rows = new Float64Array(keep * n);
  for (let v = 0; v < keep; v += 1) {
    for (let x = 0; x < n; x += 1) {
      let sum = 0;
      for (let u = 0; u < keep; u += 1) sum += coeffs[v * keep + u] * c[u][x];
      rows[v * n + x] = sum;
    }
  }
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      let sum = 0;
      for (let v = 0; v < keep; v += 1) sum += c[v][y] * rows[v * n + x];
      block[y * n + x] = sum;
    }
  }
}

// Starves each block of its high frequencies: keeps coefficients with u+v < keep (chroma one less),
// quantised by `step`. Blocks grow at the bottom like modern codecs' macroblocks (8 -> 16 -> 32 px),
// so even soft, already-smooth content turns into smeared blobs. In place on RGBA.
export function starveDctBlocks(data, width, height, quality) {
  const t = Math.min(1, Math.max(0, (quality - 1) / 34));
  const n = quality <= 8 ? 32 : quality <= 20 ? 16 : 8;
  const keep = 2 + Math.round(4 * t);
  const step = Math.round((96 - 72 * t) * (n / 8));
  const planes = [new Float64Array(width * height), new Float64Array(width * height), new Float64Array(width * height)];
  for (let i = 0; i < width * height; i += 1) {
    const r = data[i * 4]; const g = data[i * 4 + 1]; const b = data[i * 4 + 2];
    planes[0][i] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
    planes[1][i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
    planes[2][i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
  }
  const block = new Float64Array(n * n);
  for (const [index, plane] of planes.entries()) {
    const limit = index === 0 ? keep : Math.max(1, keep - 1);
    const planeStep = index === 0 ? step : step * 1.5;
    for (let by = 0; by < height; by += n) {
      for (let bx = 0; bx < width; bx += n) {
        for (let y = 0; y < n; y += 1) {
          for (let x = 0; x < n; x += 1) {
            block[y * n + x] = plane[Math.min(height - 1, by + y) * width + Math.min(width - 1, bx + x)];
          }
        }
        lowPassBlock(block, n, keep, limit, planeStep);
        for (let y = 0; y < n && by + y < height; y += 1) {
          for (let x = 0; x < n && bx + x < width; x += 1) plane[(by + y) * width + bx + x] = block[y * n + x];
        }
      }
    }
  }
  const clamp = (value) => Math.max(0, Math.min(255, Math.round(value)));
  for (let i = 0; i < width * height; i += 1) {
    const luma = planes[0][i] + 128; const cb = planes[1][i]; const cr = planes[2][i];
    data[i * 4] = clamp(luma + 1.402 * cr);
    data[i * 4 + 1] = clamp(luma - 0.344136 * cb - 0.714136 * cr);
    data[i * 4 + 2] = clamp(luma + 1.772 * cb);
  }
}

async function renderAnimatedStickerWebp(media, outPath, tools, preset) {
  const wantPixelateBlur = (preset.px != null && preset.px < 100) || (preset.blur != null && preset.blur < 100);
  if (await isAnimatedWebpMedia(media)) {
    await animatedWebpToStickerWebp(media.path, outPath, {
      canvas: preset.canvas,
      quality: preset.quality,
      lossless: wantPixelateBlur ? false : preset.lossless,
      jpegQuality: preset.jpegQuality,
      stickerQuality: preset.stickerQuality,
      px: preset.px,
      blur: preset.blur,
      square: preset.square,
      maxDurationMs: preset.durationSeconds * 1000,
      speed: preset.speed,
      startMs: Math.round((preset.startSec ?? 0) * 1000),
      fps: preset.fps
    });
    return;
  }

  if (!tools.ffmpeg) throw new Error('FFmpeg belum tersedia. Install FFmpeg untuk membuat sticker bergerak.');
  const encodeArgs = preset.lossless
    ? ['-lossless', '1']
    : ['-quality', String(preset.quality)];
  const size = preset.canvas;
  let input = media.path;
  let crop = media.crop;
  let { speed, startSec } = preset;
  const temp = [];
  try {
    if (preset.videoKbps) {
      input = makeTempPath('sticker-lowbitrate', '.mp4');
      temp.push(input);
      await encodeLowBitrateVideo(tools, media, input, preset);
      crop = null;
      speed = 1;
      startSec = 0;
    }
    if (!preset.jpegQuality && !wantPixelateBlur) {
      await encodeAnimatedStickerWebp(tools, input, outPath, { ...preset, crop, size, encodeArgs, speed, startSec });
      return;
    }
    // Then crush/pixelate/blur every frame like a still so animated stickers match the image path.
    const frames = makeTempPath('sticker-frames', '.webp');
    temp.push(frames);
    await encodeAnimatedStickerWebp(tools, input, frames, {
      ...preset, crop, size, speed, startSec, encodeArgs: ['-lossless', '1', '-compression_level', '0']
    });
    await animatedWebpToStickerWebp(frames, outPath, {
      canvas: preset.canvas,
      quality: preset.quality,
      jpegQuality: preset.jpegQuality,
      stickerQuality: preset.stickerQuality,
      px: preset.px,
      blur: preset.blur,
      maxDurationMs: preset.durationSeconds * 1000
    });
  } finally {
    await cleanupFiles(temp);
  }
}

// Video bitrate for q (1-99): q=99 ~4 Mbps (clean), q=50 ~120 kbps, q=1 = 4 kbps (pure mush).
export function stickerVideoKbps(quality) {
  const q = Math.min(99, Math.max(1, Number(quality)));
  return Math.max(4, Math.round(4 * 1000 ** ((q - 1) / 98)));
}

// Pre-encode the clip at the requested bitrate (same resolution) so the sticker shows real
// compression artifacts; libx264 first, mpeg4 when the build has no x264.
async function encodeLowBitrateVideo(tools, media, outPath, preset) {
  const kbps = preset.videoKbps;
  const filters = [
    media.crop ? `crop=${media.crop}` : null,
    preset.speed !== 1 ? `settb=AVTB,setpts=(PTS-STARTPTS)/${preset.speed}` : null,
    `fps=${preset.fps}`,
    ffmpegStickerScale(preset.canvas, preset.square),
    'format=yuv420p'
  ].filter(Boolean);
  const base = ['-y', ...(preset.startSec ? ['-ss', String(preset.startSec)] : []),
    '-i', media.path, '-t', String(preset.durationSeconds), '-vf', filters.join(','), '-an'];
  const rate = ['-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`];
  try {
    await runTool(tools.ffmpeg, [...base, '-c:v', 'libx264', '-preset', 'veryfast', ...rate,
      '-x264-params', 'qpmax=51:no-deblock=1', outPath], { timeout: 120_000 });
  } catch {
    await runTool(tools.ffmpeg, [...base, '-c:v', 'mpeg4', ...rate, '-qmax', '31', outPath], { timeout: 120_000 });
  }
}

async function encodeAnimatedStickerWebp(tools, input, outPath, { crop, size, encodeArgs, speed = 1, startSec, ...preset }) {
  const filters = [
    crop ? `crop=${crop}` : null,
    speed !== 1 ? `settb=AVTB,setpts=(PTS-STARTPTS)/${speed}` : null,
    `fps=${preset.fps}`,
    ffmpegStickerScale(size, preset.square),
    'format=rgba'
  ].filter(Boolean);
  await runTool(tools.ffmpeg, [
    '-y',
    ...(startSec ? ['-ss', String(startSec)] : []),
    '-i', input,
    '-t', String(preset.durationSeconds),
    '-vf', filters.join(','),
    '-loop', '0',
    '-an',
    '-fps_mode', 'passthrough',
    '-c:v', 'libwebp_anim',
    '-pix_fmt', 'yuva420p',
    ...encodeArgs,
    outPath
  ], { timeout: 120_000 });
}

// Social clips are often a square/portrait video letterboxed into 16:9 with black bars.
// Returns an ffmpeg crop ("w:h:x:y") that removes them, or null when there is nothing worth cutting.
export async function detectBlackBars(tools, videoPath, { seconds = 6, run = runTool } = {}) {
  if (!tools?.ffmpeg || !videoPath) return null;
  let stderr = '';
  try {
    ({ stderr } = await run(tools.ffmpeg, [
      '-hide_banner', '-t', String(seconds), '-i', videoPath,
      '-an', '-vf', 'fps=5,cropdetect=limit=24:round=2:reset=0',
      '-f', 'null', '-'
    ], { timeout: 60_000 }));
  } catch (error) {
    stderr = String(error?.stderr || '');
    if (!stderr.includes('crop=')) return null;
  }
  return parseCropDetect(stderr);
}

export function parseCropDetect(stderr) {
  const text = String(stderr || '');
  const crops = [...text.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
  if (!crops.length) return null;
  const [, w, h, x, y] = crops.at(-1).map(Number);
  const stream = text.match(/Stream #[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/);
  if (!stream) return null;
  let width = Number(stream[1]);
  let height = Number(stream[2]);
  if (/rotation of -?(?:90|270)(?:\.0+)? degrees/.test(text)) [width, height] = [height, width];
  if (w < 32 || h < 32 || w > width || h > height) return null;
  // Ignore tiny trims (noise/compression at the edges); only cut real bars.
  if (w * h > width * height * 0.96) return null;
  return `${w}:${h}:${x}:${y}`;
}

function stickerPresets(animated, requestedQuality) {
  const quality = normalizeStickerQuality(requestedQuality);
  const webpQuality = stickerWebpQuality(quality);
  const lossless = quality === 100;
  const jpegQuality = lossless ? undefined : stickerJpegQuality(quality);
  const videoKbps = lossless ? undefined : stickerVideoKbps(quality);
  const primary = animated
    ? { canvas: 512, quality: webpQuality, fps: 15, durationSeconds: STICKER_DURATION_SECONDS, lossless, jpegQuality, videoKbps, stickerQuality: quality }
    : { canvas: 512, quality: webpQuality, lossless, jpegQuality, stickerQuality: quality };
  const fallbacks = animated ? ANIMATED_STICKER_FALLBACKS : STATIC_STICKER_FALLBACKS;
  const presets = [primary];
  for (const fallback of fallbacks) {
    const preset = {
      ...fallback,
      quality: Math.min(webpQuality, fallback.quality),
      lossless: false,
      jpegQuality,
      stickerQuality: quality,
      videoKbps: animated ? videoKbps : undefined
    };
    const duplicate = presets.some((item) => item.canvas === preset.canvas
      && item.quality === preset.quality
      && item.fps === preset.fps
      && item.durationSeconds === preset.durationSeconds
      && item.lossless === preset.lossless
      && item.jpegQuality === preset.jpegQuality);
    if (!duplicate) presets.push(preset);
  }
  return presets;
}

export const STICKER_QUALITY_RANGE = '-q 1-99 (q=1-99, 99 paling bagus, 1 paling jelek)';

// q=1-99 lowers the bitrate (compression), never the resolution; 100 is the untouched default.
export function normalizeStickerQuality(value) {
  const quality = Number(value);
  if (!Number.isFinite(quality) || quality < 1 || quality > 100) {
    throw new UserInputError(`Kualitas sticker harus ${STICKER_QUALITY_RANGE}.`);
  }
  return quality;
}

// With a bitrate pass the WebP stays at >= 80 so its own smoothing doesn't blur the JPEG blocks away.
// Validates a user q value (1-99) from any sticker command.
export function parseQualityValue(value) {
  const text = String(value ?? '');
  const quality = Number(text);
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) || quality < 1 || quality > 99) {
    throw new UserInputError(`Kualitas sticker harus ${STICKER_QUALITY_RANGE}, mis. -q 50 atau -q 1.`);
  }
  return quality;
}

export const STICKER_PIXEL_RANGE = '-px 1-100 (100 = tajam, makin rendah makin kotak; relatif ke sumber, -px 1 bisa diulang sampai 1 piksel)';
export const STICKER_BLUR_RANGE = '-blur 1-100 (100 = tanpa blur, makin rendah makin blur)';

// -px 1-100: pixelation relative to the source's CURRENT effective resolution, so re-running -px 1
// keeps shrinking it (toward a single pixel), the same way -q keeps lowering the bitrate.
export function parsePixelValue(value) {
  const text = String(value ?? '');
  const px = Number(text);
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) || px < 1 || px > 100) {
    throw new UserInputError(`Pixel sticker harus ${STICKER_PIXEL_RANGE}, mis. -px 50 atau -px 1.`);
  }
  return px;
}

// -blur 1-100: 100 = no blur, 1 = heaviest blur. Re-running compounds (Gaussian on Gaussian).
export function parseBlurValue(value) {
  const text = String(value ?? '');
  const blur = Number(text);
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) || blur < 1 || blur > 100) {
    throw new UserInputError(`Blur sticker harus ${STICKER_BLUR_RANGE}, mis. -blur 50 atau -blur 1.`);
  }
  return blur;
}

// Pulls one "q=<1-99>" out of free text; quality is 100 (untouched) when absent.
export function extractQualityArg(input) {
  const { flags, positional } = readCommandFlags(input, { values: ['q'], legacyEquals: ['q'] });
  return {
    quality: flags.q === undefined ? 100 : parseQualityValue(flags.q),
    rest: positional.map(({ raw }) => raw).join(' ')
  };
}

// Applies q (1-99) to a finished sticker (static or animated), keeping its pack EXIF.
// Used by commands that build their sticker elsewhere (smeme, stext, stimpa).
export async function crushStickerBuffer(buffer, quality, { speed = 1 } = {}) {
  const q = Number(quality);
  const crush = Number.isFinite(q) && q < 100;
  if (!crush && speed === 1) return buffer;
  const source = new webp.Image();
  await source.load(buffer);
  if (!crush && !source.hasAnim) return buffer;
  const jpegQuality = crush ? stickerJpegQuality(q) : undefined;
  const exif = source.exif;
  const input = makeTempPath('crush-src', '.webp');
  const output = makeTempPath('crush-out', '.webp');
  try {
    await fs.writeFile(input, buffer);
    let smallest = null;
    for (const [index, webpQuality] of [crush ? stickerWebpQuality(q) : 90, 60, 40].entries()) {
      if (source.hasAnim) {
        await animatedWebpToStickerWebp(input, output, {
          canvas: Math.max(source.width, source.height),
          quality: webpQuality,
          jpegQuality,
          stickerQuality: q,
          maxDurationMs: speed === 1 ? Infinity : STICKER_DURATION_SECONDS * 1000,
          speed,
          fps: [15, 12, 8][index]
        });
      } else {
        await (await crushBitrateRelative(sharp(buffer), q))
          .webp({ quality: webpQuality, alphaQuality: 100, effort: 6 }).toFile(output);
      }
      const image = new webp.Image();
      await image.load(output);
      if (exif) image.exif = exif;
      const result = await image.save(null);
      if (result.length <= STICKER_MAX_BYTES) return result;
      if (!smallest || result.length < smallest.length) smallest = result;
    }
    if (speed !== 1 && source.hasAnim) throw new UserInputError('Stiker dengan kecepatan ini masih terlalu besar. Coba -q 50 atau kecepatan lain.');
    return smallest.length < buffer.length ? smallest : buffer;
  } finally {
    await cleanupFiles([input, output]);
  }
}

export function stickerWebpQuality(quality) {
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  return q >= 100 ? 100 : Math.max(80, q);
}

// JPEG pass for stills/frames; squared below 50 so the bottom end gets ugly fast (q=1 -> 1).
export function stickerJpegQuality(quality) {
  const q = Math.min(99, Math.max(1, Number(quality)));
  const value = q >= 50 ? q : 1 + 49 * ((q - 1) / 49) ** 2;
  return Math.max(1, Math.round(value));
}

function formatStickerBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'unknown';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

const SMEME_POSITION_FLAGS = new Map([
  ['up', 'top'], ['top', 'top'], ['atas', 'top'],
  ['down', 'bottom'], ['bottom', 'bottom'], ['bawah', 'bottom']
]);

function smemePositionOf(word, { bare }) {
  const value = String(word || '').toLowerCase();
  if (value.startsWith('-')) return SMEME_POSITION_FLAGS.get(value.replace(/^-+/, '')) || null;
  return bare ? SMEME_POSITION_FLAGS.get(value) || null : null;
}

const SMEME_FORMAT = 'Format: ,smeme -up <teks> -bottom <teks> [-q 1-99]\nAtau: ,smeme up <teks> / ,smeme down <teks>';

// ,smeme -up <atas> -bottom <bawah> [q]; the legacy "up <text>" / "down <text>" form still works.
export function parseSmemeArgs(args) {
  const raw = Array.isArray(args) ? args.map((word) => /\s/.test(word) ? JSON.stringify(word) : word).join(' ') : args;
  const { flags, positional: words } = readCommandFlags(raw, { values: ['q'], legacyEquals: ['q'] });
  let quality = flags.q === undefined ? 100 : parseQualityValue(flags.q);
  if (!flags.q && words.length > 1 && !words.at(-1).quoted && !words.at(-1).literal && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(words.at(-1).value)) {
    quality = parseQualityValue(words.pop().value);
  }

  const texts = { top: [], bottom: [] };
  let current = null;
  for (const [index, word] of words.entries()) {
    const position = !word.quoted && !word.literal && smemePositionOf(word.value, { bare: index === 0 });
    if (position) {
      if (texts[position].length || current === position) throw new UserInputError(`Posisi ${word.value} hanya boleh ditulis satu kali.`);
      if (current && !texts[current].length) throw new UserInputError('Teks smeme wajib diisi.');
      current = position;
      continue;
    }
    if (!current) throw new UserInputError(SMEME_FORMAT);
    texts[current].push(word.value);
  }
  if (!current) throw new UserInputError(SMEME_FORMAT);
  const top = texts.top.join(' ').trim();
  const bottom = texts.bottom.join(' ').trim();
  if (!texts[current].length || (!top && !bottom)) throw new UserInputError('Teks smeme wajib diisi.');
  return {
    top,
    bottom,
    quality,
    canvasSize: SMEME_STYLE.baseSize
  };
}

export async function makeSmemeSticker(media, { author, title, tools, smeme }) {
  if (!smeme) throw new Error('Argumen smeme tidak valid.');
  await fs.access(IMPACT_FONT).catch(() => {
    throw new Error('Font Impact belum tersedia. Jalankan npm run setup:font -- --impact-only.');
  });
  const metadata = { author, title };
  const animated = await isAnimatedMedia(media);
  const sticker = animated
    ? await makeAnimatedSmemeSticker(media, { metadata, tools, smeme })
    : await makeStaticSmemeSticker(media, { metadata, smeme });
  const result = await crushStickerBuffer(sticker, smeme.quality);
  if (result.length > STICKER_MAX_BYTES) throw new UserInputError('Stiker meme masih terlalu besar. Coba sumber yang lebih pendek atau turunkan -q.');
  return result;
}

async function makeStaticSmemeSticker(media, { metadata, smeme }) {
  const temp = [];
  try {
    const rawSticker = makeTempPath('smeme', '.webp');
    temp.push(rawSticker);
    const canvas = smeme.canvasSize;
    const meta = await sharp(media.path).metadata();
    const swap = Number(meta.orientation) >= 5; // EXIF 5-8 tukar sisi setelah auto-orient
    const target = fitStickerDimensions(swap ? meta.height : meta.width, swap ? meta.width : meta.height, canvas);
    const { data, info } = await sharp(media.path)
      .rotate()
      .resize(target.width, target.height, { fit: 'fill' })
      .toColourspace('srgb')
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const bounds = visibleSmemeBounds(data, info.width, info.height);
    const overlays = await makeSmemeOverlays(smeme, bounds || info);
    const image = sharp(data, { raw: info });
    await (overlays.length ? image.composite(overlays) : image)
      .webp({ quality: SMEME_STYLE.webpQuality })
      .toFile(rawSticker);

    return await applyStickerMetadata(rawSticker, metadata);
  } finally {
    await cleanupFiles(temp);
  }
}

async function makeAnimatedSmemeSticker(media, { metadata, tools, smeme }) {
  const tempDir = await fs.mkdtemp(path.join(TEMP_DIR, 'smeme-frames-'));
  const canvas = smeme.canvasSize;
  try {
    const frames = [];
    let bounds;
    let target = null; // dimensi non-persegi, ditetapkan dari frame pertama
    const addFrame = async (image, delay) => {
      if (!target) {
        const meta = await image.metadata();
        target = fitStickerDimensions(meta.width, meta.height, canvas);
      }
      const { data, info } = await image.resize(target.width, target.height, { fit: 'fill' })
        .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      bounds = visibleSmemeBounds(data, info.width, info.height, bounds);
      const file = path.join(tempDir, `canvas-${frames.length}.png`);
      await sharp(data, { raw: info }).png().toFile(file);
      frames.push({ file, delay });
    };

    if (await isAnimatedWebpMedia(media)) {
      const { width, height, frames: decoded } = await decodeAnimatedWebpFrames(media.path);
      for (const { data, delay } of decoded) await addFrame(sharp(data, {
        raw: { width, height, channels: 4 }
      }), delay);
    } else {
      if (!tools?.ffmpeg) throw new Error('FFmpeg belum tersedia. Smeme bergerak butuh FFmpeg.');
      const fps = SMEME_STYLE.fps;
      await runTool(tools.ffmpeg, [
        '-y', '-i', media.path, '-t', String(SMEME_STYLE.maxDurationSeconds),
        '-vf', `fps=${fps},format=rgba,${ffmpegFitScale(canvas)}:flags=lanczos`,
        '-an', '-threads', '1', path.join(tempDir, 'source-%04d.png')
      ]);
      const names = (await fs.readdir(tempDir)).filter((name) => /^source-\d+\.png$/.test(name)).sort();
      for (const [index, name] of names.entries()) {
        const delay = Math.round((index + 1) * 1000 / fps) - Math.round(index * 1000 / fps);
        await addFrame(sharp(path.join(tempDir, name)), delay);
      }
    }
    if (!frames.length) throw new UserInputError('Frame smeme bergerak tidak ditemukan.');

    const overlays = await makeSmemeOverlays(smeme, bounds || target || { width: canvas, height: canvas });
    const rawSticker = path.join(tempDir, 'smeme.webp');
    const requested = smeme.quality < 100;
    const presets = requested ? [[90, 1]] : [[90, 1], [82, 1], [72, 1], [72, 2], [62, 2], [52, 3]];
    for (const [quality, step] of presets) {
      const encoded = [];
      for (let index = 0; index < frames.length; index += step) {
        const image = sharp(frames[index].file);
        const buffer = await (overlays.length ? image.composite(overlays) : image)
          .webp({ quality, alphaQuality: 100, effort: 4 }).toBuffer();
        const delay = frames.slice(index, index + step).reduce((sum, frame) => sum + frame.delay, 0);
        encoded.push(await webp.Image.generateFrame({ buffer, delay, blend: false, dispose: false }));
      }
      await webp.Image.save(rawSticker, {
        width: (target || { width: canvas }).width, height: (target || { height: canvas }).height,
        frames: encoded, bgColor: [0, 0, 0, 0], loops: 0
      });
      const sticker = await applyStickerMetadata(rawSticker, metadata);
      if (requested || sticker.length <= STICKER_MAX_BYTES) return sticker;
    }
    throw new UserInputError('Stiker meme masih terlalu besar. Coba sumber yang lebih pendek atau pakai -q.');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

export async function reverseSticker(media, tools) {
  const animated = await isAnimatedMedia(media);
  const outPath = makeTempPath('reverse-sticker', animated && tools.ffmpeg ? '.mp4' : animated ? '.gif' : '.png');
  try {
    if (animated) {
      if (tools.ffmpeg) {
        await animatedWebpToGifPlaybackVideo(media.path, outPath, tools);
        return {
          buffer: await fs.readFile(outPath),
          mimetype: 'video/mp4',
          fileName: 'sticker.mp4',
          gifPlayback: true
        };
      }
      await animatedWebpToGif(media.path, outPath, tools);
      return {
        buffer: await fs.readFile(outPath),
        mimetype: 'image/gif',
        fileName: 'sticker.gif'
      };
    }
    await sharp(media.path, { animated: false }).png().toFile(outPath);
    return {
      buffer: await fs.readFile(outPath),
      mimetype: 'image/png',
      fileName: 'sticker.png'
    };
  } finally {
    await cleanupFiles([outPath]);
  }
}

// Sound sticker -> regular MP4 with its audio. The visual loops until the audio ends.
// Download format for a sticker: animated -> GIF, static -> PNG.
export async function stickerToDownload(media, tools) {
  const animated = await isAnimatedMedia(media);
  const outPath = makeTempPath('sticker-download', animated ? '.gif' : '.png');
  try {
    if (animated) await animatedWebpToGif(media.path, outPath, tools);
    else await sharp(media.path, { animated: false }).png().toFile(outPath);
    return animated
      ? { buffer: await fs.readFile(outPath), mimetype: 'image/gif', ext: 'gif' }
      : { buffer: await fs.readFile(outPath), mimetype: 'image/png', ext: 'png' };
  } finally {
    await fs.rm(outPath, { force: true }).catch(() => {});
  }
}

export async function stickerToAudioVideo(media, audioPath, tools) {
  if (!tools?.ffmpeg) throw new Error('FFmpeg belum tersedia untuk mengubah stiker beraudio menjadi video.');
  const animated = await isAnimatedMedia(media);
  const visual = makeTempPath('sound-sticker-visual', animated ? '.mp4' : '.png');
  const outPath = makeTempPath('sound-sticker', '.mp4');
  try {
    if (animated) await animatedWebpToGifPlaybackVideo(media.path, visual, tools);
    else await sharp(media.path, { animated: false }).flatten({ background: '#ffffff' }).png().toFile(visual);
    // -shortest alone overshoots with looped inputs, so cut at the probed audio length.
    const seconds = tools.ffprobe
      ? Number(String((await runTool(tools.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', audioPath])).stdout).trim())
      : NaN;
    await runTool(tools.ffmpeg, [
      '-y',
      ...(animated ? ['-stream_loop', '-1', '-i', visual] : ['-loop', '1', '-framerate', '25', '-i', visual]),
      '-i', audioPath,
      '-map', '0:v:0', '-map', '1:a:0',
      ...(Number.isFinite(seconds) && seconds > 0 ? ['-t', seconds.toFixed(3)] : []),
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', animated ? 'animation' : 'stillimage',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest', '-movflags', '+faststart',
      outPath
    ]);
    return { buffer: await fs.readFile(outPath), mimetype: 'video/mp4', fileName: 'sticker.mp4' };
  } finally {
    await cleanupFiles([visual, outPath]);
  }
}

export async function isAnimatedMedia(media) {
  if (media?.node?.isAnimated) return true;
  if (isLikelyAnimated({ mimetype: media?.mimetype, fileName: media?.fileName || media?.path })) return true;
  if (!isWebpMedia(media)) return false;
  return isAnimatedWebpPath(media.path);
}

async function isAnimatedWebpMedia(media) {
  return isWebpMedia(media) && await isAnimatedWebpPath(media.path);
}

// Track the union of visible pixels so a caption stays put across animated frames.
function visibleSmemeBounds(data, width, height, previous) {
  let left = previous?.left ?? width;
  let top = previous?.top ?? height;
  let right = previous ? previous.left + previous.width : 0;
  let bottom = previous ? previous.top + previous.height : 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] < 16) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (right > left && bottom > top) {
    return { left, top, width: right - left, height: bottom - top };
  }
  return null;
}

async function makeSmemeOverlays(smeme, bounds) {
  const overlays = [];
  for (const [position, text] of [['up', smeme.top], ['down', smeme.bottom]]) {
    if (!text) continue;
    const overlay = await makeSmemeOverlay({ text, position }, bounds);
    if (overlay) overlays.push(overlay);
  }
  return overlays;
}

async function makeSmemeOverlay({ text, position }, { left = 0, top = 0, width, height }) {
  const padding = Math.min(
    Math.max(1, Math.round(Math.min(width, height) * SMEME_STYLE.paddingScale)),
    Math.floor((Math.min(width, height) - 1) / 2)
  );
  const maxWidth = width - 2 * padding;
  const maxHeight = Math.max(1, Math.round(height * SMEME_STYLE.maxTextBlockScale));
  const baseSize = Math.max(8, Math.round(Math.min(width, height * 2) * SMEME_STYLE.fontScale));
  const uppercase = text.toUpperCase();
  const { lines, size } = layoutSmemeText(uppercase, baseSize, maxWidth, maxHeight);
  const rendered = (await Promise.all(lines.map((line) => renderSmemeLine(line, size)))).filter(Boolean);
  if (!rendered.length) return null;

  const blockWidth = Math.max(...rendered.map((line) => line.width));
  const gap = Math.max(1, Math.round(size * 0.12));
  let blockHeight = 0;
  const layers = rendered.map((line) => {
    const layer = { input: line.input, left: Math.floor((blockWidth - line.width) / 2), top: blockHeight };
    blockHeight += line.height + gap;
    return layer;
  });
  blockHeight -= gap;
  const block = await sharp({
    create: { width: blockWidth, height: blockHeight, channels: 4, background: TRANSPARENT }
  }).composite(layers).png().toBuffer();
  const { data: input, info } = await sharp(block)
    .resize(maxWidth, maxHeight, { fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  return {
    input,
    left: left + Math.floor((width - info.width) / 2),
    top: position === 'up' ? top + padding : top + height - padding - info.height
  };
}

function layoutSmemeText(text, baseSize, maxWidth, maxHeight) {
  for (let size = baseSize; size >= 8; size -= 1) {
    const maxLines = Math.max(1, Math.min(SMEME_STYLE.maxLines, Math.floor(maxHeight / size)));
    const { lines, truncated } = wrapSmemeTextToWidth(text, maxWidth, size, maxLines);
    if (!truncated || size === 8) return { lines, size };
  }
}

async function renderSmemeLine(line, size) {
  let width = 0;
  const parts = [];
  for (const run of splitSmemeTextRuns(line)) {
    const emoji = run.type === 'emoji' && await readTwemojiSvg(run.codepoint);
    const leading = run.text.startsWith(' ') ? Math.round(size * 0.25) : 0;
    const trailing = run.text.endsWith(' ') ? Math.round(size * 0.25) : 0;
    if (!run.text.trim()) {
      width += leading;
      continue;
    }
    const part = emoji ? renderSmemeEmoji(emoji, size) : await renderSmemeGlyphs(run.text.trim(), size);
    if (!part) continue;
    parts.push({ ...part, left: width + leading });
    width += leading + part.width + trailing;
  }
  if (!parts.length) return null;

  const height = Math.max(...parts.map((part) => part.height));
  const input = await sharp({ create: { width, height, channels: 4, background: TRANSPARENT } })
    .composite(parts.map((part) => ({
      input: part.input,
      left: part.left,
      top: Math.floor((height - part.height) / 2)
    })))
    .png().toBuffer();
  return { input, width, height };
}

async function renderSmemeGlyphs(text, size) {
  let glyphs;
  try {
    glyphs = await sharp({ text: {
      text: `<span foreground="white">${escapeXml(text)}</span>`,
      font: `Impact ${size}`, fontfile: IMPACT_FONT, rgba: true, wrap: 'none', dpi: 72
    } }).raw().toBuffer({ resolveWithObject: true });
  } catch (error) {
    if (error.message.includes('no text to render')) return null;
    throw error;
  }
  const radius = Math.max(1, Math.round(size * 0.055));
  const width = glyphs.info.width + 2 * radius;
  const height = glyphs.info.height + 2 * radius;
  const pixels = Buffer.alloc(width * height * 4);
  const offsets = [];
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      if (dx * dx + dy * dy <= radius * radius) offsets.push((dy * width + dx) * 4);
    }
  }
  // Expand the glyph alpha into a rounded black outline, then layer the white glyphs over it.
  for (let y = 0; y < glyphs.info.height; y += 1) {
    for (let x = 0; x < glyphs.info.width; x += 1) {
      const alpha = glyphs.data[(y * glyphs.info.width + x) * 4 + 3];
      if (!alpha) continue;
      const center = ((y + radius) * width + x + radius) * 4 + 3;
      for (const offset of offsets) pixels[center + offset] = Math.max(pixels[center + offset], alpha);
    }
  }
  const input = await sharp(pixels, { raw: { width, height, channels: 4 } })
    .composite([{ input: glyphs.data, raw: glyphs.info, left: radius, top: radius }])
    .png().toBuffer();
  return { input, width, height };
}

function renderSmemeEmoji(emoji, fontSize) {
  const size = Math.max(1, Math.round(fontSize * SMEME_STYLE.emojiScale));
  const input = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${escapeXml(emoji.viewBox)}">${emoji.body}</svg>`);
  return { input, width: size, height: size };
}

export function splitSmemeTextRuns(text) {
  const value = String(text || '');
  const entities = parseEmoji(value).sort((a, b) => a.indices[0] - b.indices[0]);
  const runs = [];
  let offset = 0;

  for (const entity of entities) {
    const [start, end] = entity.indices;
    if (start > offset) runs.push({ type: 'text', text: value.slice(offset, start) });
    runs.push({
      type: 'emoji',
      text: entity.text,
      codepoint: emojiCodepointFromEntity(entity)
    });
    offset = Math.max(offset, end);
  }

  if (offset < value.length) runs.push({ type: 'text', text: value.slice(offset) });
  return runs.filter((run) => run.text);
}

function measureSmemeRun(run, fontSize) {
  if (run.type === 'emoji') return fontSize * SMEME_STYLE.emojiScale;
  return graphemes(run.text).reduce((width, char) => (
    width + (/^\s+$/.test(char) ? fontSize * 0.25 : fontSize * 0.56)
  ), 0);
}

function measureSmemeLine(line, fontSize) {
  return splitSmemeTextRuns(line).reduce((width, run) => width + measureSmemeRun(run, fontSize), 0);
}

function wrapSmemeTextToWidth(text, maxWidth, fontSize, maxLines) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';

  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (measureSmemeLine(next, fontSize) <= maxWidth) {
      current = next;
      continue;
    }
    if (current) lines.push(current);
    const parts = splitLongSmemeWord(word, maxWidth, fontSize);
    current = parts.pop();
    lines.push(...parts);
    if (lines.length >= maxLines) {
      return { lines: trimSmemeLines(lines, maxLines, fontSize, maxWidth), truncated: true };
    }
  }

  if (current) lines.push(current);
  return { lines, truncated: false };
}

function splitLongSmemeWord(word, maxWidth, fontSize) {
  const chars = graphemes(word);
  const parts = [];
  let current = '';
  for (const char of chars) {
    const next = `${current}${char}`;
    if (!current || measureSmemeLine(next, fontSize) <= maxWidth) {
      current = next;
    } else {
      parts.push(current);
      current = char;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function trimSmemeLines(lines, maxLines, fontSize, maxWidth) {
  const result = lines.slice(0, maxLines);
  if (!result.length) return [''];
  let last = result.at(-1);
  while (last && measureSmemeLine(`${last}...`, fontSize) > maxWidth) {
    last = graphemes(last).slice(0, -1).join('');
  }
  result[result.length - 1] = `${last || ''}...`;
  return result;
}

function graphemes(value) {
  const text = String(value || '');
  if (GRAPHEME_SEGMENTER) return [...GRAPHEME_SEGMENTER.segment(text)].map((item) => item.segment);
  return Array.from(text);
}

function emojiCodepointFromEntity(entity) {
  try {
    return path.basename(new URL(entity.url).pathname, '.svg').toLowerCase();
  } catch {
    return Array.from(entity.text || '')
      .map((char) => char.codePointAt(0).toString(16))
      .join('-');
  }
}

async function readTwemojiSvg(codepoint) {
  const key = String(codepoint || '').toLowerCase();
  if (!key) return null;
  if (emojiSvgCache.has(key)) return emojiSvgCache.get(key);

  try {
    const svg = await fs.readFile(path.join(TWEMOJI_SVG_DIR, `${key}.svg`), 'utf8');
    const parsed = extractInlineSvgData(svg);
    emojiSvgCache.set(key, parsed);
    return parsed;
  } catch {
    emojiSvgCache.set(key, null);
    return null;
  }
}

function extractInlineSvgData(svg) {
  const match = String(svg || '').match(/<svg\b([^>]*)>([\s\S]*?)<\/svg>/i);
  if (!match) return null;
  return {
    viewBox: svgAttribute(match[1], 'viewBox') || '0 0 36 36',
    body: match[2].trim()
  };
}

function svgAttribute(attrs, name) {
  const match = String(attrs || '').match(new RegExp(`\\b${name}\\s*=\\s*(['"])(.*?)\\1`, 'i'));
  return match ? match[2] : '';
}

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function isAnimatedWebpPath(filePath) {
  if (!filePath) return false;
  try {
    const buffer = await fs.readFile(filePath);
    if (buffer.includes(Buffer.from('ANIM')) || buffer.includes(Buffer.from('ANMF'))) return true;
  } catch {
    return false;
  }

  try {
    const image = new webp.Image();
    await image.load(filePath);
    const frames = await image.demux({ buffers: false });
    return Array.isArray(frames) && frames.length > 1;
  } catch {
    return false;
  }
}

function isVideoMedia(media) {
  return /^video\//i.test(media?.mimetype || '') || /\.(mp4|m4v|mov|webm|mkv)$/i.test(media?.fileName || media?.path || '')
    || ['videoMessage', 'ptvMessage'].includes(media?.type);
}

function isWebpMedia(media) {
  return /webp/i.test(media?.mimetype || '') || /\.webp$/i.test(media?.fileName || media?.path || '');
}

async function animatedWebpToStickerWebp(inputPath, outPath, {
  canvas,
  quality = 90,
  lossless = false,
  jpegQuality,
  stickerQuality,
  px,
  blur,
  square = false,
  speed = 1,
  fps,
  startMs = 0,
  maxDurationMs = SMEME_STYLE.maxDurationSeconds * 1000
}) {
  const decoded = await decodeAnimatedWebpFrames(inputPath, {
    maxDurationMs, speed, fps, startMs
  });
  const target = stickerTarget(decoded.width, decoded.height, canvas, square);
  const frames = [];
  for (const frame of decoded.frames) {
    let image = sharp(frame.data, {
      raw: {
        width: decoded.width,
        height: decoded.height,
        channels: 4
      }
    }).resize(target.width, target.height, { fit: square ? 'cover' : 'fill' });
    image = await pixelateAndBlur(image, { px, blur });
    if (jpegQuality) image = await crushBitrate(image, jpegQuality, stickerQuality);
    const buffer = await image.webp(lossless
      ? { lossless: true, effort: 6 }
      : { quality, alphaQuality: 100, effort: jpegQuality ? 2 : 6 }).toBuffer();
    frames.push(await webp.Image.generateFrame({
      buffer,
      delay: frame.delay,
      x: 0,
      y: 0,
      blend: false,
      dispose: false
    }));
  }
  if (!frames.length) throw new Error('Frame sticker bergerak tidak ditemukan.');
  await webp.Image.save(outPath, {
    width: target.width,
    height: target.height,
    frames,
    bgColor: [0, 0, 0, 0],
    loops: 0
  });
}

async function decodeAnimatedWebpFrames(inputPath, { maxDurationMs = 10_000, speed = 1, fps = 15, startMs = 0 } = {}) {
  const image = new webp.Image();
  await image.load(inputPath);
  if (!image.hasAnim || !image.frames?.length) throw new Error('Frame sticker bergerak tidak ditemukan.');
  await webp.Image.initLib();

  const width = image.width;
  const height = image.height;
  let canvas = Buffer.alloc(width * height * 4);
  const frames = [];
  let elapsed = 0;
  let outputElapsed = 0;
  let sample = null;
  const minDelay = 1000 / fps;

  for (const [index, frame] of image.frames.entries()) {
    const remaining = startMs + maxDurationMs * speed - elapsed;
    if (remaining <= 0) break;
    const delay = Math.min(normalizeFrameDelay(frame.delay), remaining);
    const base = Buffer.from(canvas);
    // ANMF stores frame offsets in two-pixel units. node-webpmux exposes the
    // encoded values, while Sharp composites the decoded frame at x/y * 2.
    const x = Math.max(0, (Number(frame.x) || 0) * 2);
    const y = Math.max(0, (Number(frame.y) || 0) * 2);
    const frameWidth = Number(frame.width) || width;
    const frameHeight = Number(frame.height) || height;
    if (frame.blend === false) clearRawRect(base, width, height, x, y, frameWidth, frameHeight);

    const frameData = Buffer.from(await image.getFrameData(index));
    const composited = await sharp(base, { raw: { width, height, channels: 4 } })
      .composite([{
        input: frameData,
        raw: { width: frameWidth, height: frameHeight, channels: 4 },
        left: x,
        top: y
      }])
      .raw()
      .toBuffer();

    const overlap = Math.round(Math.max(0, elapsed + delay - Math.max(elapsed, startMs)));
    elapsed += delay;
    canvas = frame.dispose ? Buffer.from(composited) : composited;
    if (frame.dispose) clearRawRect(canvas, width, height, x, y, frameWidth, frameHeight);
    if (!overlap) continue;
    if (speed === 1) {
      frames.push({ data: composited, delay: overlap });
    } else {
      sample ||= composited;
      const boundary = Math.round((elapsed - startMs) / speed);
      const outputDelay = boundary - outputElapsed;
      if (outputDelay >= minDelay || index === image.frames.length - 1 || remaining === delay) {
        if (outputDelay >= 20 || !frames.length) frames.push({ data: sample, delay: Math.max(1, outputDelay) });
        else frames.at(-1).delay += outputDelay;
        sample = null;
        outputElapsed = boundary;
      }
    }
  }

  return { width, height, frames };
}

export async function animatedStickerSeconds(media) {
  if (!isWebpMedia(media)) return null;
  const image = new webp.Image();
  await image.load(media.path);
  return image.frames?.reduce((sum, frame) => sum + normalizeFrameDelay(frame.delay), 0) / 1000 || null;
}

// Total play time (seconds) of a finished animated sticker buffer, summing its real frame delays.
// Returns null for a still sticker (no frames to time). Used to sync a sound sticker's audio to
// the exact length the encoder produced, which the byte-budget fallbacks can make shorter than the cap.
export async function stickerBufferSeconds(buffer) {
  try {
    const image = new webp.Image();
    await image.load(buffer);
    if (!image.hasAnim || !image.frames?.length) return null;
    const ms = image.frames.reduce((sum, frame) => sum + normalizeFrameDelay(frame.delay), 0);
    return ms > 0 ? ms / 1000 : null;
  } catch {
    return null;
  }
}

export async function decodeStickerFrames(inputPath) {
  if (await isAnimatedWebpPath(inputPath)) {
    return decodeAnimatedWebpFrames(inputPath, { maxDurationMs: Number.MAX_SAFE_INTEGER });
  }
  const { data, info } = await sharp(inputPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, frames: [{ data, delay: 1000 }] };
}

function normalizeFrameDelay(delay) {
  const value = Number(delay);
  if (Number.isFinite(value) && value > 0) return Math.max(20, Math.round(value));
  return Math.round(1000 / SMEME_STYLE.fps);
}

function clearRawRect(buffer, canvasWidth, canvasHeight, x, y, width, height) {
  const left = Math.max(0, Math.min(canvasWidth, Math.round(x)));
  const top = Math.max(0, Math.min(canvasHeight, Math.round(y)));
  const right = Math.max(left, Math.min(canvasWidth, Math.round(x + width)));
  const bottom = Math.max(top, Math.min(canvasHeight, Math.round(y + height)));
  for (let row = top; row < bottom; row += 1) {
    buffer.fill(0, (row * canvasWidth + left) * 4, (row * canvasWidth + right) * 4);
  }
}

async function animatedWebpToGifPlaybackVideo(inputPath, outPath, tools) {
  const tempDir = await fs.mkdtemp(path.join(TEMP_DIR, 'reverse-video-frames-'));
  const framePaths = [];
  const listPath = path.join(tempDir, 'frames.txt');
  try {
    const decoded = await decodeAnimatedWebpFrames(inputPath, {
      maxDurationMs: SMEME_STYLE.maxDurationSeconds * 1000
    });
    for (const [index, frame] of decoded.frames.entries()) {
      const framePath = path.join(tempDir, `frame-${String(index).padStart(4, '0')}.png`);
      framePaths.push(framePath);
      await sharp(frame.data, {
        raw: {
          width: decoded.width,
          height: decoded.height,
          channels: 4
        }
      })
        .png()
        .toFile(framePath);
    }
    if (!framePaths.length) throw new Error('Frame sticker bergerak tidak ditemukan.');
    const lines = [];
    for (const [index, framePath] of framePaths.entries()) {
      lines.push(ffmpegConcatFileLine(framePath));
      lines.push(`duration ${(decoded.frames[index].delay / 1000).toFixed(3)}`);
    }
    lines.push(ffmpegConcatFileLine(framePaths.at(-1)));
    await fs.writeFile(listPath, `${lines.join('\n')}\n`);
    await runTool(tools.ffmpeg, [
      '-y',
      '-f', 'concat',
      '-safe', '0',
      '-i', listPath,
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      '-fps_mode', 'vfr',
      '-movflags', '+faststart',
      '-an',
      outPath
    ]);
  } finally {
    await cleanupFiles(framePaths);
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

function ffmpegConcatFileLine(filePath) {
  return `file '${String(filePath).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
}

async function animatedWebpToGif(inputPath, outPath, tools) {
  try {
    await sharp(inputPath, { animated: true, pages: -1 })
      .gif({ loop: 0 })
      .toFile(outPath);
    return;
  } catch (error) {
    if (!tools.ffmpeg) {
      throw new Error(`Gagal membaca sticker bergerak dan FFmpeg tidak tersedia untuk fallback: ${error.message}`);
    }
  }

  const tempDir = await fs.mkdtemp(path.join(TEMP_DIR, 'reverse-frames-'));
  const framePaths = [];
  try {
    const image = new webp.Image();
    await image.load(inputPath);
    const frames = await image.demux({ buffers: true });
    if (!frames?.length) throw new Error('Frame sticker bergerak tidak ditemukan.');

    for (const [index, frame] of frames.entries()) {
      const framePath = path.join(tempDir, `frame-${String(index).padStart(4, '0')}.png`);
      framePaths.push(framePath);
      await sharp(frame).png().toFile(framePath);
    }

    await runTool(tools.ffmpeg, [
      '-y',
      '-framerate', '15',
      '-i', path.join(tempDir, 'frame-%04d.png'),
      '-loop', '0',
      outPath
    ]);
  } finally {
    await cleanupFiles(framePaths);
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function parseStickerMeta(input, options = {}) {
  const defaultAuthor = options.defaultAuthor || 'IrO';
  const { defaultTitle = ':3' } = options;
  const text = (Array.isArray(input) ? input.join(' ') : String(input || ''))
    .replace(/https?:\/\/[^\s"'<>]+/gi, '')
    .trim();
  if (!text) return { author: defaultAuthor, title: defaultTitle };

  const [titleRaw, ...authorParts] = text.split(',');
  const title = titleRaw.trim() || defaultTitle;
  const author = authorParts.join(',').trim() || defaultAuthor;
  return { author, title };
}

export function parseStickerArgs(input, options = {}) {
  const raw = Array.isArray(input) ? input.join(' ') : String(input || '');
  const { flags, rest } = readCommandFlags(raw, {
    values: ['author', 'title', 'q', 'px', 'blur'], legacyEquals: ['q', 'px', 'blur'], strict: true
  });
  return {
    ...parseStickerMeta(rest, options),
    ...(flags.author !== undefined && { author: flags.author }),
    ...(flags.title !== undefined && { title: flags.title }),
    quality: flags.q === undefined ? 100 : parseQualityValue(flags.q),
    ...(flags.px !== undefined && { px: parsePixelValue(flags.px) }),
    ...(flags.blur !== undefined && { blur: parseBlurValue(flags.blur) })
  };
}

// -sb and -m take a search phrase: "-m bohemian rhapsody" reads every word up to the next flag
// or link, as if it were quoted, so song titles need no quotes.
const PHRASE_FLAGS = new Set(['sb', 'm']);

function quotePhraseFlags(input) {
  const raw = String(input ?? '');
  const tokens = commandTokens(raw);
  const spans = [];
  for (let index = 0; index < tokens.length; index++) {
    const name = !tokens[index].quoted && tokens[index].value.match(/^--?([a-z]+)$/i)?.[1].toLowerCase();
    if (!PHRASE_FLAGS.has(name)) continue;
    let last = index;
    while (last + 1 < tokens.length) {
      const next = tokens[last + 1];
      if (next.quoted || /^--?[a-z]/i.test(next.value) || /^https?:\/\//i.test(next.value)) break;
      last++;
    }
    if (last > index + 1) spans.push({ start: tokens[index + 1].start, end: tokens[last].end });
    index = last;
  }
  let text = raw;
  for (const { start, end } of spans.reverse()) {
    const phrase = raw.slice(start, end).replace(/\s+/g, ' ').replace(/["\\]/g, '\\$&');
    text = `${text.slice(0, start)}"${phrase}"${text.slice(end)}`;
  }
  return text;
}

export function parseStickerCommand(input, defaults) {
  // -waifu without a genre is a random one.
  const raw = quotePhraseFlags(input).replace(/(^|\s)--?waifu(?=\s+-|\s*$)/i, '$1-waifu acak');
  const { flags, positional } = readCommandFlags(raw, {
    values: ['author', 'title', 'q', 'px', 'blur', 'fx', 'speed', 'slow', 'start', 'end', 'sb', 'm', 'waifu'],
    switches: ['audio', 'nsfw', 'crop'], aliases: { '-a': 'audio' }, legacyEquals: ['q', 'px', 'blur', 'fx', 'speed', 'slow'],
    strict: true
  });
  const urlToken = positional.find(({ value }) => /^https?:\/\//i.test(value));
  const legacy = urlToken && positional.find((token) =>
    token !== urlToken && !token.quoted && clipStartFromArgs(token.value).word);
  const range = parseMediaRange(flags, legacy ? clipStartFromArgs(legacy.value).startSec : undefined);
  const text = positional.filter((token) => token !== urlToken && token !== legacy).map(({ value }) => value).join(' ');
  const settings = stickerEffectSettings(flags);
  const sb = typeof flags.sb === 'string' ? flags.sb.trim() : undefined;
  const music = typeof flags.m === 'string' ? flags.m.trim() : undefined;
  if (sb && music) throw new UserInputError('Pilih salah satu: -sb (SFX) atau -m (lagu).');
  if (flags.nsfw && !flags.waifu) throw new UserInputError('-nsfw dipakai bersama -waifu, contoh: ,s -waifu neko -nsfw.');
  if (flags.waifu && urlToken && !flags.audio) throw new UserInputError('Pilih salah satu: -waifu atau link media.');
  return {
    url: urlToken?.value,
    range,
    audio: Boolean(flags.audio),
    sb: sb || undefined,
    music: music || undefined,
    waifu: flags.waifu ? { genre: flags.waifu, nsfw: Boolean(flags.nsfw) } : undefined,
    options: {
      ...parseStickerMeta(text, defaults), ...settings,
      ...(flags.author !== undefined && { author: flags.author }),
      ...(flags.title !== undefined && { title: flags.title }),
      quality: flags.q === undefined ? 100 : parseQualityValue(flags.q),
      ...(flags.px !== undefined && { px: parsePixelValue(flags.px) }),
      ...(flags.blur !== undefined && { blur: parseBlurValue(flags.blur) }),
      ...(flags.crop && { crop: true }),
      effect: settings.effect === 'off' ? undefined : settings.effect
    }
  };
}
