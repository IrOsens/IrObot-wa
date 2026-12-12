import test from 'node:test';
import assert from 'node:assert/strict';
import { fitStickerDimensions } from '../src/sticker.js';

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
