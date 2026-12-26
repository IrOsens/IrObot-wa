import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ImportantStore, ImportantVault } from '../src/importantStore.js';
import { StickerLibrary } from '../src/stickerLibrary.js';

// The storage disk can be missing when the bot starts and mount later. What was on it must survive.
test('sticker library does not overwrite the real index after the disk appears', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'late-'));
  const vault = await new ImportantVault(path.join(dir, 'secret.json')).load();
  const root = path.join(dir, 'disk', 'stickers');
  const real = new StickerLibrary(root, vault);
  await real.add('me', Buffer.from('old-1'), { from: 'A' });
  await real.add('me', Buffer.from('old-2'), { from: 'B' });
  await fs.rename(path.join(dir, 'disk'), path.join(dir, 'unmounted'));
  const library = new StickerLibrary(root, vault);
  assert.equal((await library.view()).accounts.me, undefined); // read while the disk is missing
  await fs.rename(path.join(dir, 'unmounted'), path.join(dir, 'disk'));
  await library.add('me', Buffer.from('new-3'), { from: 'C' });
  assert.equal((await library.view()).accounts.me.length, 3);
});

test('a damaged sticker index is not replaced by an empty one', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'late-'));
  const vault = await new ImportantVault(path.join(dir, 'secret.json')).load();
  const root = path.join(dir, 'stickers');
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'index.enc'), 'garbage');
  const library = new StickerLibrary(root, vault);
  await assert.rejects(library.add('me', Buffer.from('x')));
  assert.equal(await fs.readFile(path.join(root, 'index.enc'), 'utf8'), 'garbage');
});

test('chat index merges with the one on disk when the disk appeared after it was first read', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'late-'));
  const vault = await new ImportantVault(path.join(dir, 'secret.json')).load();
  const root = path.join(dir, 'disk');
  const real = new ImportantStore(root, vault);
  await real.updateChat(2, 'a@g.us', { name: 'Old group', lastTs: 5 });
  await real.saveIndex(2);
  await fs.rename(root, path.join(dir, 'unmounted'));
  const store = new ImportantStore(root, vault);
  await store.state(2); // first read while the disk is missing
  await fs.rename(path.join(dir, 'unmounted'), root);
  await store.updateChat(2, 'b@g.us', { name: 'New group', lastTs: 6 });
  await store.saveIndex(2);
  const jids = (await new ImportantStore(root, vault).chats(2)).map((chat) => chat.jid).sort();
  assert.deepEqual(jids, ['a@g.us', 'b@g.us']);
});
