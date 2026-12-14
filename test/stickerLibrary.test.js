import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ImportantVault } from '../src/importantStore.js';
import { StickerLibrary, stickerId } from '../src/stickerLibrary.js';

async function makeLibrary(limit = 3) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stickers-'));
  const vault = await new ImportantVault(path.join(dir, 'secret.json')).load();
  return { dir, vault, library: new StickerLibrary(path.join(dir, 'stickers'), vault, { limit }) };
}
const sticker = (n) => Buffer.from(`webp-sticker-${n}`);
const ids = (items) => items.map((item) => item.id);

test('each account keeps its newest stickers, newest first, and drops the oldest past the limit', async () => {
  const { dir, library } = await makeLibrary(3);
  for (const n of [1, 2, 3, 4]) await library.add('me', sticker(n), { from: 'Budi' });
  await library.add(7, sticker(9));
  const list = await library.list();
  assert.deepEqual(ids(list.accounts.me), [4, 3, 2].map((n) => stickerId(sticker(n))));
  assert.deepEqual(ids(list.accounts['7']), [stickerId(sticker(9))]);
  assert.equal(list.accounts.me[0].from, 'Budi');
  assert.equal(await library.read(stickerId(sticker(1))), null, 'the dropped sticker is gone');
  const files = await fs.readdir(path.join(dir, 'stickers', 'files'));
  assert.equal(files.length, 4, 'its file is deleted too');
});

test('the same sticker is stored once and received again moves to the top', async () => {
  const { library } = await makeLibrary(3);
  await library.add('me', sticker(1));
  await library.add('me', sticker(2));
  await library.add('me', sticker(1));
  const list = await library.list();
  assert.deepEqual(ids(list.accounts.me), [1, 2].map((n) => stickerId(sticker(n))));
});

test('using a sticker from the web moves it back to the top so it survives new ones', async () => {
  const { library } = await makeLibrary(3);
  for (const n of [1, 2, 3]) await library.add('me', sticker(n));
  assert.equal(await library.use('me', stickerId(sticker(1))), true);
  await library.add('me', sticker(4));
  const list = await library.list();
  assert.deepEqual(ids(list.accounts.me), [4, 1, 3].map((n) => stickerId(sticker(n))));
});

test('favorites are shared, never trimmed, and keep their file after the account drops them', async () => {
  const { library } = await makeLibrary(2);
  await library.add(7, sticker(1), { animated: true });
  await library.setFavorite(stickerId(sticker(1)), true);
  for (const n of [2, 3]) await library.add(7, sticker(n));
  const list = await library.list();
  assert.deepEqual(ids(list.accounts['7']), [3, 2].map((n) => stickerId(sticker(n))));
  assert.deepEqual(ids(list.favorites), [stickerId(sticker(1))]);
  assert.equal(list.favorites[0].favorite, true);
  assert.equal(list.favorites[0].animated, true);
  const read = await library.read(stickerId(sticker(1)));
  assert.equal(read.buffer.toString(), 'webp-sticker-1');

  await library.setFavorite(stickerId(sticker(1)), false);
  assert.equal(await library.read(stickerId(sticker(1))), null, 'unfavorited and no longer in any list: deleted');
  await assert.rejects(library.setFavorite('0'.repeat(32), true), /tidak ditemukan/);
});

test('sticker files and the index are encrypted on disk; sound stickers keep their audio', async () => {
  const { dir, library } = await makeLibrary(5);
  await library.add('me', sticker(1), { audio: Buffer.from('ogg-audio'), audioSeconds: 3 });
  const id = stickerId(sticker(1));
  const raw = await fs.readFile(path.join(dir, 'stickers', 'files', `${id}.enc`));
  assert.equal(raw.includes(Buffer.from('webp-sticker-1')), false);
  const index = await fs.readFile(path.join(dir, 'stickers', 'index.enc'));
  assert.equal(index.includes(Buffer.from(id)), false);
  const read = await library.read(id);
  assert.equal(read.sound, true);
  assert.equal(read.audio.toString(), 'ogg-audio');
  assert.equal(read.audioSeconds, 3);
  // A fresh instance reads the same state back.
  const again = new StickerLibrary(path.join(dir, 'stickers'), library.vault, { limit: 5 });
  assert.deepEqual(ids((await again.list()).accounts.me), [id]);
  assert.equal(await library.read('../../etc/passwd'), null);
});
