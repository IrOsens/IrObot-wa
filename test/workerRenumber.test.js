import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkerStore } from '../src/workers.js';
import { ImportantStore, ImportantVault } from '../src/importantStore.js';
import { StickerLibrary } from '../src/stickerLibrary.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'iro-renumber-'));

test('worker ids are compacted to 1, 2, 3 and folders move with them', async () => {
  const dir = await tmp();
  const store = new WorkerStore({ file: path.join(dir, 'workers.json'), rootDir: path.join(dir, 'w'), archiveDir: path.join(dir, 'w', 'archive') });
  await store.load();
  for (const n of [1, 2, 3, 4]) await store.create({ phoneJid: `62811111111${n}@s.whatsapp.net` });
  await fs.writeFile(path.join(store.dataDir(store.get(3)), 'marker'), 'three');
  await store.remove(1);
  assert.deepEqual(store.compactPlan(), [[2, 1], [3, 2], [4, 3]]);
  await store.renumber(store.compactPlan());
  assert.deepEqual(store.list().map((w) => [w.id, w.phone]), [[1, '628111111112'], [2, '628111111113'], [3, '628111111114']]);
  assert.equal(await fs.readFile(path.join(store.dataDir(store.get(2)), 'marker'), 'utf8'), 'three');
  assert.equal(store.data.nextId, 4);
  assert.deepEqual(store.compactPlan(), []);
  const reloaded = await new WorkerStore({ file: path.join(dir, 'workers.json'), rootDir: path.join(dir, 'w'), archiveDir: path.join(dir, 'w', 'archive') }).load();
  assert.deepEqual(reloaded.list().map((w) => w.id), [1, 2, 3]);
  await fs.rm(dir, { recursive: true, force: true });
});

test('Important log and sticker list follow a renamed worker id, replacing stale data', async () => {
  const dir = await tmp();
  const vault = await new ImportantVault(path.join(dir, 'secret.json')).load();
  const store = new ImportantStore(path.join(dir, 'root'), vault);
  await store.updateChat(4, 'a@s.whatsapp.net', { lastTs: 1 });
  await store.updateChat(3, 'stale@s.whatsapp.net', { lastTs: 1 });
  await store.flush();
  await store.renameWorker(4, 3);
  assert.ok(await store.chat(3, 'a@s.whatsapp.net'));
  assert.equal(await store.chat(3, 'stale@s.whatsapp.net'), null);
  assert.equal(await store.chat(4, 'a@s.whatsapp.net'), null);

  const library = new StickerLibrary(path.join(dir, 'stickers'), vault);
  await library.add(4, Buffer.from('webp-a'));
  await library.add(3, Buffer.from('webp-stale'));
  await library.renameAccount(4, 3);
  const list = await library.list();
  assert.equal(list.accounts['4'], undefined);
  assert.equal(list.accounts['3'].length, 1);
  assert.ok(await library.read(list.accounts['3'][0].id));
  await fs.rm(dir, { recursive: true, force: true });
});
