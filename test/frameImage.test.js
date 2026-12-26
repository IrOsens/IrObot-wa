import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { firstFrameJpeg } from '../src/frameImage.js';
import { detectTools, runTool } from '../src/tools.js';

const meta = (buffer) => sharp(buffer).metadata();

test('firstFrameJpeg makes a small JPEG from a still image', async () => {
  const png = await sharp({ create: { width: 2000, height: 1000, channels: 4, background: '#ff0000' } }).png().toBuffer();
  const out = await firstFrameJpeg(png, 'image/png');
  const info = await meta(out);
  assert.equal(info.format, 'jpeg');
  assert.equal(info.width, 768);
  assert.equal(info.height, 384);
});

test('firstFrameJpeg reads an animated GIF as one picture', async (t) => {
  const tools = await detectTools().catch(() => ({}));
  if (!tools.ffmpeg) return t.skip('FFmpeg diperlukan');
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iro-frame-test-'));
  try {
    const file = path.join(dir, 'a.gif');
    await runTool(tools.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:r=10:d=1', file]);
    const out = await firstFrameJpeg(await fs.readFile(file), 'image/gif');
    const info = await meta(out);
    assert.equal(info.format, 'jpeg');
    assert.equal(info.pages ?? 1, 1);
    assert.equal(info.width, 64);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('firstFrameJpeg rejects empty and unreadable media', async () => {
  await assert.rejects(firstFrameJpeg(Buffer.alloc(0), 'image/png'), /kosong/);
  await assert.rejects(firstFrameJpeg(Buffer.from('not media'), 'video/mp4', { run: async () => { throw new Error('boom'); } }), /tidak bisa dibaca/);
});

test('firstFrameJpeg reads the first frame of a video through ffmpeg', async (t) => {
  const tools = await detectTools().catch(() => ({}));
  if (!tools.ffmpeg) return t.skip('FFmpeg diperlukan');
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iro-frame-test-'));
  try {
    const file = path.join(dir, 'v.mp4');
    await runTool(tools.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=10:d=1', '-pix_fmt', 'yuv420p', file]);
    const out = await firstFrameJpeg(await fs.readFile(file), 'video/mp4', { ffmpeg: tools.ffmpeg });
    const info = await meta(out);
    assert.equal(info.format, 'jpeg');
    assert.equal(info.width, 320);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
