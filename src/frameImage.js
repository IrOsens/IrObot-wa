// One small JPEG from the first frame of any picture-like media, so an AI model gets an image to
// look at without paying for every frame: still images, stickers, GIFs, animated WebP and video.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { UserInputError } from './errors.js';
import { runTool } from './tools.js';

export const FRAME_MAX_SIDE = 768;
const FRAME_QUALITY = 80;

async function toJpeg(input, { maxSide }) {
  // sharp reads only the first page/frame of animated WebP and GIF by default.
  return sharp(input, { failOn: 'none', limitInputPixels: 100_000_000 })
    .rotate()
    .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: FRAME_QUALITY })
    .toBuffer();
}

// Video (and anything sharp cannot read): ffmpeg writes the first frame as a PNG first.
async function ffmpegFirstFrame(buffer, { ffmpeg, run }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `iro-frame-${randomUUID().slice(0, 8)}-`));
  try {
    const source = path.join(dir, 'source');
    const frame = path.join(dir, 'frame.png');
    await fs.writeFile(source, buffer);
    await run(ffmpeg, ['-y', '-v', 'error', '-i', source, '-frames:v', '1', frame], { timeout: 60_000 });
    return await fs.readFile(frame);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function firstFrameJpeg(buffer, mimetype = '', { ffmpeg = 'ffmpeg', run = runTool, maxSide = FRAME_MAX_SIDE } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new UserInputError('Media kosong.');
  const isVideo = /^video\//i.test(mimetype);
  if (!isVideo) {
    try { return await toJpeg(buffer, { maxSide }); } catch { /* fall through to ffmpeg */ }
  }
  try {
    return await toJpeg(await ffmpegFirstFrame(buffer, { ffmpeg, run }), { maxSide });
  } catch (error) {
    throw new UserInputError(`Gambar dari media ini tidak bisa dibaca${error?.code === 'ENOENT' ? ' (ffmpeg tidak ada)' : ''}.`);
  }
}
