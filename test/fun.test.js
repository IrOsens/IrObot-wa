import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { NSFW_GENRES, SFW_GENRES } from '../src/animeGenres.js';
import { randomAnime, resolveGenre } from '../src/animeMedia.js';
import { CommandAccessStore, PUBLIC_COMMANDS } from '../src/commandAccess.js';
import { GifSearch } from '../src/gifSearch.js';
import { composeFromWeb, createWorkerScope, onMessageUpsert, onWorkerMessageUpsert, sendGifFromWeb, state, workerRuntimes, workerScope } from '../src/index.js';
import { randomJoke } from '../src/jokes.js';
import { RecentPicks, fetchBuffer } from '../src/remoteMedia.js';
import { parseStickerCommand } from '../src/sticker.js';
import { parseCommand } from '../src/text.js';
import { detectTools, runTool } from '../src/tools.js';
import { ReplyLimiter, WORKER_COMMAND_DELAY_MS, WORKER_DEFAULT_COMMANDS } from '../src/workerServices.js';
import { WorkerStore } from '../src/workers.js';

const json = (data) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const binary = (buffer, type) => new Response(buffer, { headers: { 'content-type': type } });
const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#3366aa' } }).png().toBuffer();

// nekos.best with `count` pictures per genre, purrbot.site with one per call.
function fakeApis({ count = 20, nekosDown = false, purrLinks = null } = {}) {
  const calls = [];
  let turn = 0;
  const fetchImpl = async (url) => {
    calls.push(url);
    const { hostname, pathname } = new URL(url);
    if (hostname === 'nekos.best' && !/\.png$/.test(pathname)) {
      if (nekosDown) return new Response('', { status: 503 });
      return json({ results: Array.from({ length: count }, (_, i) => ({ url: `https://nekos.best${pathname}/${i}.png` })) });
    }
    if (hostname === 'api.purrbot.site') return json({ link: purrLinks ? purrLinks[turn++ % purrLinks.length] : `https://cdn.purrbot.site${pathname}/${turn++}.png` });
    return binary(png, 'image/png');
  };
  return { calls, fetchImpl };
}

test('genre shortcuts never shadow a real command', async () => {
  const source = await fs.readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('async function runCommand('));
  const commands = new Set([...body.slice(0, body.indexOf('\n}\n')).matchAll(/case '([a-z]+)':/g)].map((match) => match[1]));
  for (const name of [...PUBLIC_COMMANDS, ...WORKER_DEFAULT_COMMANDS, 'jadibot', 'cinta', 'test', 'join']) commands.add(name);
  commands.delete('waifu');
  assert.deepEqual([...SFW_GENRES].filter((genre) => commands.has(genre)), []);
  assert.deepEqual(parseCommand(',hug @62811'), { name: 'waifu', genre: 'hug', args: ['@62811'], rawArgs: '@62811' });
  assert.equal(parseCommand(',waifu hug').genre, undefined);
  for (const set of [PUBLIC_COMMANDS, WORKER_DEFAULT_COMMANDS]) assert.ok(set.has('waifu') && set.has('jokes'));
});

test('genres: safe by default, NSFW ones only with -nsfw', () => {
  assert.equal(resolveGenre('HUG'), 'hug');
  assert.equal(resolveGenre(''), 'waifu');
  assert.equal(resolveGenre('acak', { nsfw: true }), null);
  assert.throws(() => resolveGenre('yuri'), /hanya ada untuk -nsfw/);
  assert.throws(() => resolveGenre('hug', { nsfw: true }), /Genre NSFW "hug" tidak ada/);
  assert.throws(() => resolveGenre('zzz'), /-list/);
  for (const name of ['constructor', '__proto__']) assert.throws(() => resolveGenre(name, { nsfw: true }), /tidak ada/);
});

test('pictures do not repeat in a chat until all were sent', async () => {
  const { calls, fetchImpl } = fakeApis({ count: 5 });
  const sent = [];
  for (let i = 0; i < 6; i++) {
    await randomAnime({ genre: 'hug', scope: 'repeat', fetchImpl });
    sent.push(calls.at(-1));
  }
  assert.equal(new Set(sent.slice(0, 5)).size, 5);
  assert.equal(sent[5], sent[0], 'then the one sent longest ago');

  const purr = fakeApis({ purrLinks: [1, 1, 2].map((n) => `https://cdn.purrbot.site/${n}.gif`) });
  await randomAnime({ genre: 'fluff', scope: 'repeat', fetchImpl: purr.fetchImpl });
  await randomAnime({ genre: 'fluff', scope: 'repeat', fetchImpl: purr.fetchImpl });
  assert.equal(purr.calls.at(-1), 'https://cdn.purrbot.site/2.gif', 'a repeated answer is asked again');
});

