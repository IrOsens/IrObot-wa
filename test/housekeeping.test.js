import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cleanLeftovers, createStorageUsage, dirSize } from '../src/housekeeping.js';

async function sandbox() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'iro-hk-'));
  await fs.mkdir(path.join(root, 'a', 'b'), { recursive: true });
  await fs.writeFile(path.join(root, 'a', 'one.bin'), Buffer.alloc(100));
  await fs.writeFile(path.join(root, 'a', 'b', 'two.bin'), Buffer.alloc(50));
  return root;
}

test('dirSize sums nested files and treats a missing folder as empty', async () => {
  const root = await sandbox();
  assert.deepEqual(await dirSize(path.join(root, 'a')), { bytes: 150, files: 2 });
  assert.deepEqual(await dirSize(path.join(root, 'nope')), { bytes: 0, files: 0 });
  await fs.rm(root, { recursive: true });
});

test('storage usage is sorted biggest first and cached for a minute', async () => {
  const root = await sandbox();
  let clock = 1000;
  const usage = createStorageUsage([['kecil', path.join(root, 'a', 'b')], ['besar', path.join(root, 'a'), { cleanable: true }]], { now: () => clock });
  const first = await usage();
  assert.deepEqual(first.map((item) => item.label), ['besar', 'kecil']);
  assert.equal(first[0].cleanable, true);
  await fs.writeFile(path.join(root, 'a', 'three.bin'), Buffer.alloc(1000));
  assert.equal((await usage())[0].bytes, 150, 'cached');
  clock += 61_000;
  assert.equal((await usage())[0].bytes, 1150, 'fresh after a minute');
  assert.equal((await usage({ force: true })).length, 2);
  await fs.rm(root, { recursive: true });
});

test('cleanLeftovers removes only entries older than the limit', async () => {
  const root = await sandbox();
  const old = path.join(root, 'a', 'one.bin');
  const stamp = new Date(Date.now() - 3 * 3_600_000);
  await fs.utimes(old, stamp, stamp);
  assert.equal(await cleanLeftovers([path.join(root, 'a'), path.join(root, 'missing')], 3_600_000), 1);
  await assert.rejects(fs.stat(old));
  assert.ok(await fs.stat(path.join(root, 'a', 'b')), 'a fresh folder stays');
  await fs.rm(root, { recursive: true });
});
