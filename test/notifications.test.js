import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NotifyLimiter, matchTrigger, normalizeNotifyMode, parseTriggers, shouldNotify } from '../src/notifications.js';
import { RECORDING_SERVICES, WORKER_DEFAULT_COMMANDS, collectsOnlyStickers, findWorkerService, recordsChats, workerCommandAllowed, workerPublicCommandAllowed } from '../src/workerServices.js';
import { ReminderScheduler } from '../src/reminders.js';
import { BotStateStore } from '../src/botState.js';
import { emitOwnUpsert } from '../src/messaging.js';

test('parseTriggers: one per line, trimmed, duplicates dropped, limits enforced', () => {
  assert.deepEqual(parseTriggers('paket\n  Paket \n\nkurir,  cod  bayar '), ['paket', 'kurir', 'cod bayar']);
  assert.deepEqual(parseTriggers(''), []);
  assert.throws(() => parseTriggers('x'.repeat(61)), /maksimal 60/i);
  assert.throws(() => parseTriggers(Array.from({ length: 51 }, (_, i) => `t${i}`)), /Maksimal 50/);
});

test('matchTrigger: whole words, any case', () => {
  assert.equal(matchTrigger('Paket sudah sampai ya', ['paket']), 'paket');
  assert.equal(matchTrigger('PAKET!', ['paket']), 'paket');
  assert.equal(matchTrigger('ini paketan', ['paket']), null);
  assert.equal(matchTrigger('bayar  cod dong', ['cod bayar', 'bayar cod']), 'bayar cod');
  assert.equal(matchTrigger('a.b c', ['a.b']), 'a.b');
  assert.equal(matchTrigger('', ['paket']), null);
});

test('shouldNotify per mode', () => {
  assert.deepEqual(shouldNotify('off', 'paket', ['paket']), { notify: false, trigger: null });
  assert.deepEqual(shouldNotify('all', 'halo', ['paket']), { notify: true, trigger: null });
  assert.deepEqual(shouldNotify('all', 'paket datang', ['paket']), { notify: true, trigger: 'paket' });
  assert.deepEqual(shouldNotify('triggers', 'halo', ['paket']), { notify: false, trigger: null });
  assert.deepEqual(shouldNotify('triggers', 'paket datang', ['paket']), { notify: true, trigger: 'paket' });
  assert.equal(normalizeNotifyMode('ALL'), 'all');
  assert.equal(normalizeNotifyMode('nope', 'off'), 'off');
});

test('NotifyLimiter allows one per key per window', () => {
  const limiter = new NotifyLimiter(60_000);
  assert.equal(limiter.allow('a', 0), true);
  assert.equal(limiter.allow('a', 30_000), false);
  assert.equal(limiter.allow('b', 30_000), true);
  assert.equal(limiter.allow('a', 61_000), true);
});

test('bot state keeps the main account notify mode and triggers', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iro-notify-'));
  try {
    const file = path.join(dir, 'bot-state.json');
    const store = new BotStateStore(file);
    await store.load();
    assert.equal(store.webNotifyMode(), 'all');
    assert.deepEqual(store.notifyTriggers(), []);
    await store.setWebNotifyMode('triggers');
    await store.setNotifyTriggers('paket\nkurir');
    const again = new BotStateStore(file);
    await again.load();
    assert.equal(again.webNotifyMode(), 'triggers');
    assert.deepEqual(again.notifyTriggers(), ['paket', 'kurir']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('service second only collects stickers: no chat log and no service or default commands', () => {
  assert.ok(findWorkerService('second'));
  assert.ok(RECORDING_SERVICES.has('important'));
  assert.equal(recordsChats('second'), false);
  assert.equal(collectsOnlyStickers('second'), true);
  assert.equal(collectsOnlyStickers('important'), false);
  assert.equal(collectsOnlyStickers(null), false);
  assert.equal(recordsChats('important'), true);
  assert.equal(recordsChats('cinta'), false);
  assert.equal(recordsChats(null), false);
  for (const name of ['s', 'dl', 'test', 'cinta']) {
    assert.equal(workerCommandAllowed({ service: 'second', allowDefaultCommands: true }, name), false);
  }
});

async function reminderFixture(items) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iro-remind-'));
  const file = path.join(dir, 'reminders.json');
  await fs.writeFile(file, JSON.stringify({ nextId: items.length + 1, items }));
  const sent = [];
  const sock = { sendMessage: async (jid, content) => { sent.push([jid, content.text]); } };
  const directory = { findByName: () => 'group@g.us' };
  const logger = { warn: async () => {}, error: async () => {} };
  return { dir, file, sent, sock, directory, logger };
}

test('reminder goes through deliver (second worker) when it succeeds', async () => {
  const due = new Date(Date.now() - 1000).toISOString();
  const fx = await reminderFixture([{ id: 1, text: 'minum', dueAt: due }]);
  try {
    const delivered = [];
    const scheduler = new ReminderScheduler(fx.sock, fx.directory, fx.logger, { file: fx.file, deliver: async (text) => { delivered.push(text); return true; } });
    await scheduler.tick();
    assert.deepEqual(delivered, ['Reminder: minum']);
    assert.deepEqual(fx.sent, []);
    assert.deepEqual(JSON.parse(await fs.readFile(fx.file, 'utf8')).items, []);
  } finally {
    await fs.rm(fx.dir, { recursive: true, force: true });
  }
});

test('reminder falls back to the target chat when deliver fails', async () => {
  const due = new Date(Date.now() - 1000).toISOString();
  const fx = await reminderFixture([{ id: 1, text: 'minum', dueAt: due }]);
  try {
    const scheduler = new ReminderScheduler(fx.sock, fx.directory, fx.logger, { file: fx.file, deliver: async () => false });
    await scheduler.tick();
    assert.deepEqual(fx.sent, [['group@g.us', 'Reminder: minum']]);
    assert.deepEqual(JSON.parse(await fs.readFile(fx.file, 'utf8')).items, []);
  } finally {
    await fs.rm(fx.dir, { recursive: true, force: true });
  }
});

test('emitOwnUpsert re-emits a relayed message as an append upsert', () => {
  const events = [];
  const sock = { ev: { emit: (name, payload) => events.push([name, payload]) } };
  const message = { key: { id: 'ABC', fromMe: true, remoteJid: 'x@s.whatsapp.net' }, message: { stickerMessage: {} } };
  emitOwnUpsert(message, sock);
  emitOwnUpsert({ key: {} }, sock);
  assert.deepEqual(events, [['messages.upsert', { type: 'append', messages: [message] }]]);
});

test('allow here on a worker opens the same commands as its default-command setting', () => {
  for (const name of WORKER_DEFAULT_COMMANDS) {
    assert.equal(workerPublicCommandAllowed({ service: null }, name), true, `${name}: no service, always on`);
    assert.equal(workerPublicCommandAllowed({ service: 'important', allowDefaultCommands: true }, name), true, `${name}: default on`);
    assert.equal(workerPublicCommandAllowed({ service: 'important', allowDefaultCommands: false }, name), name === 'game', `${name}: default off`);
  }
  assert.equal(workerPublicCommandAllowed({ service: 'important' }, 'help'), true);
  assert.equal(workerPublicCommandAllowed({ service: null }, 'backup'), false);
});