test('sources: purrbot is the backup for safe genres and the only one for NSFW', async () => {
  const down = fakeApis({ nekosDown: true });
  await randomAnime({ genre: 'hug', scope: 'a', fetchImpl: down.fetchImpl });
  assert.match(down.calls[1], /purrbot\.site\/v2\/img\/sfw\/hug\/gif$/);
  await assert.rejects(randomAnime({ genre: 'yeet', scope: 'a', fetchImpl: down.fetchImpl }), /"yeet" gagal diambil \(nekos\.best: HTTP 503\)/);
  const nsfw = fakeApis();
  await randomAnime({ nsfw: true, scope: 'a', fetchImpl: nsfw.fetchImpl });
  assert.ok(NSFW_GENRES.has(nsfw.calls[0].match(/img\/nsfw\/(\w+)\//)[1]));
  const safe = fakeApis();
  for (const genre of SFW_GENRES) await randomAnime({ genre, scope: 'b', fetchImpl: safe.fetchImpl });
  assert.equal(safe.calls.some((url) => /nsfw/.test(url)), false);
});

test('downloads stay on the known hosts and under the size limit', async () => {
  const never = async () => assert.fail('must not be requested');
  for (const url of ['http://nekos.best/a.png', 'https://evil.test/a.png', 'https://nekos.best.evil.test/a', 'file:///etc/passwd']) {
    await assert.rejects(fetchBuffer(url, { hosts: ['nekos.best'], fetchImpl: never }), /tidak dikenal/);
  }
  await assert.rejects(fetchBuffer('https://nekos.best/a.png', { hosts: ['nekos.best'], maxBytes: 10, fetchImpl: async () => binary(png, 'image/png') }), /terlalu besar/);
  const picks = new RecentPicks({ limit: 2, maxKeys: 1 });
  for (const value of ['a', 'b', 'c']) picks.add('x', value);
  assert.equal(picks.has('x', 'a'), false);
  picks.add('y', 'a');
  assert.equal(picks.has('x', 'c'), false);
});

test('jokes: a repeated picture is asked again, and a failure is a short message', async () => {
  const bodies = ['satu', 'satu', 'dua'];
  const fetchImpl = async () => binary(Buffer.from(bodies.shift()), 'image/jpeg');
  assert.equal((await randomJoke({ scope: 'j', fetchImpl })).buffer.toString(), 'satu');
  assert.equal((await randomJoke({ scope: 'j', fetchImpl })).buffer.toString(), 'dua');
  await assert.rejects(randomJoke({ fetchImpl: async () => new Response('', { status: 502 }) }), (error) => error.userFacing !== false && /HTTP 502/.test(error.message));
});

test(',s -waifu takes a genre, a random one without it, and works with -sb and -m', () => {
  const parse = (text) => parseStickerCommand(text, {});
  assert.deepEqual(parse('-waifu hug -sb vine boom'), { ...parse('-sb "vine boom"'), waifu: { genre: 'hug', nsfw: false } });
  assert.deepEqual(parse('-waifu').waifu, { genre: 'acak', nsfw: false });
  assert.deepEqual(parse('-waifu -nsfw -q 80').waifu, { genre: 'acak', nsfw: true });
  assert.equal(parse('-q 80').waifu, undefined);
  assert.throws(() => parse('-nsfw'), /bersama -waifu/);
  assert.throws(() => parse('-waifu hug https://x.test/a.png'), /salah satu/);
});

const klipy = (ids) => ({ data: { has_next: true, data: ids.map((id) => ({ id, title: `k${id}`, file: { sm: { webp: { url: `https://static.klipy.com/${id}.webp` } }, hd: { mp4: { url: `https://static.klipy.com/${id}.mp4` } } } })) } });
const giphy = (ids) => ({ pagination: { offset: 0, count: ids.length, total_count: ids.length }, data: ids.map((id) => ({ id, title: id, images: { fixed_width: { webp: `https://media1.giphy.com/${id}.webp` }, original: { mp4: `https://media1.giphy.com/${id}.mp4` } } })) });

test('GIF search: both platforms in one list, one may fail, keys never leak', async () => {
  const env = { KLIPY_API_KEY: 'SECRETK', GIPHY_API_KEY: 'SECRETG' };
  const calls = [];
  let giphyDown = false;
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('api.klipy.com')) return json(klipy([1, 2, 3]));
    if (url.includes('api.giphy.com')) return giphyDown ? new Response('', { status: 429 }) : json(giphy(['a']));
    return binary(png, /webp/.test(url) ? 'image/webp' : 'video/mp4');
  };
  const search = new GifSearch({ env, fetchImpl });
  const result = await search.search('kucing');
  assert.deepEqual(result.items.map((item) => item.id), ['k-1', 'g-a', 'k-2', 'k-3']);
  assert.deepEqual([result.more, result.failed], [true, []]);
  assert.match(calls[0], /content_filter=high/);
  assert.match(calls[1], /rating=pg-13/);
  await search.search(' Kucing ');
  assert.equal(calls.length, 2, 'the same search is cached');
  assert.equal((await search.preview('g-a')).mimetype, 'image/webp');
  assert.equal(await search.preview('k-99'), null, 'only search results can be fetched');
  assert.equal(await search.video('https://evil.test/x'), null);

  giphyDown = true;
  const partial = await search.search('anjing');
  assert.deepEqual([partial.items.length, partial.failed], [3, ['GIPHY']]);
  assert.equal(JSON.stringify([result, partial]).includes('SECRET'), false);

  const broken = new GifSearch({ env, fetchImpl: async () => { throw new TypeError('fetch failed https://api.klipy.com/SECRETK'); } });
  await assert.rejects(broken.search('x'), (error) => /gagal/.test(error.message) && !/SECRET/.test(error.message));
  assert.deepEqual(await new GifSearch({ env: {}, fetchImpl }).search('x'), { items: [], more: false, configured: false, failed: [] });

  // A result pointing anywhere else is dropped.
  const odd = klipy([7]);
  odd.data.data[0].file.hd.mp4.url = 'http://127.0.0.1/x.mp4';
  assert.deepEqual((await new GifSearch({ env: { KLIPY_API_KEY: 'x' }, fetchImpl: async () => json(odd) }).search('x')).items, []);
});

const [owner, ani, admin, operator] = [1, 2, 3, 4].map((n) => `62812000000${n}@s.whatsapp.net`);
const group = 'fun@g.us';
let id = 0;
const message = (from, text, extra = {}) => ({ key: { remoteJid: group, id: `f${++id}`, fromMe: false, participant: from, ...extra }, message: { conversation: text } });

async function withBot(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fun-'));
  const idle = { has: () => false, get: () => null, end: () => null, cancel: async () => false, finish: async () => null, sessions: new Map(), count: () => 0 };
  const sessions = ['saveRecorder', 'taskRecorder', 'anticall', 'qrSessions', 'toVideoSessions', 'stimpaSessions', 'pdfSessions', 'restoreSessions'];
  const keys = ['sock', 'connected', 'workerStore', 'commandAccess', 'tools', ...sessions];
  const previous = Object.fromEntries(keys.map((key) => [key, state[key]]));
  const realFetch = globalThis.fetch;
  const api = fakeApis();
  const sent = [];
  const sock = (jid, out) => ({ user: { id: jid }, sendPresenceUpdate: async () => {}, sendMessage: async (to, content) => { out.push({ to, ...content }); return { key: { remoteJid: to, id: `o${++id}`, fromMe: true } }; } });
  try {
    globalThis.fetch = api.fetchImpl;
    Object.assign(WORKER_COMMAND_DELAY_MS, { min: 0, max: 0 });
    Object.assign(state, { sock: sock(owner, sent), connected: true, tools: await detectTools(), commandAccess: new CommandAccessStore(path.join(dir, 'access.json')), ...Object.fromEntries(sessions.map((key) => [key, idle])) });
    await state.commandAccess.load();
    await state.commandAccess.setHere(group, true);
    await state.commandAccess.addAdmin(admin.split('@')[0]);
    state.workerStore = await new WorkerStore({ file: path.join(dir, 'workers.json'), rootDir: path.join(dir, 'workers'), archiveDir: path.join(dir, 'archive') }).load();
    await run({
      dir, sent, sock, calls: api.calls,
      send: (...args) => onMessageUpsert({ messages: [message(...args)] }),
      results: () => sent.filter((content) => !content.react)
    });
  } finally {
    globalThis.fetch = realFetch;
    workerRuntimes.clear();
    Object.assign(WORKER_COMMAND_DELAY_MS, { min: 1000, max: 2500 });
    state.groups.delete(group);
    Object.assign(state, previous);
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test(',hug sends a picture, ,s -waifu a sticker, ,jokes a joke', () => withBot(async ({ send, results, calls }) => {
  await send(ani, ',hug @62811');
  assert.ok(results().at(-1).image);
  assert.match(calls[0], /nekos\.best\/api\/v2\/hug\?/);
  await send(ani, ',waifu -genre pat');
  assert.match(calls.at(-2), /v2\/pat\?/);
  await send(ani, ',s -waifu slap');
  assert.ok(Buffer.isBuffer(results().at(-1).sticker));
  await send(ani, ',jokes');
  assert.ok(results().at(-1).image);
  await send(ani, ',waifu -list');
  assert.match(results().at(-1).text, /hug[\s\S]*NSFW/);
}));

test('NSFW: always for the owner and bot admins, for others once one of them opens the chat', () => withBot(async ({ dir, send, results, calls }) => {
  const last = () => results().at(-1);
  for (const text of [',waifu -nsfw', ',neko -nsfw', ',s -waifu neko -nsfw']) {
    await send(ani, text);
    assert.match(last().text, /NSFW mati di chat ini/);
  }
  await send(ani, ',waifu nsfw on');
  assert.match(last().text, /Hanya owner atau admin/);
  assert.equal(calls.length, 0);

  // The owner, a bot admin and the owner's Web UI need no switch, and using it opens nothing for others.
  await send(admin, ',neko -nsfw');
  assert.ok(last().image);
  await send(undefined, ',s -waifu neko -nsfw', { fromMe: true });
  assert.ok(Buffer.isBuffer(last().sticker));
  const web = await composeFromWeb('me', group, { text: ',waifu -nsfw' });
  assert.deepEqual(web.errors ?? [], []);
  assert.ok(last().image);
  await send(ani, ',waifu -nsfw');
  assert.match(last().text, /NSFW mati di chat ini/);
  calls.length = 0;

  await send(admin, ',waifu nsfw on');
  assert.match(last().text, /aktif/);
  await send(ani, ',neko -nsfw');
  assert.match(calls[0], /img\/nsfw\/neko\//);
  assert.ok(last().image);

  // Saved, and only for that chat.
  const reloaded = new CommandAccessStore(path.join(dir, 'access.json'));
  await reloaded.load();
  assert.equal(reloaded.isNsfwOpen([group]), true);
  assert.equal(reloaded.isNsfwOpen([`me|${ani}`]), false);
  await send(undefined, ',waifu nsfw off', { fromMe: true });
  await send(ani, ',waifu -nsfw');
  assert.match(last().text, /NSFW mati/);
}));

test('a worker operator cannot open NSFW, and the main account opening a DM does not open the worker\'s', () => withBot(async ({ sock }) => {
  const worker = await state.workerStore.create({ phoneJid: operator, name: 'op' });
  const out = [];
  const connection = { connected: true, sock: sock(operator, out) };
  const runtime = { workerId: worker.id, connection, scope: createWorkerScope(worker, connection), limiter: new ReplyLimiter() };
  workerRuntimes.set(worker.id, runtime);
  const type = (text) => workerScope.run(runtime.scope, () => onWorkerMessageUpsert(runtime, { type: 'notify', messages: [message(undefined, text, { remoteJid: ani, fromMe: true })] }));
  await onMessageUpsert({ messages: [message(undefined, ',waifu nsfw on', { remoteJid: ani, fromMe: true })] });
  await type(',waifu nsfw on');
  assert.match(out.filter((content) => content.text).at(-1).text, /Hanya owner/);
  await type(',waifu -nsfw');
  assert.match(out.filter((content) => content.text).at(-1).text, /NSFW mati/);
  await type(',pat');
  assert.ok(out.filter((content) => !content.react).at(-1).image);
}));

test('a GIF from the Web UI goes out as a GIF or as an animated sticker', async (t) => {
  const tools = await detectTools();
  if (!tools.ffmpeg) return t.skip('needs ffmpeg');
  await withBot(async ({ dir, results }) => {
    const file = path.join(dir, 'a.mp4');
    await runTool(tools.ffmpeg, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=120x80:rate=10:duration=1', '-pix_fmt', 'yuv420p', file]);
    const video = await fs.readFile(file);
    const gifs = { video: async (gif) => (gif === 'k-1' ? video : null) };
    const result = await sendGifFromWeb('me', group, { id: 'k-1', as: 'gif' }, { gifs });
    assert.equal(result.ok, true);
    assert.equal(results().at(-1).gifPlayback, true);
    await sendGifFromWeb('me', group, { id: 'k-1', as: 'sticker' }, { gifs });
    const { pages } = await sharp(results().at(-1).sticker, { animated: true }).metadata();
    assert.ok(pages > 1);
    await assert.rejects(sendGifFromWeb('me', group, { id: 'k-2' }, { gifs }), /tidak ditemukan/);
    await assert.rejects(sendGifFromWeb('me', 'x', { id: 'k-1' }, { gifs }), /Chat tidak valid/);
  });
});
