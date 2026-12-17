import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkerScope, onGameMessagesArrived, onMessageUpsert, onMessagesReaction, onWorkerMessageUpsert, onWorkerReactions, state, workerRuntimes, workerScope } from '../src/index.js';
import { GAME_TIMING, gameWords, hasGame, stopHostedGames } from '../src/commands/game.js';
import { CommandAccessStore } from '../src/commandAccess.js';
import { ReplyLimiter, WORKER_COMMAND_DELAY_MS } from '../src/workerServices.js';
import { WorkerStore } from '../src/workers.js';

const group = 'game@g.us';
const [owner, ani, budi, citra, operator] = [1, 2, 3, 4, 5].map((n) => `62811000000${n}@s.whatsapp.net`);
const letters = [...'abcdefghijklmnopqrstuvwxyz'];
const words = ['air', 'rumah', ...letters.flatMap((a) => letters.map((b) => `${a}${b}${a}${b}`)), ...letters.flatMap((a) => letters.map((b) => `${a}${b}${b}a`))];
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve)); };
let id = 0;

const message = (from, text, extra = {}) => ({
  key: { remoteJid: group, id: `m${++id}`, fromMe: false, participant: from, ...extra }, message: { conversation: text }
});
const reaction = (from, emoji, key, extra = {}) => ({ key, reaction: { text: emoji, key: { remoteJid: group, id: `r${++id}`, fromMe: false, participant: from, ...extra } } });

