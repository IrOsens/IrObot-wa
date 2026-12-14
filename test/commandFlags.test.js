import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import webp from 'node-webpmux';
import { readCommandFlags } from '../src/commandFlags.js';
import { mediaRangeLength, parseMediaRange, withTrimmedMedia } from '../src/mediaRange.js';
import { parseQrArgs } from '../src/qr.js';
import { parsePdfStartArgs } from '../src/pdf.js';
import { parseTaskArgs, parseTaskRecordingArgs, taskCommandArgs } from '../src/tasks.js';
import { parseTextSticker } from '../src/textSticker.js';
import { parseToVideoOptions } from '../src/toVideo.js';
import { decodeStickerFrames, makeSmemeSticker, makeSticker, parseSmemeArgs, parseStickerCommand } from '../src/sticker.js';
import { prepareStickerAudio } from '../src/soundSticker.js';
import { withSocialClip } from '../src/socialAudio.js';
import { TEMP_DIR } from '../src/config.js';
import { detectTools, runTool } from '../src/tools.js';

test('sticker flags preserve quoted metadata, and the URL query is positional', () => {
  const url = 'https://example.com/video?q=80&fx=deep';
  const command = parseStickerCommand(`-title "q=1 -audio https://example.com/title" ${url} -author 'Nama, X' -end 1:12 -start 1m5s -q 85`);
  assert.equal(command.url, url);
  assert.deepEqual(command.range, { startSec: 65, endSec: 72 });
  assert.equal(command.options.title, 'q=1 -audio https://example.com/title');
  assert.equal(command.options.author, 'Nama, X');
  assert.equal(command.options.quality, 85);
  assert.equal(command.audio, false);
  const legacy = parseStickerCommand(`${url} 1:05 judul lama,penulis lama q=75 -a fx=deep`);
  assert.equal(legacy.options.title, 'judul lama');
  assert.equal(legacy.options.author, 'penulis lama');
  assert.equal(legacy.options.effect, 'deep');
  assert.equal(legacy.audio, true);
  assert.equal(legacy.range.startSec, 65);
  for (const raw of ['-full -start 0', '-title "belum ditutup', '-title -q 50', '-q 50 q=55', '-speed 2 -slow 2']) {
    assert.throws(() => parseStickerCommand(raw), { name: 'UserInputError' });
  }
});

test('sticker -px and -blur parse within 1-100 and reject out-of-range', () => {
  const ok = parseStickerCommand('-px 1 -blur 40');
  assert.equal(ok.options.px, 1);
  assert.equal(ok.options.blur, 40);
  assert.equal(parseStickerCommand('').options.px, undefined);
  assert.equal(parseStickerCommand('').options.blur, undefined);
  for (const raw of ['-px 0', '-px 101', '-px abc', '-blur 0', '-blur 101', '-blur x']) {
    assert.throws(() => parseStickerCommand(raw), { name: 'UserInputError' });
  }
});

test('named options share value, quoting, and free-text rules', () => {
  assert.equal(readCommandFlags('-q 80 halo  dunia', { values: ['q'] }).rest, 'halo  dunia');
  assert.equal(parseQrArgs('-style dot -- -bg hello').text, '-bg hello');
  assert.equal(parseQrArgs('style=dot bg=blue pesan').style, 'dot');
  assert.equal(parseTextSticker('-align center -q 80 halo  dunia').text, 'halo  dunia');
  assert.equal(parsePdfStartArgs('-name "Laporan baru" -max-size "1 MB"').maxSizeBytes, 1024 * 1024);
  assert.deepEqual(parsePdfStartArgs('--name "Laporan baru" --max-size "1 MB"'), parsePdfStartArgs('-name "Laporan baru" -max-size "1 MB"'));
  assert.equal(parseSmemeArgs('-up "q=10 -bottom" -bottom "teks bawah" -q 90').top, 'q=10 -bottom');
  assert.equal(parseSmemeArgs('-up -- -bottom 90').top, '-bottom 90');
  assert.equal(parseToVideoOptions('-start 0:05 -end 12 -duration 2s -speed 2').range.endSec, 12);
  assert.throws(() => parseToVideoOptions('-mute -unmute'), { name: 'UserInputError' });
  const args = taskCommandArgs('record "Grup Kerja" -at 08:00 -every 30m -count 3 -date 12/12/2026');
  assert.equal(parseTaskRecordingArgs(args).count, 3);
  assert.equal(parseTaskRecordingArgs(args).targetInput, 'Grup Kerja');
  assert.equal(parseTaskArgs(taskCommandArgs('add "cek at server" -at 10:00')).text, 'cek at server');
});

