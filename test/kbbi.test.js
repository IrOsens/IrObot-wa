import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fetchWords, filterWords, formatKbbi, lookupKbbi, parseKbbiQuery } from '../src/kbbi.js';

const sha = (text) => createHash('sha256').update(text).digest('hex');

test('the word list keeps single words only', () => {
  assert.deepEqual(filterWords('a\na-\naa\nair\nair mata\nkupu-kupu\nà charge\nair\r\nPBB'), ['air', 'kupu-kupu']);
});

test('the word list is downloaded once, checked, and then read from disk', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kbbi-'));
  const file = path.join(dir, 'words.txt');
  const list = 'air\nrumah\nair mata\n';
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(list); };
  try {
    await assert.rejects(fetchWords({ file, fetchImpl, sha256: 'x', minWords: 2 }), /checksum/);
    await assert.rejects(fs.access(file), { code: 'ENOENT' });
    assert.deepEqual(await fetchWords({ file, fetchImpl, sha256: sha(list), minWords: 2 }), ['air', 'rumah']);
    assert.deepEqual(await fetchWords({ file, fetchImpl, sha256: sha(list), minWords: 2 }), ['air', 'rumah']);
    assert.equal(calls, 2);
    await fs.writeFile(file, 'air');
    await fetchWords({ file, fetchImpl, sha256: sha(list), minWords: 2 });
    assert.equal(calls, 3, 'a damaged cache is downloaded again');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('lookup: found, not found, and unreachable are told apart', async () => {
  const entry = { lemma: 'air', entries: [{ entry: 'a.ir', definitions: [] }] };
  let url;
  assert.deepEqual(await lookupKbbi('air mata', { fetchImpl: async (to) => { url = to; return Response.json(entry); } }), entry);
  assert.match(url, /entry\/air%20mata$/);
  assert.equal(await lookupKbbi('zzz', { fetchImpl: async () => new Response('{}', { status: 404 }) }), null);
  await assert.rejects(lookupKbbi('air', { fetchImpl: async () => new Response('', { status: 502 }) }), /502/);
});

test('query is one word or term', () => {
  assert.equal(parseKbbiQuery('  Air   Mata '), 'air mata');
  for (const bad of ['', 'https://x.y', '../admin', 'a'.repeat(61)]) assert.throws(() => parseKbbiQuery(bad));
});

test('meanings show word class and example, and long entries are cut', () => {
  const definitions = Array.from({ length: 10 }, (_, i) => ({ definition: `arti ${i + 1}`, labels: [{ name: 'Verba' }], usageExamples: ['-- candu'] }));
  const text = formatKbbi({ lemma: 'makan', entries: [{ entry: 'ma.kan', definitions, nonStandardWords: ['mkn'] }] });
  assert.match(text, /\*ma\.kan\*/);
  assert.match(text, /1\. _\(Verba\)_ arti 1\n {4}contoh: _makan candu_/);
  assert.doesNotMatch(text, /arti 9/);
  assert.match(text, /\+2 arti lain/);
});