async function withBot(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-'));
  const keys = ['sock', 'connected', 'workerStore', 'commandAccess', 'saveRecorder', 'taskRecorder', 'anticall', 'qrSessions', 'toVideoSessions', 'stimpaSessions', 'pdfSessions', 'restoreSessions'];
  const previous = Object.fromEntries(keys.map((key) => [key, state[key]]));
  const timing = { ...GAME_TIMING };
  const { load } = gameWords;
  const idle = { has: () => false, get: () => null, end: () => null, cancel: async () => false, finish: async () => null, sessions: new Map(), count: () => 0 };
  const sent = [];
  try {
    gameWords.load = async () => words;
    Object.assign(WORKER_COMMAND_DELAY_MS, { min: 0, max: 0 });
    Object.assign(state, {
      sock: { user: { id: owner }, sendMessage: async (jid, content) => { sent.push(content); return { key: { remoteJid: jid, id: `out-${sent.length}`, fromMe: true } }; } },
      connected: true,
      commandAccess: new CommandAccessStore(path.join(dir, 'access.json')),
      ...Object.fromEntries(keys.slice(4).map((key) => [key, idle]))
    });
    await state.commandAccess.load();
    await state.commandAccess.setHere(group, true);
    state.workerStore = await new WorkerStore({ file: path.join(dir, 'workers.json'), rootDir: path.join(dir, 'workers'), archiveDir: path.join(dir, 'archive') }).load();
    const send = async (...args) => { await onMessageUpsert({ messages: [message(...args)] }); await settle(); };
    const react = async (...args) => { await onMessagesReaction([reaction(...args)]); await settle(); };
    const texts = () => sent.filter((content) => content.text).map((content) => content.text);
    const last = () => texts().at(-1);
    const prefix = () => texts().filter((text) => /Awalan: /.test(text)).at(-1).match(/Awalan: \*([A-Z]+)_\*/)[1].toLowerCase();
    await run({ dir, sent, send, react, texts, last, prefix });
  } finally {
    stopHostedGames('me');
    for (const worker of workerRuntimes.keys()) stopHostedGames(worker);
    workerRuntimes.clear();
    Object.assign(GAME_TIMING, timing);
    gameWords.load = load;
    Object.assign(WORKER_COMMAND_DELAY_MS, { min: 1000, max: 2500 });
    state.groups.delete(group);
    Object.assign(state, previous);
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('a full game: lobby, reactions, answers without a command, and a winner', () => withBot(async ({ sent, send, react, texts, last, prefix }) => {
  await send(ani, ',game kata -easy');
  assert.match(last(), /SAMBUNG KATA[\s\S]*Easy[\s\S]*1\. @628110000002/);
  const lobbyKey = { remoteJid: group, id: 'out-1', fromMe: true };
  await react(budi, '👍', lobbyKey);
  assert.match(sent.at(-1).text, /2\. @628110000003/);
  assert.equal(sent.at(-1).edit.id, 'out-1', 'the lobby message is edited');
  assert.deepEqual(sent.at(-1).mentions, [ani, budi]);
  await send(citra, ',game join');
  assert.match(last(), /3\. @628110000004/);
  await react(citra, '👎', lobbyKey);
  assert.doesNotMatch(last(), /@628110000004/);
  // The owner's ❌ would normally delete a bot message.
  await react(undefined, '❌', lobbyKey, { fromMe: true });
  assert.equal(sent.some((content) => content.delete), false);

  await send(citra, ',game ready');
  assert.match(last(), /Hanya penyelenggara/);
  await send(ani, ',game ready');
  assert.match(last(), /DIMULAI[\s\S]*@628110000002[\s\S]*30 detik/);

  let before = sent.length;
  await send(budi, 'air');
  await send(ani, 'bentar ya mikir');
  assert.equal(sent.length, before, 'other players and chat are ignored');

  const answer = words.find((word) => word.startsWith(prefix()) && word.length > 3);
  await send(ani, answer.toUpperCase());
  assert.equal(sent.some((content) => content.react?.text === '✅'), true);
  assert.match(last(), new RegExp(`${answer.toUpperCase()}[\\s\\S]*@628110000003`));
  assert.ok(answer.endsWith(prefix()) || /awalan diganti/.test(last()));

  before = sent.length;
  const wrong = prefix().startsWith('z') ? 'aaaa' : 'zzzz';
  await send(budi, wrong);
  assert.equal(sent.at(-1).react.text, '🔤');
  await send(budi, `${prefix()}qwertyx`);
  assert.equal(sent.at(-1).react.text, '❌');
  assert.equal(sent.length, before + 2, 'a wrong answer is a reaction, not a message');
  for (let i = 0; i < 5; i++) await send(budi, wrong);
  assert.equal(sent.length, before + 7, 'wrong answers never cost a life or end the turn');

  await send(budi, ',game keluar');
  assert.match(last(), /PERMAINAN SELESAI[\s\S]*Selamat @628110000002[\s\S]*🏆 1\. @628110000002 · 1 kata[\s\S]*🥈 2\. @628110000003/);
  assert.equal(hasGame({ key: { remoteJid: group } }), false);
  assert.ok(texts().length > 5);
}));

test('running out of time costs a life until one player is left', () => withBot(async ({ send, texts }) => {
  GAME_TIMING.secondMs = 0.05;
  await send(ani, ',game kata -hard');
  await send(budi, ',game join');
  await send(ani, ',game ready');
  for (let i = 0; i < 200 && hasGame({ key: { remoteJid: group } }); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  await settle();
  assert.equal(hasGame({ key: { remoteJid: group } }), false);
  assert.equal(texts().filter((text) => /Waktu habis!/.test(text)).length, 5, '3 lives of one player and 2 of the other');
  assert.match(texts().at(-1), /gugur[\s\S]*PERMAINAN SELESAI[\s\S]*Selamat @628110000003/);
}));

test('a lost connection holds the turn instead of taking a life', () => withBot(async ({ send, texts, last }) => {
  Object.assign(GAME_TIMING, { secondMs: 1, holdPollMs: 5 });
  await send(ani, ',game kata');
  await send(budi, ',game join');
  await send(ani, ',game ready');
  state.connected = false;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(texts().some((text) => /Waktu habis!/.test(text)), false);
  GAME_TIMING.secondMs = 1000;
  state.connected = true;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.match(last(), /giliran diulang[\s\S]*@628110000002 ❤️❤️❤️/);
}));

test('an answer stops the clock on arrival even while the queue is busy, and counts once', () => withBot(async ({ sent, send, prefix }) => {
  await send(ani, ',game kata -easy');
  await send(budi, ',game join');
  await send(ani, ',game ready');
  const event = { type: 'notify', messages: [message(ani, words.find((word) => word.startsWith(prefix()) && word.length > 3))] };
  onGameMessagesArrived(event);
  await settle();
  const before = sent.length;
  assert.match(sent.at(-1).text, /@628110000003/);
  await onMessageUpsert(event);
  await settle();
  assert.equal(sent.length, before);
}));

test('who may start and stop; pause ends the game; a closed chat stays closed', () => withBot(async ({ send, last, sent }) => {
  await state.commandAccess.setHere(group, false);
  await send(ani, ',game kata');
  assert.equal(sent.length, 0, 'public needs ,allow here on');
  await state.commandAccess.setHere(group, true);
  await send(ani, ',game kata -easy -hard');
  assert.match(last(), /satu mode/);

  const worker = await state.workerStore.create({ phoneJid: operator, name: 'op' });
  await send(ani, ',game kata');
  await send(budi, ',game join');
  await send(operator, ',game ready');
  assert.match(last(), /Hanya penyelenggara/);
  await state.workerStore.update(worker.id, { service: 'important' });
  await send(operator, ',game ready');
  assert.match(last(), /DIMULAI/, 'an important worker operator may start');
  await send(operator, ',game stop');
  assert.match(last(), /Hanya penyelenggara atau admin/);
  await send(undefined, ',game stop', { fromMe: true });
  assert.match(last(), /dihentikan/);

  await send(ani, ',game kata');
  assert.equal(hasGame({ key: { remoteJid: group } }), true);
  stopHostedGames('me');
  assert.equal(hasGame({ key: { remoteJid: group } }), false);
}));

test('a worker hosts the game in a group it opened and the main account stays silent', () => withBot(async ({ sent }) => {
  await state.commandAccess.setHere(group, false);
  const worker = await state.workerStore.create({ phoneJid: operator, name: 'host' });
  await state.workerStore.setPublicChat(worker.id, group, true);
  const out = [];
  const connection = {
    connected: true,
    sock: { user: { id: operator }, sendPresenceUpdate: async () => {}, sendMessage: async (jid, content) => { out.push(content); return { key: { remoteJid: jid, id: `w-${out.length}`, fromMe: true } }; } }
  };
  const runtime = { workerId: worker.id, connection, scope: createWorkerScope(worker, connection), limiter: new ReplyLimiter() };
  workerRuntimes.set(worker.id, runtime);
  const inWorker = (fn) => workerScope.run(runtime.scope, fn);
  // Every account in the group receives its own copy of the message.
  const everyone = async (from, text) => {
    const msg = message(from, text);
    await inWorker(() => onWorkerMessageUpsert(runtime, { type: 'notify', messages: [msg] }));
    state.groups.delete(group);
    await onMessageUpsert({ messages: [structuredClone(msg)] });
    state.groups.delete(group);
    await settle();
  };
  await everyone(ani, ',game kata -easy');
  assert.match(out.at(-1).text, /SAMBUNG KATA/);
  const lobbyKey = { remoteJid: group, id: 'w-1', fromMe: true };
  const join = reaction(budi, '✅', lobbyKey);
  await inWorker(() => onWorkerReactions(runtime, [join]));
  await onMessagesReaction([{ ...join, key: { ...lobbyKey, fromMe: false, participant: operator } }]);
  await settle();
  assert.match(out.at(-1).text, /2\. @628110000003/);
  await everyone(ani, ',game ready');
  const prefix = out.at(-1).text.match(/Awalan: \*([A-Z]+)_\*/)[1].toLowerCase();
  await everyone(ani, words.find((word) => word.startsWith(prefix) && word.length > 3));
  assert.match(out.at(-1).text, /✅[\s\S]*@628110000003/);
  assert.equal(sent.length, 0);
}));

const dm = (peer, text, fromMe = false, extra = {}) => ({ key: { remoteJid: peer, id: `m${++id}`, fromMe, ...extra }, pushName: fromMe ? undefined : 'Ani', message: { conversation: text } });

test('DM: both sides play by name, and the LID and phone form of the chat are the same game', () => withBot(async ({ sent, last, prefix }) => {
  const send = async (msg) => { await onMessageUpsert({ messages: [msg] }); await settle(); };
  const lid = '99887766@lid';
  await send(dm(ani, ',game kata -easy', true));
  await onMessagesReaction([{ key: { remoteJid: ani, id: 'out-1', fromMe: true }, reaction: { text: '👍', key: { remoteJid: ani, id: 'r', fromMe: false } } }]);
  await settle();
  assert.match(last(), /Pemain \(2\/6\)/);
  assert.deepEqual(sent.at(-1).mentions, []);
  await send(dm(ani, ',game ready', true));
  await send(dm(ani, words.find((word) => word.startsWith(prefix()) && word.length > 3), true));
  assert.match(last(), /✅/);
  await send(dm(lid, words.findLast((word) => word.startsWith(prefix()) && word.length > 3), false, { remoteJidAlt: ani }));
  assert.equal(sent.filter((content) => /^✅/.test(content.text || '')).length, 2);
  await send(dm(budi, ',game', true));
  assert.match(last(), /buka lobi/, 'a DM with someone else is another chat');
  await send(dm(ani, ',game stop', true));
  assert.match(last(), /dihentikan/);
}));

test('an important worker with default commands off plays alone in a DM and gets a score', () => withBot(async ({ sent }) => {
  const worker = await state.workerStore.create({ phoneJid: operator, name: 'imp' });
  await state.workerStore.update(worker.id, { service: 'important' });
  const out = [];
  const connection = {
    connected: true,
    sock: { user: { id: operator, name: 'Opi' }, sendPresenceUpdate: async () => {}, sendMessage: async (jid, content) => { out.push({ jid, ...content }); return { key: { remoteJid: jid, id: `w-${out.length}`, fromMe: true } }; } }
  };
  const runtime = { workerId: worker.id, connection, scope: createWorkerScope(worker, connection), limiter: new ReplyLimiter() };
  workerRuntimes.set(worker.id, runtime);
  // The DM between the worker and the main account: each side names it after the other.
  const type = async (text) => {
    const own = dm(owner, text, true);
    await workerScope.run(runtime.scope, () => onWorkerMessageUpsert(runtime, { type: 'notify', messages: [own] }));
    await onMessageUpsert({ messages: [{ ...own, key: { ...own.key, remoteJid: operator, fromMe: false } }] });
    await settle();
  };
  await type(',game kata');
  assert.match(out.at(-1).text, /1\. \*Opi\*/);
  await type(',game ready');
  assert.match(out.at(-1).text, /Main sendiri/);
  const prefix = out.at(-1).text.match(/Awalan: \*([A-Z]+)_\*/)[1].toLowerCase();
  GAME_TIMING.secondMs = 0.05;
  await type(words.find((word) => word.startsWith(prefix) && word.length > 3));
  for (let i = 0; i < 100 && !/SELESAI/.test(out.at(-1).text); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.match(out.at(-1).text, /gugur[\s\S]*Skor \*Opi\*: \*1 kata\*/);
  assert.equal(sent.length, 0, 'the main account stays silent in that DM');
}));

test('a worker hosting a DM never gives the other player its own name', () => withBot(async () => {
  const worker = await state.workerStore.create({ phoneJid: operator, name: 'imp' });
  await state.workerStore.update(worker.id, { service: 'important' });
  const out = [];
  const connection = {
    connected: true,
    sock: { user: { id: operator, name: 'Opi' }, sendPresenceUpdate: async () => {}, sendMessage: async (jid, content) => { out.push({ jid, ...content }); return { key: { remoteJid: jid, id: `n-${out.length}`, fromMe: true } }; } }
  };
  const runtime = { workerId: worker.id, connection, scope: createWorkerScope(worker, connection), limiter: new ReplyLimiter() };
  workerRuntimes.set(worker.id, runtime);
  const receive = async (message) => {
    await workerScope.run(runtime.scope, () => onWorkerMessageUpsert(runtime, { type: 'notify', messages: [message] }));
    await settle();
  };
  // WhatsApp puts the account's own name on the messages it sends itself.
  const own = (text) => ({ ...dm(ani, text, true), pushName: 'Opi' });
  const list = () => out.findLast((content) => /Pemain \(/.test(content.text || '')).text;
  await receive(own('halo'));
  await receive(own(',game kata -easy'));
  await workerScope.run(runtime.scope, () => onWorkerReactions(runtime, [{ key: { remoteJid: ani, id: `n-${out.length}`, fromMe: true }, reaction: { text: '👍', key: { remoteJid: ani, id: 'r2', fromMe: false } } }]));
  await settle();
  assert.match(list(), /1\. \*Opi\*\n2\. \*\+628110000002\*/, 'known by number until they write');
  await receive(own(',game ready'));
  const prefix = out.at(-1).text.match(/Awalan: \*([A-Z]+)_\*/)[1].toLowerCase();
  await receive(own(words.find((word) => word.startsWith(prefix) && word.length > 3)));
  assert.match(out.at(-1).text, /👉 \*\+628110000002\*/);
  await receive(dm(ani, 'zzzz'));
  await receive(own(',game'));
  assert.match(out.at(-1).text, /1\. \*Opi\*[\s\S]*2\. \*Ani\*[\s\S]*Giliran \*Ani\*/, 'their first message brings the name');
  await receive(own(',game stop'));
}));

// The bot's ❌ on a wrong answer comes back as a reaction event from its own account, on its own
// message. Outside a game an own ❌ means "delete this message".
test('a wrong answer from the hosting account is never deleted', () => withBot(async ({ sent, send, last, prefix }) => {
  const worker = await state.workerStore.create({ phoneJid: operator, name: 'host' });
  const out = [];
  const connection = {
    connected: true,
    sock: { user: { id: operator }, sendPresenceUpdate: async () => {}, sendMessage: async (jid, content, options) => { out.push({ ...content, id: options?.messageId }); return { key: { remoteJid: jid, id: options?.messageId || `w-${out.length}`, fromMe: true } }; } }
  };
  const runtime = { workerId: worker.id, connection, scope: createWorkerScope(worker, connection), limiter: new ReplyLimiter() };
  workerRuntimes.set(worker.id, runtime);
  const workerReacts = (updates) => workerScope.run(runtime.scope, () => onWorkerReactions(runtime, updates));
  const type = async (text) => {
    const msg = dm(ani, text, true);
    await workerScope.run(runtime.scope, () => onWorkerMessageUpsert(runtime, { type: 'notify', messages: [msg] }));
    await settle();
    return msg.key;
  };
  await type(',game kata -easy');
  await type(',game ready');
  const workerPrefix = out.at(-1).text.match(/Awalan: \*([A-Z]+)_\*/)[1].toLowerCase();
  const key = await type(`${workerPrefix}qwertyx`);
  const wrong = out.at(-1);
  assert.equal(wrong.react.text, '❌');
  await workerReacts([{ key, reaction: { text: '❌', key: { remoteJid: ani, id: wrong.id, fromMe: true } } }]);
  // The player's own ❌ during the game does not delete either.
  await workerReacts([{ key, reaction: { text: '❌', key: { remoteJid: ani, id: 'manual', fromMe: true } } }]);
  assert.equal(out.some((content) => content.delete), false);
  await type(',game stop');
  // A late echo after the game is still the bot's own reaction.
  await workerReacts([{ key, reaction: { text: '❌', key: { remoteJid: ani, id: wrong.id, fromMe: true } } }]);
  assert.equal(out.some((content) => content.delete), false);
  await workerReacts([{ key, reaction: { text: '❌', key: { remoteJid: ani, id: 'manual2', fromMe: true } } }]);
  assert.equal(out.at(-1).delete.id, key.id, 'outside a game a manual ❌ still deletes');

  // The main account as host.
  await send(undefined, ',game kata -easy', { fromMe: true });
  await send(undefined, ',game ready', { fromMe: true });
  assert.match(last(), /Awalan/);
  const answer = message(undefined, `${prefix()}qwertyx`, { fromMe: true });
  await onMessageUpsert({ messages: [answer] });
  await settle();
  assert.equal(sent.at(-1).react.text, '❌');
  await onMessagesReaction([{ key: answer.key, reaction: { text: '❌', key: { remoteJid: group, id: 'manual3', fromMe: true } } }]);
  assert.equal(sent.some((content) => content.delete), false);
}));