test('media range validates endpoints and keeps fractional seconds', () => {
  assert.equal(mediaRangeLength(parseMediaRange({ end: '2.5' })), 2.5);
  assert.equal(mediaRangeLength(parseMediaRange({ start: '1:01:05' }), 3700), 35);
  assert.throws(() => parseMediaRange({ start: '0:99' }), { name: 'UserInputError' });
  assert.throws(() => parseMediaRange({ start: '7', end: '7' }), { name: 'UserInputError' });
  assert.throws(() => mediaRangeLength({ startSec: 5 }, 5), { name: 'UserInputError' });
});

test('a social section forwards exact source boundaries to yt-dlp', async () => {
  await fs.mkdir(TEMP_DIR, { recursive: true });
  const tools = { ytdlp: 'yt-dlp', ffmpeg: 'ffmpeg' };
  await withSocialClip(tools, 'https://youtu.be/test', {
    startSec: 65.5, seconds: 6.5, exact: true,
    run: async (_tool, args, { cwd }) => {
      assert.ok(args.includes('*65.5-72'));
      assert.ok(args.includes('--force-keyframes-at-cuts'));
      await fs.writeFile(path.join(cwd, 'clip.mp4'), 'fixture');
    }
  }, async (clip) => assert.equal(clip.type, 'videoMessage'));
});

function pixel(frame, x, y, width = 512) {
  return frame.data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
}

function captionCount(frame, y0, y1, width = 512) {
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(frame, x, y, width);
      if (r > 230 && g > 230 && b > 230 && a > 230) count++;
    }
  }
  return count;
}

// Apakah sebuah warna (r,g,b kira-kira) muncul di frame non-persegi?
function hasColor(frame, width, test) {
  for (let i = 0; i + 4 <= frame.data.length; i += 4) {
    const [r, g, b, a] = frame.data.subarray(i, i + 4);
    if (a > 200 && test(r, g, b)) return true;
  }
  return false;
}

