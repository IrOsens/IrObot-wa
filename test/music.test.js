import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { MUSIC_MAX_BYTES, fetchMusic, matchScore, musicBitrate, parseMusicQuality, rankCandidates, songTokens } from '../src/music.js';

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
  assert.equal(calls.filter(([, args]) => args.includes('--flat-playlist')).length, 2, 'one YouTube Music + one YouTube search, then cached');
});

test('fetchMusic gives up when every tried result is too long', async () => {
  const run = async (command, args) => (args.includes('--flat-playlist')
    ? { stdout: JSON.stringify({ entries: [{ id: 'long' }] }), stderr: '' }
    : { stdout: '', stderr: '' });
  await assert.rejects(fetchMusic({ ytdlp: 'yt-dlp', ffmpeg: 'ffmpeg' }, 'cuma panjang', { run }), /lebih dari 15 menit/);
});

test('songTokens drops noise words and accents', () => {
  assert.deepEqual(songTokens('Hindia - Evaluasi (Official Music Video)'), ['hindia', 'evaluasi']);
  assert.deepEqual(songTokens('Industry baby x Verity x Tiki Tiki'), ['industry', 'baby', 'verity', 'tiki']);
  assert.deepEqual(songTokens('Beyoncé'), ['beyonce']);
});

test('an exact YouTube title beats a loose YouTube Music song', () => {
  const query = 'Industry baby x verity x thick if it x misery x verity x ting tang x pool x fandago x tiki tiki';
  const ranked = rankCandidates(query, {
    music: [{ id: 'm1', url: 'mu', title: 'INDUSTRY BABY (DANCE COVER REMIX)' }, { id: 'm2', url: 'mu2', title: 'INDUSTRY BABY' }],
    youtube: [
      { id: 'y1', url: 'yt', title: 'Thick of it x verity x tiki tiki x south park', channel: 'a', duration: 24 },
      { id: 'y2', url: 'yt2', title: `${query}...`, channel: 'havoc', duration: 37 }
    ]
  });
  assert.equal(ranked[0].id, 'y2');
});

test('YouTube Music wins when both match, and too long videos are dropped', () => {
  const ranked = rankCandidates('hindia evaluasi', {
    music: [{ id: 'm1', url: 'mu', title: 'Evaluasi' }],
    youtube: [
      { id: 'y1', url: 'yt', title: 'Hindia - Evaluasi (Official Music Video)', channel: 'Hindia', duration: 240 },
      { id: 'y2', url: 'yt2', title: 'Hindia - Evaluasi (1 hour loop)', channel: 'x', duration: 3600 }
    ]
  });
  assert.deepEqual(ranked.map((item) => item.id), ['m1', 'y1']);
  assert.ok(matchScore('evaluasi', 'Evaluasi') === 1);
  assert.ok(matchScore('evaluasi', 'Lagu Lain') === 0);
});

test('fetchMusic cuts from -start/-end and from a lyric line', async () => {
  const tools = { ytdlp: 'yt-dlp', ffmpeg: 'ffmpeg' };
  const calls = [];
  const timed = await fetchMusic(tools, 'Potong Waktu Unik', { cut: { startSec: 65, endSec: 125 }, run: fakeRun(calls) });
  assert.deepEqual(timed.cut, { startSec: 65, endSec: 125, line: null });
  const ffmpeg = calls.find(([command]) => command === 'ffmpeg')[1];
  assert.equal(ffmpeg[ffmpeg.indexOf('-ss') + 1], '65');
  assert.equal(ffmpeg[ffmpeg.indexOf('-t') + 1], '60');
  assert.ok(ffmpeg.indexOf('-ss') < ffmpeg.indexOf('-i'));

  const lrc = '[00:02.00] Yang tak bisa terobati\n[00:23.75] Biarlah\n[00:27.92] Mengering sendiri\n';
  const fetchImpl = async () => ({ ok: true, json: async () => [{ trackName: 'Track ok1', artistName: 'Hindia', duration: 201, syncedLyrics: lrc }] });
  const lyricCalls = [];
  const sung = await fetchMusic(tools, 'Potong Lirik Unik', { cut: { lyric: 'biarlah mengering' }, fetchImpl, run: fakeRun(lyricCalls) });
  assert.equal(sung.cut.startSec, 23.15);
  assert.equal(sung.cut.line.text, 'Biarlah');
  const args = lyricCalls.find(([command]) => command === 'ffmpeg')[1];
  assert.ok(!args.includes('-t'), 'a lyric cut runs to the end of the song');

  await assert.rejects(
    fetchMusic(tools, 'Potong Lirik Unik', { cut: { lyric: 'kalimat yang tidak ada sama sekali' }, fetchImpl, run: fakeRun([]) }),
    /tidak ditemukan di lagu ini/
  );
});
