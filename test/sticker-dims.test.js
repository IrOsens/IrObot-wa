import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { decodeStickerFrames, fitStickerDimensions, makeSticker, parseStickerCommand } from '../src/sticker.js';
import { detectTools, runTool } from '../src/tools.js';

test('square source stays square at max', () => {
  assert.deepEqual(fitStickerDimensions(1000, 1000, 512), { width: 512, height: 512 });
});

test('landscape: longest side (width) becomes max, height proportional & even', () => {
  const { width, height } = fitStickerDimensions(1920, 1080, 512);
  assert.equal(width, 512);
  assert.equal(height % 2, 0);
  assert.equal(height, 288); // 1080/1920*512 = 288
});

test('portrait: longest side (height) becomes max, width proportional & even', () => {
  const { width, height } = fitStickerDimensions(1080, 1920, 512);
  assert.equal(height, 512);
  assert.equal(width % 2, 0);
  assert.equal(width, 288);
});

test('very long source: aspect preserved, short side stays >= 2 and even', () => {
  const { width, height } = fitStickerDimensions(512, 4096, 512);
  assert.equal(height, 512);
  assert.equal(width % 2, 0);
  assert.ok(width >= 2);
  assert.equal(width, 64); // 512/4096*512 = 64
});

test('small source is upscaled so longest side reaches max', () => {
  const { width, height } = fitStickerDimensions(100, 200, 512);
  assert.equal(height, 512);
  assert.equal(width, 256);
});

test('both sides always even (yuv420/webp requirement)', () => {
  for (const [w, h] of [[1001, 777], [333, 999], [513, 511], [17, 53]]) {
    const d = fitStickerDimensions(w, h, 512);
    assert.equal(d.width % 2, 0, `width even for ${w}x${h}`);
    assert.equal(d.height % 2, 0, `height even for ${w}x${h}`);
    assert.ok(Math.max(d.width, d.height) <= 512);
  }
});

test('invalid input falls back to a square canvas', () => {
  assert.deepEqual(fitStickerDimensions(0, 0, 512), { width: 512, height: 512 });
  assert.deepEqual(fitStickerDimensions(NaN, 100, 512), { width: 512, height: 512 });
});

test('-crop cuts the centred 1:1 square from pictures, stickers and videos', async (t) => {
  const { options } = parseStickerCommand('-crop Judul');
  assert.equal(options.crop, true);
  assert.equal(options.title, 'Judul');
  assert.equal(parseStickerCommand('').options.crop, undefined);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sticker-crop-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  // Red | green | blue, the green part being exactly the centred square: only green may be left.
  const bars = (width, height, vertical) => {
    const side = Math.min(width, height);
    const edge = (Math.max(width, height) - side) / 2;
    const at = (offset) => (vertical ? { left: 0, top: offset } : { left: offset, top: 0 });
    const size = vertical ? { width, height: edge } : { width: edge, height };
    const block = (box, background) => ({ create: { ...box, channels: 3, background } });
    return sharp(block({ width, height }, '#00ff00')).composite([
      { input: block(size, '#ff0000'), ...at(0) }, { input: block(size, '#0000ff'), ...at(edge + side) }
    ]);
  };
  const onlyGreen = (data, width, label) => {
    // Skip a few edge pixels, where lossy chroma may bleed.
    for (const [x, y] of [[8, 8], [width - 9, 8], [8, width - 9], [width - 9, width - 9], [width / 2, width / 2]]) {
      const i = (y * width + x) * 4;
      assert.ok(data[i] < 60 && data[i + 1] > 190 && data[i + 2] < 60, `${label} at ${x},${y}: ${[...data.subarray(i, i + 3)]}`);
    }
  };
  const still = async (file, type, mimetype, extra = {}) => {
    const out = await makeSticker({ path: file, type, mimetype }, { ...options, ...extra, tools: {} });
    const { data, info } = await sharp(out).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [512, 512]);
    onlyGreen(data, 512, path.basename(file));
  };
  const wide = path.join(dir, 'wide.png');
  const tall = path.join(dir, 'tall.png');
  const sticker = path.join(dir, 'sticker.webp');
  await bars(800, 400, false).png().toFile(wide);
  await bars(300, 900, true).png().toFile(tall);
  await bars(512, 256, false).webp({ lossless: true }).toFile(sticker);
  await still(wide, 'imageMessage', 'image/png');
  await still(tall, 'imageMessage', 'image/png');
  await still(wide, 'imageMessage', 'image/png', { quality: 90 });
  await still(sticker, 'stickerMessage', 'image/webp'); // would otherwise be passed through as is

  const tools = await detectTools();
  if (!tools.ffmpeg) return;
  const video = path.join(dir, 'wide.mp4');
  // A box appears halfway, so the clip really has more than one frame.
  await runTool(tools.ffmpeg, ['-y', '-loop', '1', '-i', wide, '-t', '1', '-r', '10',
    '-vf', "drawbox=x=300:y=60:w=40:h=40:c=black:t=fill:enable='gt(t,0.4)'", '-pix_fmt', 'yuv420p', video]);
  const animated = async (media, extra = {}) => {
    const out = path.join(dir, 'out.webp');
    await fs.writeFile(out, await makeSticker(media, { ...options, ...extra, animated: true, tools }));
    const decoded = await decodeStickerFrames(out);
    assert.deepEqual([decoded.width, decoded.height], [512, 512]);
    onlyGreen(decoded.frames[0].data, 512, 'animated');
  };
  const clip = { path: video, type: 'videoMessage', mimetype: 'video/mp4' };
  await animated(clip);
  await animated(clip, { quality: 90 });
  const moving = path.join(dir, 'moving.webp');
  await fs.writeFile(moving, await makeSticker(clip, { animated: true, tools }));
  await animated({ path: moving, type: 'stickerMessage', mimetype: 'image/webp' });
});
