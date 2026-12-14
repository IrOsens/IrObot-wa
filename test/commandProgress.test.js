import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandProgress, currentProgress, progressStep, runWithProgress } from '../src/commandProgress.js';
import { parseStickerCommand } from '../src/sticker.js';

test('progressStep maps percent to 1..10', () => {
  assert.equal(progressStep(0), 1);
  assert.equal(progressStep(10), 1);
  assert.equal(progressStep(11), 2);
  assert.equal(progressStep(100), 10);
  assert.equal(progressStep(500), 10);
});

test('reactions go think -> steps (forward only, throttled) -> done', async () => {
  const seen = [];
  let clock = 0;
  const progress = new CommandProgress(async (emoji) => { seen.push(emoji); }, { now: () => clock, minIntervalMs: 1000 });
  progress.start();
  progress.update(30);
  progress.update(20);
  clock += 100;
  progress.update(50); // too soon: skipped
  clock += 2000;
  progress.update(100);
  await progress.done();
  assert.deepEqual(seen, ['🤔', '3️⃣', '🔟', '✅']);
});

test('runWithProgress ends with ✅, or ❌ on throw / when already failed', async () => {
  const ok = [];
  await runWithProgress(async (emoji) => { ok.push(emoji); }, async () => { currentProgress().update(40); });
  assert.deepEqual(ok, ['🤔', '4️⃣', '✅']);

  const bad = [];
  await assert.rejects(runWithProgress(async (emoji) => { bad.push(emoji); }, async () => { throw new Error('x'); }));
  assert.deepEqual(bad, ['🤔', '❌']);

  const handled = [];
  await runWithProgress(async (emoji) => { handled.push(emoji); }, async () => { await currentProgress().fail(); });
  assert.deepEqual(handled, ['🤔', '❌']);
});

test('currentProgress outside a command is a no-op', async () => {
  await currentProgress().update(50);
  assert.equal(currentProgress().state, 'idle');
});

test(',s -m / -sb take an unquoted phrase up to the next flag or link', () => {
  const defaults = { defaultAuthor: 'A', defaultTitle: null };
  assert.equal(parseStickerCommand('-m evaluasi hindia -start 0:42', defaults).music, 'evaluasi hindia');
  assert.equal(parseStickerCommand('-m evaluasi hindia -start 0:42', defaults).range.startSec, 42);
  assert.equal(parseStickerCommand('-sb vine boom', defaults).sb, 'vine boom');
  const quoted = parseStickerCommand('-m "never gonna" Judul', defaults);
  assert.equal(quoted.music, 'never gonna');
  assert.equal(quoted.options.title, 'Judul');
  assert.throws(() => parseStickerCommand('-m a -sb b', defaults), /salah satu/);
});
