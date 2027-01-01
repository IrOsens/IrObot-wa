import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ImportantVault } from '../src/importantStore.js';
import { accountInitials } from '../src/importantWeb/ui.js';
import { RuntimeConfigStore } from '../src/runtimeConfig.js';
import { StickerLibrary, stickerFingerprint, stickerId } from '../src/stickerLibrary.js';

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

test('without a limit nothing is dropped; lowering the limit trims every account', async () => {
  const { dir, vault } = await makeLibrary();
  let limit = null;
  const library = new StickerLibrary(path.join(dir, 'stickers'), vault, { limit: () => limit });
  for (let n = 1; n <= 120; n += 1) await library.add('me', sticker(n));
  for (const n of [119, 120, 500]) await library.add(3, sticker(n));
  let view = await library.view();
  assert.equal(view.accounts.me.length, 120);
  assert.equal(view.all.length, 121);
  assert.equal(view.limit, null);
  await library.setFavorites([stickerId(sticker(1))], true);
  const pack = await library.createPack('Kucing', [stickerId(sticker(2))]);

  assert.equal(await library.countOverLimit(2), 116, 'favorites and packs are not counted as deleted');
  assert.equal(await library.countOverLimit(''), 0);
  limit = 2;
  assert.equal(await library.applyLimit(), 116);
  view = await library.view();
  assert.deepEqual(view.accounts.me, [120, 119].map((n) => stickerId(sticker(n))));
  assert.deepEqual(view.accounts['3'], [500, 120].map((n) => stickerId(sticker(n))));
  assert.deepEqual(view.favorites, [stickerId(sticker(1))]);
  assert.deepEqual(view.packs, [{ id: pack.id, name: 'Kucing', ids: [stickerId(sticker(2))] }]);
  assert.equal((await fs.readdir(path.join(dir, 'stickers', 'files'))).length, 5);
});

test('the same sticker is stored once and received again keeps its position', async () => {
  const { library } = await makeLibrary(3);
  await library.add('me', sticker(1));
  await library.add('me', sticker(2));
  await library.add('me', sticker(1));
  const list = await library.list();
  assert.deepEqual(ids(list.accounts.me), [2, 1].map((n) => stickerId(sticker(n))));
});

test('a blocked sticker is deleted everywhere and never stored again, whatever its metadata', async () => {
  const { library } = await makeLibrary(null);
  await library.add('me', sticker(1));
  await library.add(2, sticker(2));
  await library.setFavorites([stickerId(sticker(1))], true);
  assert.equal(await library.block([stickerId(sticker(1))]), 1);
  assert.equal(await library.add('me', sticker(1)), null);
  assert.equal(await library.add(2, sticker(1)), null);
  assert.deepEqual((await library.view()).all, [stickerId(sticker(2))]);
  assert.equal(await library.read(stickerId(sticker(1))), null);
});

test('favorites are shared, never trimmed, and keep their file after the account drops them', async () => {
  const { library } = await makeLibrary(2);
  await library.add(7, sticker(1), { animated: true });
  await library.setFavorites([stickerId(sticker(1))], true);
  for (const n of [2, 3]) await library.add(7, sticker(n));
  const list = await library.list();
  assert.deepEqual(ids(list.accounts['7']), [3, 2].map((n) => stickerId(sticker(n))));
  assert.deepEqual(ids(list.favorites), [stickerId(sticker(1))]);
  assert.equal((await library.view()).items[stickerId(sticker(1))].favorite, true);
  assert.equal(list.favorites[0].animated, true);
  const read = await library.read(stickerId(sticker(1)));
  assert.equal(read.buffer.toString(), 'webp-sticker-1');

  await library.setFavorites([stickerId(sticker(1))], false);
  assert.equal(await library.read(stickerId(sticker(1))), null, 'unfavorited and no longer in any list: deleted');
  assert.equal(await library.setFavorites(['0'.repeat(32)], true), 0, 'unknown sticker');
});

