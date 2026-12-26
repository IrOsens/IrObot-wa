import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { authBackupName, authBackupSources, copyAuthBackup, createAuthBackup, listAuthBackups } from '../src/authBackup.js';
import { runTool } from '../src/tools.js';

async function project() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'authbk-'));
  await fs.mkdir(path.join(root, 'auth'), { recursive: true });
  await fs.writeFile(path.join(root, 'auth', 'creds.json'), '{"me":1}');
  await fs.mkdir(path.join(root, 'workers', '2', 'auth'), { recursive: true });
  await fs.writeFile(path.join(root, 'workers', '2', 'auth', 'creds.json'), '{"w":2}');
  await fs.mkdir(path.join(root, 'workers', 'archive', 'x', 'auth'), { recursive: true });
  await fs.mkdir(path.join(root, 'data'), { recursive: true });
  await fs.writeFile(path.join(root, 'data', 'workers.json'), '{}');
  return root;
}

test('authBackupName uses WIB time', () => {
  assert.equal(authBackupName(new Date('2026-12-14T17:30:00Z')), 'auth-20261215-0030.tar.gz');
});

test('authBackupSources picks owner, active worker auth and workers.json, skips archive', async () => {
  const root = await project();
  assert.deepEqual((await authBackupSources(root)).sort(), ['auth', 'data/workers.json', 'workers/2/auth']);
});

test('createAuthBackup writes a tar.gz with every session and keeps only the newest N', async () => {
  const root = await project();
  const dir = path.join(root, 'out');
  for (let i = 0; i < 4; i += 1) {
    await createAuthBackup({ rootDir: root, dir, keep: 2, now: new Date(Date.UTC(2026, 0, 1 + i)) });
  }
  const items = await listAuthBackups(dir);
  assert.deepEqual(items.map((item) => item.name), ['auth-20260103-0700.tar.gz', 'auth-20260104-0700.tar.gz']);
  const { stdout } = await runTool('tar', ['-tzf', items[1].file]);
  assert.match(stdout, /auth\/creds\.json/);
  assert.match(stdout, /workers\/2\/auth\/creds\.json/);
  assert.equal((await fs.readdir(dir)).some((name) => name.endsWith('.tmp')), false);
});

test('copyAuthBackup puts a second copy in another folder and prunes it too', async () => {
  const root = await project();
  const dir = path.join(root, 'out');
  const second = path.join(root, 'disk2', 'auth');
  for (let i = 0; i < 3; i += 1) {
    const result = await createAuthBackup({ rootDir: root, dir, keep: 5, now: new Date(Date.UTC(2026, 0, 1 + i)) });
    await copyAuthBackup({ file: result.file, dir: second, keep: 2 });
  }
  assert.deepEqual((await listAuthBackups(second)).map((item) => item.name), ['auth-20260102-0700.tar.gz', 'auth-20260103-0700.tar.gz']);
  assert.equal((await listAuthBackups(dir)).length, 3);
});