test('smeme keeps captions on final-canvas bounds and preserves partial WebP frame timing', async (t) => {
  const font = new URL('../data/fonts/impact.ttf', import.meta.url);
  if (!await fs.access(font).then(() => true, () => false)) return t.skip('Font Impact belum dipasang');
  await fs.mkdir(TEMP_DIR, { recursive: true });
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'smeme-flags-'));
  try {
    const source = path.join(work, 'partial.webp');
    const frames = [];
    for (const [background, delay, x, y, dispose] of [['#305db7', 83, 2, 5, true], ['#08a34c', 217, 12, 10, false]]) {
      const buffer = await sharp({ create: { width: 50, height: 34, channels: 4, background } }).webp({ lossless: true }).toBuffer();
      frames.push(await webp.Image.generateFrame({ buffer, delay, x, y, blend: false, dispose }));
    }
    await webp.Image.save(source, { width: 100, height: 64, frames, bgColor: [0, 0, 0, 0] });
    const output = path.join(work, 'output.webp');
    await fs.writeFile(output, await makeSmemeSticker({ path: source, mimetype: 'image/webp' }, {
      tools: {}, smeme: parseSmemeArgs('-up ATAS -bottom BAWAH')
    }));
    const result = await decodeStickerFrames(output);
    // Sumber 100x64 (landscape) kini jadi stiker non-persegi (sisi terpanjang 512), bukan dipaksa 512x512.
    assert.equal(result.width, 512);
    assert.equal(result.height, 328);
    const { width, height } = result;
    assert.deepEqual(result.frames.map(({ delay }) => delay), [83, 217]);
    for (const frame of result.frames) {
      assert.equal(pixel(frame, 0, 0, width)[3], 0); // pojok kiri-atas tetap transparan
      // Caption ATAS di paruh atas, BAWAH di paruh bawah (relatif tinggi sebenarnya).
      assert.ok(captionCount(frame, 0, Math.floor(height / 2), width) > 40, 'caption atas');
      assert.ok(captionCount(frame, Math.floor(height / 2), height, width) > 40, 'caption bawah');
    }
    // Frame 0 membawa biru (#305db7), frame 1 membawa hijau (#08a34c): partial-frame didecode benar.
    assert.ok(hasColor(result.frames[0], width, (r, g, b) => b > 130 && b > r && b > g), 'frame 0 biru');
    assert.ok(hasColor(result.frames[1], width, (r, g, b) => g > 120 && g > r && g > b), 'frame 1 hijau');
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('video trim and sticker audio use the source interval before tempo changes', async (t) => {
  const tools = await detectTools();
  if (!tools.ffmpeg || !tools.ffprobe) return t.skip('FFmpeg dan FFprobe diperlukan');
  await fs.mkdir(TEMP_DIR, { recursive: true });
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'sticker-range-'));
  const source = path.join(work, 'source.mp4');
  try {
    await runTool(tools.ffmpeg, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=96x48:r=30:d=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-c:a', 'aac', source]);
    const range = parseMediaRange({ start: '1', end: '3' });
    await withTrimmedMedia(tools, { path: source, kind: 'video' }, range, async (clip) => {
      const { stdout } = await runTool(tools.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', clip.path]);
      assert.ok(Math.abs(Number(stdout) - 2) < 0.1);
    });
    const sticker = new webp.Image();
    await sticker.load(await makeSticker({ path: source, mimetype: 'video/mp4' }, { tools, speed: 2, ...range }));
    const audio = await prepareStickerAudio(tools, source, { speed: 2, ...range });
    try {
      assert.ok(Math.abs(sticker.frames.reduce((sum, frame) => sum + frame.delay, 0) / 1000 - 1) < 0.15);
      assert.ok(Math.abs(audio.seconds - 1) < 0.15);
    } finally {
      await fs.rm(audio.path, { force: true });
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('smeme GIF and video preserve the visible region and crisp captions', async (t) => {
  const tools = await detectTools();
  const font = new URL('../data/fonts/impact.ttf', import.meta.url);
  if (!tools.ffmpeg || !await fs.access(font).then(() => true, () => false)) return t.skip('FFmpeg dan Impact diperlukan');
  await fs.mkdir(TEMP_DIR, { recursive: true });
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'smeme-video-'));
  try {
    const source = path.join(work, 'source.mp4');
    const gif = path.join(work, 'source.gif');
    await runTool(tools.ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=0x305db7:s=120x60:r=15:d=0.6',
      '-vf', 'drawbox=x=48:y=22:w=24:h=16:color=0x00ff00:t=fill', '-c:v', 'libx264', source]);
    await runTool(tools.ffmpeg, ['-y', '-i', source, gif]);
    for (const [file, mimetype] of [[source, 'video/mp4'], [gif, 'image/gif']]) {
      const output = path.join(work, 'output.webp');
      const buffer = await makeSmemeSticker({ path: file, mimetype }, { tools, smeme: parseSmemeArgs('-up ATAS -bottom BAWAH') });
      assert.ok(buffer.length <= 950 * 1024);
      await fs.writeFile(output, buffer);
      const { width, height, frames } = await decodeStickerFrames(output);
      // Sumber 120x60 (landscape) -> stiker non-persegi 512x256 (sisi terpanjang 512), bukan 512x512.
      assert.equal(width, 512);
      assert.equal(height, 256);
      assert.ok(frames.length > 1);
      for (const frame of [frames[0], frames.at(-1)]) {
        // Latar biru & kotak hijau (drawbox di tengah) terjaga.
        assert.ok(hasColor(frame, width, (r, g, b) => b > 150 && b > r && b > g), 'biru latar');
        assert.ok(hasColor(frame, width, (r, g, b) => g > 200 && g > r && g > b), 'kotak hijau');
        // Caption ATAS di paruh atas, BAWAH di paruh bawah (relatif tinggi sebenarnya).
        assert.ok(captionCount(frame, 0, Math.floor(height / 2), width) > 60, 'caption atas');
        assert.ok(captionCount(frame, Math.floor(height / 2), height, width) > 60, 'caption bawah');
      }
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});
