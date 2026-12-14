import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { atomicJson, quarantineCorrupt, pruneOldEntries } from '../src/storage.js';
import { readCollection } from '../src/namedStore.js';

test('atomicJson serializes concurrent writes and leaves no temp files', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const file = path.join(dir, 'a.json');
  await Promise.all(Array.from({ length: 20 }, (_, i) => atomicJson(file, { i })));
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { i: 19 });
  assert.deepEqual(await fs.readdir(dir), ['a.json']);
  await atomicJson(file, { a: 1 }, { pretty: false });
  assert.equal(await fs.readFile(file, 'utf8'), '{"a":1}\n');
});

test('a corrupt store file is moved aside, not overwritten', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const file = path.join(dir, 'notes.json');
  await fs.writeFile(file, '{"nextId": 3, "items": [');
  assert.deepEqual(await readCollection(file), { nextId: 1, items: [] });
  const names = await fs.readdir(dir);
  assert.equal(names.length, 1);
  assert.match(names[0], /^notes\.json\.corrupt-\d+$/);
  assert.equal(await quarantineCorrupt(path.join(dir, 'missing.json')), null);
});

test('pruneOldEntries removes only stale entries', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prune-'));
  await fs.writeFile(path.join(dir, 'old'), '');
  await fs.writeFile(path.join(dir, 'new'), '');
  const past = new Date(Date.now() - 10_000);
  await fs.utimes(path.join(dir, 'old'), past, past);
  assert.equal(await pruneOldEntries(dir, 5_000), 1);
  assert.deepEqual(await fs.readdir(dir), ['new']);
});