test('remove takes a sticker off one account only and deletes its file once nothing uses it', async () => {
  const { library } = await makeLibrary(5);
  const id = stickerId(sticker(1));
  for (const account of ['me', 7]) await library.add(account, sticker(1));
  await library.add('me', sticker(2));
  assert.equal(await library.remove('me', [id]), 1);
  assert.equal(await library.remove('me', [id]), 0, 'already gone');
  let list = await library.list();
  assert.deepEqual(ids(list.accounts.me), [stickerId(sticker(2))]);
  assert.deepEqual(ids(list.accounts['7']), [id]);
  await library.setFavorites([id], true);
  await library.remove(7, [id]);
  list = await library.list();
  assert.deepEqual(ids(list.favorites), [id]);
  assert.ok(await library.read(id), 'the favorite keeps the file');
  await library.setFavorites([id], false);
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

// Two files with the same picture but another author, as they arrive from different people.
async function samePicture(color = '#f00') {
  const { default: sharp } = await import('sharp');
  const { applyStickerMetadata } = await import('../src/sticker.js');
  const plain = await sharp({ create: { width: 32, height: 32, channels: 4, background: color } }).webp().toBuffer();
  return Promise.all(['Ani', 'Budi dan kawan-kawan'].map(async (author) => Buffer.from(await applyStickerMetadata(plain, { author, title: `Pack ${author}` }))));
}

test('the same picture under another author is one sticker, and the old one stays in place', async () => {
  const { dir, library } = await makeLibrary(null);
  const [ani, budi] = await samePicture();
  assert.notEqual(stickerId(ani), stickerId(budi));
  assert.equal(stickerFingerprint(ani), stickerFingerprint(budi));
  await library.add('me', ani, { at: 1 });
  await library.add('me', sticker(1), { at: 2 });
  await library.add('me', budi, { at: 3 });
  await library.add(4, budi, { at: 4 });
  const view = await library.view();
  assert.deepEqual(view.accounts.me, [stickerId(sticker(1)), stickerId(ani)]);
  assert.deepEqual(view.accounts['4'], [stickerId(ani)], 'one sticker across accounts');
  assert.deepEqual(view.all, [stickerId(sticker(1)), stickerId(ani)], 'also when another account receives it for the first time');
  assert.equal((await fs.readdir(path.join(dir, 'stickers', 'files'))).length, 2);
  // Once deleted everywhere it can be collected again.
  assert.equal(await library.remove(null, [stickerId(ani)]), 1);
  await library.add('me', budi);
  assert.equal((await library.view()).accounts.me[0], stickerId(budi));
});

test('the same picture with another sound stays a separate sticker', async () => {
  const { library } = await makeLibrary(null);
  for (const audio of [null, 'a', 'b', 'a']) await library.add('me', sticker(1), audio ? { audio: Buffer.from(audio) } : {});
  const { accounts } = await library.view();
  assert.equal(accounts.me.length, 3);
  const sounds = await Promise.all(accounts.me.map(async (id) => (await library.read(id)).audio?.toString() ?? null));
  assert.deepEqual(sounds, ['b', 'a', null]);
});

test('prepare merges the duplicates of an older library and keeps favorites', async () => {
  const { dir, vault, library } = await makeLibrary(null);
  const [ani, budi] = await samePicture();
  const [old, fav] = [stickerId(ani), stickerId(budi)];
  await fs.mkdir(path.join(dir, 'stickers', 'files'), { recursive: true });
  for (const [id, buffer] of [[old, ani], [fav, budi]]) await fs.writeFile(library.file(id), vault.encrypt(buffer));
  const index = { accounts: { me: [{ id: old, at: 9 }, { id: fav, at: 5, animated: true }], 2: [{ id: fav, at: 7 }] }, favorites: [{ id: fav, at: 6 }], tags: {} };
  await fs.writeFile(library.indexFile, vault.encryptJson(index));
  assert.equal(await library.prepare(), 1);
  const view = await library.view();
  assert.deepEqual([view.accounts.me, view.accounts['2'], view.favorites, view.all], [[fav], [fav], [fav], [fav]]);
  assert.equal(view.items[fav].at, 9);
  assert.equal(view.items[fav].animated, true);
  assert.deepEqual(await fs.readdir(path.join(dir, 'stickers', 'files')), [`${fav}.enc`]);
  assert.deepEqual(vault.decryptJson(await fs.readFile(`${library.indexFile}.before-dedupe`)), index);
  const again = new StickerLibrary(path.join(dir, 'stickers'), vault);
  assert.equal(await again.prepare(), 0, 'nothing left to do after a restart');
  await again.add('me', ani);
  assert.deepEqual((await again.view()).all, [fav], 'the merged duplicate is still recognized');
});

test('packs: create, add, rename, remove; they keep stickers their account dropped', async () => {
  const { library } = await makeLibrary(1);
  const id = (n) => stickerId(sticker(n));
  await library.add('me', sticker(1));
  const pack = await library.createPack('  Kucing   lucu ', [id(1)]);
  assert.deepEqual([pack.name, pack.count], ['Kucing lucu', 1]);
  await library.add('me', sticker(2));
  assert.ok(await library.read(id(1)), 'trimmed from the account, kept by the pack');
  assert.equal(await library.addToPack(pack.id, [id(1), id(2), 'f'.repeat(32)]), 1, 'already there and unknown are skipped');
  let view = await library.view();
  assert.deepEqual(view.packs[0].ids, [id(2), id(1)]);
  assert.deepEqual(view.items[id(1)].packs, [pack.id]);
  await assert.rejects(library.createPack('kucing LUCU'), /sudah ada/);
  await assert.rejects(library.createPack(' '), /wajib/);
  await assert.rejects(library.createPack('x'.repeat(61)), /maksimal/);
  await assert.rejects(library.addToPack('0'.repeat(12), [id(1)]), /tidak ditemukan/);
  assert.equal((await library.renamePack(pack.id, 'Kucing')).name, 'Kucing');
  assert.equal(await library.removeFromPack(pack.id, [id(1)]), 1);
  assert.equal(await library.read(id(1)), null, 'nothing uses it any more');
  assert.equal(await library.removePack(pack.id), 1);
  view = await library.view();
  assert.deepEqual([view.packs, view.all], [[], [id(2)]]);
});

test('a full disk stops new stickers but not the ones already there', async () => {
  const { dir, library } = await makeLibrary(null);
  await library.add('me', sticker(1));
  const full = new StickerLibrary(path.join(dir, 'stickers'), library.vault, { minFreeBytes: Number.MAX_SAFE_INTEGER });
  const warnings = [];
  full.on('warn', (meta) => warnings.push(meta.error));
  assert.equal(await full.add('me', sticker(2)), null);
  assert.ok(await full.add(2, sticker(1)));
  assert.deepEqual((await full.view()).all, [stickerId(sticker(1))]);
  assert.match(warnings[0], /ruang disk/);
});

test('the sticker limit setting takes a number, and empty or off means unlimited', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sticker-limit-'));
  const config = new RuntimeConfigStore(path.join(dir, 'config.json'));
  await config.load();
  assert.equal(config.get('stickers.maxPerAccount'), null, 'unlimited by default');
  assert.equal(await config.set('stickers.maxPerAccount', '250'), 250);
  for (const bad of ['-1', '1.5', 'banyak']) await assert.rejects(config.set('stickers.maxPerAccount', bad), /integer positif/);
  for (const none of ['', 'off', 0, null]) assert.equal(await config.set('stickers.maxPerAccount', none), null);
  const reloaded = new RuntimeConfigStore(config.filePath);
  await reloaded.load();
  assert.equal(reloaded.get('stickers.maxPerAccount'), null);
  await fs.rm(dir, { recursive: true, force: true });
});

test('account icons are two letters that differ: 1st+2nd, then 1st+3rd, ...', () => {
  assert.deepEqual(accountInitials(['ryo', 'ryan', 'Toko Sepatu', 'ryan']), ['RY', 'RA', 'TO', 'RN']);
  assert.deepEqual(accountInitials(['ab', 'ab', 'ab', '', 'A']), ['AB', 'A2', 'A3', '#', 'A']);
});
