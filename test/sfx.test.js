import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFirstInstant, parseInstants, nextSfxIndex, searchSfx, fetchSfxBuffer, mp3ToOpus } from '../src/sfx.js';
import { UserInputError } from '../src/errors.js';

const SAMPLE = `
<div class="instant"><button class="small-button" onclick="play('/media/sounds/tung-tung-sahur.mp3', 'loader-457419', 'tung-tung-sahur-29124')"></button>
<a href="/en/instant/tung-tung-sahur/" class="instant-link link-secondary">Tung tung sahur</a></div>
<div class="instant"><button onclick="play('/media/sounds/aura-of-letter-t.mp3', 'loader-591772')"></button>
<a class="instant-link link-secondary">aura of letter t</a></div>`;

test('parseFirstInstant picks the first (top-left) result and its title', () => {
  const found = parseFirstInstant(SAMPLE);
  assert.equal(found.url, 'https://www.myinstants.com/media/sounds/tung-tung-sahur.mp3');
  assert.equal(found.title, 'Tung tung sahur');
});

test('parseFirstInstant decodes an HTML-escaped play() quote and returns null when empty', () => {
  const escaped = `<button onclick="play(&#39;/media/sounds/boom.mp3&#39;)"></button><a class="instant-link">Boom &amp; Bang</a>`;
  const found = parseFirstInstant(escaped);
  assert.equal(found.url, 'https://www.myinstants.com/media/sounds/boom.mp3');
  assert.equal(found.title, 'Boom & Bang');
  assert.equal(parseFirstInstant('<div>no results</div>'), null);
});

test('searchSfx requires a keyword and surfaces no-match as UserInputError', async () => {
  await assert.rejects(() => searchSfx('   '), UserInputError);
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => '<div>empty</div>' });
  await assert.rejects(() => searchSfx('nothing', { fetchImpl }), (e) => e instanceof UserInputError && /Tidak ada SFX/.test(e.message));
});

test('searchSfx returns the top result url and encodes the query', async () => {
  let calledUrl = '';
  const fetchImpl = async (url) => { calledUrl = url; return { ok: true, status: 200, text: async () => SAMPLE }; };
  const found = await searchSfx('tung tung', { fetchImpl });
  assert.match(calledUrl, /name=tung%20tung/);
  assert.equal(found.url, 'https://www.myinstants.com/media/sounds/tung-tung-sahur.mp3');
});

test('searchSfx caches a resolved keyword so repeats skip the network', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: true, status: 200, text: async () => SAMPLE }; };
  const key = `cache-probe-${Math.random().toString(36).slice(2)}`;
  const a = await searchSfx(key, { fetchImpl });
  const b = await searchSfx(key.toUpperCase(), { fetchImpl });
  assert.equal(calls, 1, 'second identical lookup must be served from cache');
  assert.deepEqual(a, b);
});

test('searchSfx maps rate limiting to a friendly UserInputError', async () => {
  const fetchImpl = async () => ({ ok: false, status: 429, text: async () => '' });
  await assert.rejects(() => searchSfx('x', { fetchImpl }), (e) => e instanceof UserInputError && /membatasi/.test(e.message));
});

test('mp3ToOpus pipes through ffmpeg to ogg/opus, and keeps mp3 when ffmpeg is absent', async () => {
  const mp3 = Buffer.from('fake-mp3-bytes');
  // No ffmpeg path -> unchanged mp3.
  const none = await mp3ToOpus(mp3, null);
  assert.equal(none.mimetype, 'audio/mpeg');
  assert.equal(none.ext, 'mp3');
  assert.equal(none.buffer, mp3);

  // With a stub runner returning opus bytes -> converted result.
  const run = async (cmd, args, input) => {
    assert.equal(input, mp3);
    assert.ok(args.includes('libopus') && args.includes('pipe:1'));
    return { stdout: Buffer.from('OggS-opus-bytes'), stderr: '' };
  };
  const ok = await mp3ToOpus(mp3, '/usr/bin/ffmpeg', { run });
  assert.equal(ok.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(ok.ext, 'opus');
  assert.equal(ok.buffer.toString(), 'OggS-opus-bytes');

  // If ffmpeg fails, fall back to the original mp3 rather than throwing.
  const boom = async () => { throw new Error('ffmpeg exploded'); };
  const fallback = await mp3ToOpus(mp3, '/usr/bin/ffmpeg', { run: boom });
  assert.equal(fallback.ext, 'mp3');
  assert.equal(fallback.buffer, mp3);
});

test('fetchSfxBuffer returns bytes and rejects an oversize file', async () => {
  const bytes = Buffer.from('ID3fakeaudio');
  const ok = async () => ({ ok: true, status: 200, headers: new Map([['content-length', String(bytes.length)]]), arrayBuffer: async () => bytes });
  const buf = await fetchSfxBuffer('https://x/a.mp3', { fetchImpl: ok });
  assert.ok(Buffer.isBuffer(buf) && buf.length === bytes.length);

  const big = async () => ({ ok: true, status: 200, headers: new Map([['content-length', '99999999']]), arrayBuffer: async () => Buffer.alloc(0) });
  await assert.rejects(() => fetchSfxBuffer('https://x/a.mp3', { fetchImpl: big, maxBytes: 10 }), UserInputError);
});

test('parseInstants lists every result in order with its own title', () => {
  const list = parseInstants(SAMPLE);
  assert.deepEqual(list.map((x) => x.title), ['Tung tung sahur', 'aura of letter t']);
  assert.equal(list[1].url, 'https://www.myinstants.com/media/sounds/aura-of-letter-t.mp3');
});

test('searchSfx index picks the Nth result and wraps around', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => SAMPLE });
  const key = `idx-${Math.random().toString(36).slice(2)}`;
  assert.equal((await searchSfx(key, { fetchImpl, index: 1 })).title, 'aura of letter t');
  const wrapped = await searchSfx(key, { fetchImpl, index: 2 });
  assert.equal(wrapped.title, 'Tung tung sahur');
  assert.equal(wrapped.index, 0);
  assert.equal(wrapped.total, 2);
});

test('nextSfxIndex steps on repeats and resets when the keyword changes', () => {
  const scope = `chat-${Math.random()}`;
  assert.equal(nextSfxIndex(scope, 'bruh'), 0);
  assert.equal(nextSfxIndex(scope, '  BRUH '), 1);
  assert.equal(nextSfxIndex(scope, 'bruh'), 2);
  assert.equal(nextSfxIndex(scope, 'vine boom'), 0);
  assert.equal(nextSfxIndex(scope, 'bruh'), 0);
  assert.equal(nextSfxIndex(`${scope}-other`, 'bruh'), 0);
});
