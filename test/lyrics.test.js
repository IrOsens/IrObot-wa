import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchSyncedLyrics, findLyricLine, parseLrc, songGuesses, splitLyricQuery } from '../src/lyrics.js';

const LRC = [
  '[00:02.77] Yang tak bisa terobati',
  '[00:23.75] Biarlah',
  '[00:27.92] Mengering sendiri',
  '[00:32.20] Menghias tubuh dan',
  '[01:10.00][02:40.50] Chorus yang diulang',
  '[01:20.00]'
].join('\n');

test('parseLrc reads every stamp and skips empty lines', () => {
  const lines = parseLrc(LRC);
  assert.equal(lines.length, 6);
  assert.deepEqual(lines[0], { time: 2.77, text: 'Yang tak bisa terobati' });
  assert.equal(lines.at(-1).time, 160.5);
});

test('findLyricLine matches across lines, forgives a typo, takes the first chorus', () => {
  const lines = parseLrc(LRC);
  assert.equal(findLyricLine(lines, 'biarlah mengering sendiri').time, 23.75);
  assert.equal(findLyricLine(lines, 'yang tak bisa terobti').time, 2.77);
  assert.equal(findLyricLine(lines, 'chorus yang diulang').time, 70);
  assert.equal(findLyricLine(lines, 'sesuatu yang lain sama sekali'), null);
});

test('fetchSyncedLyrics picks the timing whose length fits the audio', async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => [
      { trackName: 'Evaluasi', artistName: 'Hindia', duration: 210, syncedLyrics: '[00:02.00] a' },
      { trackName: 'Evaluasi', artistName: 'Hindia', duration: 194, syncedLyrics: '[00:00.00] b' },
      { trackName: 'Evaluasi', artistName: 'Hindia', duration: 197, plainLyrics: 'c' }
    ]
  });
  const lyrics = await fetchSyncedLyrics({ title: 'Evaluasi', artist: 'Hindia', duration: 195 }, { fetchImpl });
  assert.equal(lyrics.lines[0].text, 'b');
  assert.equal(await fetchSyncedLyrics({ title: 'Evaluasi', artist: 'Hindia', duration: 400 }, { fetchImpl }), null);
});

test('splitLyricQuery and songGuesses', () => {
  assert.deepEqual(splitLyricQuery('hindia evaluasi | "biarlah"'), { text: 'hindia evaluasi', lyric: 'biarlah' });
  assert.deepEqual(splitLyricQuery('hindia evaluasi'), { text: 'hindia evaluasi', lyric: null });
  assert.deepEqual(songGuesses({ title: 'Hindia - Evaluasi (Official Music Video)', uploader: 'HindiaVEVO', duration: 200 })[0],
    { title: 'Evaluasi', artist: 'Hindia', duration: 200 });
  assert.deepEqual(songGuesses({ title: 'x', track: 'Evaluasi', artist: 'Hindia, Baskara' })[0], { title: 'Evaluasi', artist: 'Hindia', duration: 0 });
});
