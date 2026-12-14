import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { MUSIC_MAX_BYTES, fetchMusic, musicBitrate, parseMusicQuality } from '../src/music.js';

test('musicBitrate: short songs high, long songs lower, always fits', () => {
  assert.equal(musicBitrate(180), 192);
  assert.equal(musicBitrate(240), 192);
  assert.equal(musicBitrate(300), 128);
  assert.equal(musicBitrate(600), 96);
  assert.equal(musicBitrate(900), 96);
  assert.equal(musicBitrate(180, 320), 320);
  const forced = musicBitrate(900, 320);
  assert.ok(forced < 320 && (forced * 1000 * 900) / 8 <= MUSIC_MAX_BYTES, 'a long song at -q 320 is lowered to fit');
});

test('parseMusicQuality accepts 48-320 kbps', () => {
  assert.equal(parseMusicQuality(undefined), null);
  assert.equal(parseMusicQuality('128'), 128);
  assert.equal(parseMusicQuality('256k'), 256);
  assert.throws(() => parseMusicQuality('20'), /48–320/);
  assert.throws(() => parseMusicQuality('abc'), /48–320/);
});

// Fake yt-dlp/ffmpeg: search lists 3 songs; song "long" is over 15 minutes (filtered out).
function fakeRun(calls) {
  return async (command, args, options = {}) => {
    calls.push([command, args]);
    if (command === 'ffmpeg') {
      await fs.writeFile(args.at(-1), Buffer.from('ID3mp3'));
      return { stdout: '', stderr: '' };
    }
    if (args.includes('--flat-playlist')) {
      return { stdout: JSON.stringify({ entries: [{ id: 'long', title: 'Panjang' }, { id: 'ok1', title: 'Lagu Satu' }, { id: 'ok2', title: 'Lagu Dua' }] }), stderr: '' };
    }
    const url = args.at(-1);
    const id = new URL(url).searchParams.get('v');
    if (id === 'long') return { stdout: '', stderr: '' };
    await fs.writeFile(path.join(options.cwd, 'audio.webm'), 'x');
    return { stdout: `${JSON.stringify({ duration: id === 'ok1' ? 200 : 300, track: `Track ${id}`, artists: ['Hindia'], album: 'Album' })}\n`, stderr: '' };
  };
}

test('fetchMusic picks the index-th result, skips songs over 15 minutes, tags the MP3', async () => {
  const tools = { ytdlp: 'yt-dlp', ffmpeg: 'ffmpeg' };
  const calls = [];
  const first = await fetchMusic(tools, 'Lagu Test Unik', { index: 0, run: fakeRun(calls) });
  assert.equal(first.index, 1, 'the 15+ minute first result is skipped');
  assert.equal(first.kbps, 192);
  assert.equal(first.fileName, 'Hindia - Track ok1.mp3');
  assert.equal(first.buffer.toString(), 'ID3mp3');
  const ffmpeg = calls.find(([command]) => command === 'ffmpeg')[1];
  assert.ok(ffmpeg.includes('libmp3lame') && ffmpeg.includes('192k') && ffmpeg.includes('title=Track ok1'));
  const download = calls.find(([, args]) => args.includes('--match-filter'))[1];
  assert.ok(download.includes('duration <= 900'));

  const second = await fetchMusic(tools, 'lagu  test unik', { index: 2, quality: 320, run: fakeRun(calls) });
  assert.equal(second.index, 2);
  assert.equal(second.kbps, 320);
  assert.equal(calls.filter(([, args]) => args.includes('--flat-playlist')).length, 1, 'search results are cached');
});

test('fetchMusic gives up when every tried result is too long', async () => {
  const run = async (command, args) => (args.includes('--flat-playlist')
    ? { stdout: JSON.stringify({ entries: [{ id: 'long' }] }), stderr: '' }
    : { stdout: '', stderr: '' });
  await assert.rejects(fetchMusic({ ytdlp: 'yt-dlp', ffmpeg: 'ffmpeg' }, 'cuma panjang', { run }), /lebih dari 15 menit/);
});
