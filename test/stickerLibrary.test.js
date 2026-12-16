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

test('limitFor gives one account its own limit', async () => {
  const { dir, vault } = await makeLibrary();
  const library = new StickerLibrary(path.join(dir, 'stickers'), vault, { limit: 2, limitFor: (account) => (account === 3 ? 4 : null) });
  for (const n of [1, 2, 3, 4, 5]) { await library.add('me', sticker(n)); await library.add(3, sticker(n)); }
  const list = await library.list();
  assert.equal(list.accounts.me.length, 2);
  assert.deepEqual(ids(list.accounts['3']), [5, 4, 3, 2].map((n) => stickerId(sticker(n))));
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

test('remove takes a sticker off one account only and deletes its file once nothing uses it', async () => {
  const { library } = await makeLibrary(5);
  const id = stickerId(sticker(1));
  for (const account of ['me', 7]) await library.add(account, sticker(1));
  await library.add('me', sticker(2));
  assert.equal(await library.remove('me', id), true);
  assert.equal(await library.remove('me', id), false, 'already gone');
  let list = await library.list();
  assert.deepEqual(ids(list.accounts.me), [stickerId(sticker(2))]);
  assert.deepEqual(ids(list.accounts['7']), [id]);
  await library.setFavorite(id, true);
  await library.remove(7, id);
  list = await library.list();
  assert.deepEqual(ids(list.favorites), [id]);
  assert.ok(await library.read(id), 'the favorite keeps the file');
  await library.setFavorite(id, false);
  await assert.rejects(fs.access(library.file(id)), { code: 'ENOENT' });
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

test('stickers are stored with the bot author/title and retagged when the settings change', async () => {
  const { default: sharp } = await import('sharp');
  const { applyStickerMetadata } = await import('../src/sticker.js');
  const webp = (await import('node-webpmux')).default;
  const exifOf = async (buffer) => {
    const image = new webp.Image();
    await image.load(buffer);
    return JSON.parse(image.exif.subarray(22).toString('utf8'));
  };
  let settings = ['IrO', ':3'];
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stickers-tag-'));
  const vault = await new ImportantVault(path.join(dir, 'secret.json')).load();
  const library = new StickerLibrary(path.join(dir, 'stickers'), vault, {
    retag: (buffer) => applyStickerMetadata(buffer, { author: settings[0], title: settings[1] }),
    tagStamp: () => JSON.stringify(settings)
  });
  const original = await applyStickerMetadata(
    await sharp({ create: { width: 32, height: 32, channels: 4, background: '#f00' } }).webp().toBuffer(),
    { author: 'Orang Lain', title: 'Pack Asing' }
  );
  const frames = await sharp({ create: { width: 32, height: 64, channels: 4, background: '#0f0' } }).webp().toBuffer();
  const animated = await sharp(frames, { animated: false }).webp().toBuffer();
  await library.add('me', original);
  await library.add('me', animated, { animated: true });
  const id = stickerId(original);
  const stored = await library.read(id);
  assert.deepEqual([(await exifOf(stored.buffer))['sticker-pack-publisher'], (await exifOf(stored.buffer))['sticker-pack-name']], ['IrO', ':3']);
  assert.equal(await library.retagAll(), 0, 'already on the current settings');

  settings = ['Baru', 'Judul'];
  const sent = await library.readForSend(id);
  const exif = await exifOf(sent.buffer);
  assert.deepEqual([exif['sticker-pack-publisher'], exif['sticker-pack-name']], ['Baru', 'Judul']);
  assert.equal(await library.retagAll(), 1, 'the other sticker is retagged in the background pass');
  await fs.rm(dir, { recursive: true, force: true });
});
