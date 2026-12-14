import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Every command the dispatcher handles must be mentioned in the README, so docs can't silently
// fall behind the code again.
test('README mentions every dispatched command', async () => {
  const source = await fs.readFile(path.join(root, 'src', 'index.js'), 'utf8');
  const body = source.slice(source.indexOf('async function handleCommand('));
  const switchBody = body.slice(0, body.indexOf('\n}\n'));
  const commands = [...switchBody.matchAll(/^\s+case '([a-z]+)':/gm)].map((match) => match[1]);
  assert.ok(commands.length > 40, 'found the command switch');
  const readme = await fs.readFile(path.join(root, 'README.md'), 'utf8');
  const missing = commands.filter((name) => !new RegExp(`,${name}\\b`).test(readme));
  assert.deepEqual(missing, []);
});
