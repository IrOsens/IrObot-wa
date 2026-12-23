import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { canUseImportantMediaLink, ImportantStore, ImportantVault, parseImportantMediaLink } from '../src/importantStore.js';
import { ImportantAuth, generateKey, normalizeKey } from '../src/importantAuth.js';
import crypto from 'node:crypto';
import { proto, unpadRandomMax16 } from 'baileys';
import { keepDeviceSentSecret } from '../src/deviceSentSecret.js';
import sharp from 'sharp';
import { CommandAccessStore } from '../src/commandAccess.js';
import { IMPORTANT_PORT, TEMP_DIR } from '../src/config.js';
import { ImportantRecorder, decryptSecretEncrypted, normalizeMessage } from '../src/importantRecorder.js';
import { ImportantWeb, netbirdAddress } from '../src/importantWeb.js';

async function tempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'important-'));
}

async function makeStore() {
  const dir = await tempDir();
  const vault = await new ImportantVault(path.join(dir, 'secret.json')).load();
  return { dir, vault, store: new ImportantStore(path.join(dir, 'root'), vault) };
}

const DAY = 86_400_000;

test('private sticker links match a configured Important endpoint and require a privileged private chat', () => {
  const mediaId = '2026-12-05_2ae470ee253ee71e5df6ec87';
  const path = `/api/w/3/media/${mediaId}`;
  const endpoint = { hosts: ['minipc', '100.64.1.2'], port: 8790 };
  assert.deepEqual(parseImportantMediaLink(`http://minipc:8790${path}?download=1`, endpoint), { workerId: 3, mediaId });
  for (const url of [
    `http://minipc.example:8790${path}`, `http://minipc:80${path}`, `http://name@minipc:8790${path}`,
    `http://minipc:8790${path}bad`, `http://minipc:8790/api/w/0/media/${mediaId}`
  ]) assert.equal(parseImportantMediaLink(url, endpoint), null);
  const jid = '123@s.whatsapp.net';
  assert.equal(canUseImportantMediaLink({ jid, isOwner: true, isSelfChat: true }), true);
  assert.equal(canUseImportantMediaLink({ jid: '123@lid', isAdmin: true }), true);
  assert.equal(canUseImportantMediaLink({ jid, isOwner: true, isSelfChat: false }), false);
  assert.equal(canUseImportantMediaLink({ jid, isAdmin: true, isWorker: true }), true);
  assert.equal(canUseImportantMediaLink({ jid, isWorker: true }), false);
  assert.equal(canUseImportantMediaLink({ jid: '123@g.us', isAdmin: true, isWorker: true }), false);
  assert.equal(canUseImportantMediaLink({ jid: '123@g.us', isAdmin: true }), false);
  assert.equal(canUseImportantMediaLink({ jid }), false);
});

test(',s reads an encrypted Important attachment for the owner and registered admin DMs', async () => {
  const { onMessageUpsert, state } = await import('../src/index.js');
  const { dir, store } = await makeStore();
  const owner = '628111111111@s.whatsapp.net';
  const admin = '628222222222@s.whatsapp.net';
  const stranger = '628333333333@s.whatsapp.net';
  const sent = [];
  const access = new CommandAccessStore();
  access.data = { all: false, chats: { [stranger]: true, '1@g.us': true }, admins: [{ id: 1, jid: admin }] };
  const inactive = { has: () => false };
  const overrides = {
    sock: {
      user: { id: owner },
      sendMessage: async (jid, content) => {
        sent.push({ jid, ...content });
        return { key: { remoteJid: jid, fromMe: true, id: `out-${sent.length}` } };
      }
    },
    commandAccess: access,
    tools: {},
    workerStore: { list: () => [{ id: 3, service: 'important' }], activeWorkers: () => [] },
    important: { store },
    saveRecorder: inactive, taskRecorder: inactive, anticall: inactive, pdfSessions: inactive,
    toVideoSessions: inactive, stimpaSessions: inactive, qrSessions: inactive, restoreSessions: inactive
  };
  const previous = Object.fromEntries(Object.keys(overrides).map((key) => [key, state[key]]));
  Object.assign(state, overrides);
  try {
    await fs.mkdir(TEMP_DIR, { recursive: true });
    const png = await sharp({ create: { width: 30, height: 30, channels: 3, background: 'red' } }).png().toBuffer();
    const id = await store.saveMedia(3, Date.now(), png);
    const url = `http://${os.hostname()}:${IMPORTANT_PORT}/api/w/3/media/${id}`;
    const run = (key, text) => onMessageUpsert({ messages: [{ key, message: { conversation: text } }] });
    await run({ id: 'owner', fromMe: true, remoteJid: owner }, `,s ${url}`);
    await run({ id: 'admin', fromMe: false, remoteJid: '222@lid', remoteJidAlt: admin }, `,s ${url}`);
    await run({ id: 'stranger', fromMe: false, remoteJid: stranger }, `,s ${url}`);
    await run({ id: 'group', fromMe: false, remoteJid: '1@g.us', participant: admin }, `,s ${url}`);
    await run({ id: 'external-dm', fromMe: true, remoteJid: stranger }, `,s ${url}`);
    assert.deepEqual(sent.filter(({ sticker }) => sticker).map(({ jid }) => jid), [owner, '222@lid']);
  } finally {
    Object.assign(state, previous);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('vault encrypts with a fresh IV and keeps its key across loads', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'secret.json');
  const vault = await new ImportantVault(file).load();
  const a = vault.encrypt(Buffer.from('halo'));
  const b = vault.encrypt(Buffer.from('halo'));
  assert.notDeepEqual(a, b);
  const again = await new ImportantVault(file).load();
  assert.equal(again.decrypt(a).toString(), 'halo');
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
});

test('store writes no plaintext and folds edits, deletes and reactions into messages', async () => {
  const { store, dir } = await makeStore();
  const chat = '628111@s.whatsapp.net';
  const ts = Date.parse('2026-11-20T10:00:00+07:00');
  await store.append(1, { t: 'msg', id: 'A', chat, ts, sender: chat, fromMe: false, kind: 'text', text: 'rahasia banget', pushName: 'Budi' });
  await store.append(1, { t: 'msg', id: 'B', chat, ts: ts + 1000, sender: 'me', fromMe: true, kind: 'text', text: 'oke' });
  await store.append(1, { t: 'edit', id: 'A', chat, ts: ts + 2000, sender: chat, text: 'rahasia diedit' });
  await store.append(1, { t: 'react', id: 'B', chat, ts: ts + 3000, sender: chat, emoji: '❤️' });
  await store.append(1, { t: 'del', id: 'B', chat, ts: ts + 4000, sender: 'me' });
  await store.flush();

  const files = await fs.readdir(path.join(dir, 'root', '1', 'messages'));
  for (const name of files) {
    const raw = await fs.readFile(path.join(dir, 'root', '1', 'messages', name), 'utf8');
    assert.equal(raw.includes('rahasia'), false);
  }
  const index = await fs.readFile(path.join(dir, 'root', '1', 'chats.enc'));
  assert.equal(index.includes(Buffer.from('Budi')), false);

  const fresh = new ImportantStore(path.join(dir, 'root'), store.vault);
  const list = await fresh.messages(1, chat);
  assert.deepEqual(list.map((item) => item.id), ['A', 'B']);
  assert.equal(list[0].text, 'rahasia diedit');
  assert.ok(list[0].edited);
  assert.deepEqual(list[0].history.map((item) => item.text), ['rahasia banget']);
  assert.equal(list[1].reactions[chat], '❤️');
  assert.ok(list[1].deleted);
  const [summary] = await fresh.chats(1);
  assert.equal(summary.jid, chat);
  assert.equal(summary.displayName, 'Budi');
});

test('media is stored encrypted and read back', async () => {
  const { store, dir } = await makeStore();
  const id = await store.saveMedia(2, Date.now(), Buffer.from('PNGDATA-plain'));
  const day = id.split('_')[0];
  const raw = await fs.readFile(path.join(dir, 'root', '2', 'media', day, `${id}.bin`));
  assert.equal(raw.includes(Buffer.from('PNGDATA')), false);
  assert.equal((await store.readMedia(2, id)).toString(), 'PNGDATA-plain');
  assert.equal(await store.readMedia(2, '../../secret'), null);
});

test('purgeOlderThan removes old days and their chats; purgeAll empties the worker', async () => {
  const { store, dir } = await makeStore();
  const now = Date.parse('2026-11-26T12:00:00+07:00');
  const old = '6281@s.whatsapp.net';
  const recent = '6282@s.whatsapp.net';
  await store.append(3, { t: 'msg', id: 'O', chat: old, ts: now - 10 * DAY, sender: old, kind: 'text', text: 'lama' });
  const oldMedia = await store.saveMedia(3, now - 10 * DAY, Buffer.from('x'));
  await store.append(3, { t: 'msg', id: 'R', chat: recent, ts: now - DAY, sender: recent, kind: 'text', text: 'baru' });
  const removed = await store.purgeOlderThan(3, 7, now);
  assert.equal(removed, 1);
  assert.equal(await store.readMedia(3, oldMedia), null);
  assert.deepEqual((await store.chats(3)).map((chat) => chat.jid), [recent]);
  assert.equal((await store.messages(3, old)).length, 0);
  assert.equal((await store.messages(3, recent)).length, 1);

  await store.purgeAll(3);
  await assert.rejects(fs.access(path.join(dir, 'root', '3')));
  assert.equal((await store.chats(3)).length, 0);
});

test('normalizeMessage reads text, media, edits, deletes and reactions', () => {
  const base = { key: { remoteJid: '628@s.whatsapp.net', id: 'X1', fromMe: false }, messageTimestamp: 1_700_000_000, pushName: 'Ani' };
  const text = normalizeMessage({ ...base, message: { conversation: 'halo' } });
  assert.equal(text.t, 'msg');
  assert.equal(text.kind, 'text');
  assert.equal(text.text, 'halo');
  assert.equal(text.ts, 1_700_000_000_000);

  const image = normalizeMessage({ ...base, message: { imageMessage: { mimetype: 'image/jpeg', caption: 'foto', fileLength: 1234 } } });
  assert.equal(image.kind, 'image');
  assert.equal(image.media.size, 1234);
  assert.equal(image.text, 'foto');

  const voice = normalizeMessage({ ...base, message: { audioMessage: { ptt: true, seconds: 3 } } });
  assert.equal(voice.kind, 'voice');

  const del = normalizeMessage({ ...base, message: { protocolMessage: { type: 0, key: { id: 'X0' } } } });
  assert.deepEqual([del.t, del.id], ['del', 'X0']);

  const edit = normalizeMessage({ ...base, message: { protocolMessage: { type: 14, key: { id: 'X0' }, editedMessage: { conversation: 'baru' } } } });
  assert.deepEqual([edit.t, edit.text], ['edit', 'baru']);

  const react = normalizeMessage({ ...base, message: { reactionMessage: { key: { id: 'X0' }, text: '👍' } } });
  assert.deepEqual([react.t, react.emoji], ['react', '👍']);

  assert.equal(normalizeMessage({ ...base, key: { ...base.key, remoteJid: 'status@broadcast' }, message: { conversation: 'x' } }), null);
  assert.equal(normalizeMessage({ ...base, message: { protocolMessage: { type: 3 } } }), null);
});

test('recorder stores incoming and outgoing (append) messages with media once', async () => {
  const { store } = await makeStore();
  let downloads = 0;
  const recorder = new ImportantRecorder({
    store,
    fetchImpl: async () => ({ ok: false }),
    downloadMedia: async () => { downloads += 1; return { buffer: Buffer.from('img'), mimetype: 'image/jpeg' }; }
  });
  const sock = { profilePictureUrl: async () => null, groupMetadata: async () => ({}) };
  const chat = '628@s.whatsapp.net';
  const incoming = { key: { remoteJid: chat, id: 'I1', fromMe: false }, messageTimestamp: 1_700_000_000, pushName: 'Ani', message: { imageMessage: { mimetype: 'image/jpeg' } } };
  const outgoing = { key: { remoteJid: chat, id: 'O1', fromMe: true }, messageTimestamp: 1_700_000_010, message: { conversation: 'siap' } };
  await recorder.record(5, sock, { type: 'notify', messages: [incoming] });
  await recorder.record(5, sock, { type: 'notify', messages: [incoming] });
  await recorder.record(5, sock, { type: 'append', messages: [outgoing] });
  const list = await store.messages(5, chat);
  assert.deepEqual(list.map((item) => [item.id, item.fromMe]), [['I1', false], ['O1', true]]);
  assert.equal(downloads, 1);
  assert.equal((await store.readMedia(5, list[0].media.id)).toString(), 'img');
  assert.equal((await store.contacts(5))[chat], 'Ani');
});

function encryptSecretEdit(secret, messageId, sender, message) {
  const key0 = crypto.createHmac('sha256', Buffer.alloc(32)).update(secret).digest();
  const sign = Buffer.concat([Buffer.from(messageId), Buffer.from(sender), Buffer.from(sender), Buffer.from('Message Edit'), Buffer.from([1])]);
  const key = crypto.createHmac('sha256', key0).update(sign).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(proto.Message.encode(message).finish()), cipher.final()]);
  return { encPayload: Buffer.concat([body, cipher.getAuthTag()]), encIv: iv, secretEncType: 2 };
}

test('encrypted edits (secretEncryptedMessage) are decrypted with the stored messageSecret', async () => {
  const { store } = await makeStore();
  const recorder = new ImportantRecorder({ store, fetchImpl: async () => ({ ok: false }), downloadMedia: async () => null });
  const lid = '1234@lid';
  const pn = '628111@s.whatsapp.net';
  const sock = {
    profilePictureUrl: async () => null,
    groupMetadata: async () => ({}),
    signalRepository: { lidMapping: { getPNForLID: async (jid) => (jid === lid ? pn : null), getLIDForPN: async () => null } }
  };
  const chat = '1203@g.us';
  const secret = crypto.randomBytes(32);
  const original = { key: { remoteJid: chat, id: 'M1', participant: lid, fromMe: false }, messageTimestamp: 1_700_000_000, message: { conversation: 'lama', messageContextInfo: { messageSecret: secret } } };
  await recorder.record(3, sock, { type: 'notify', messages: [original] });

  // The edit is keyed with the phone-number form; the recorder only sees the LID and must map it.
  const enc = encryptSecretEdit(secret, 'M1', pn, { conversation: 'baru' });
  assert.equal(decryptSecretEncrypted(enc, { secret, messageId: 'M1', senders: [lid, pn] }).conversation, 'baru');
  assert.equal(decryptSecretEncrypted(enc, { secret: crypto.randomBytes(32), messageId: 'M1', senders: [lid, pn] }), null);
  const edit = { key: { remoteJid: chat, id: 'E1', participant: lid, fromMe: false }, messageTimestamp: 1_700_000_050, message: { secretEncryptedMessage: { ...enc, targetMessageKey: { id: 'M1', remoteJid: chat } } } };
  await recorder.record(3, sock, { type: 'notify', messages: [edit] });

  // Edit of a message recorded before secrets were kept: only marked as edited.
  const old = { key: { remoteJid: chat, id: 'M0', participant: lid, fromMe: false }, messageTimestamp: 1_700_000_001, message: { conversation: 'tetap' } };
  const oldEdit = { key: { remoteJid: chat, id: 'E0', participant: lid, fromMe: false }, messageTimestamp: 1_700_000_060, message: { secretEncryptedMessage: { ...encryptSecretEdit(crypto.randomBytes(32), 'M0', pn, { conversation: 'x' }), targetMessageKey: { id: 'M0', remoteJid: chat } } } };
  await recorder.record(3, sock, { type: 'notify', messages: [old, oldEdit] });

  const list = await store.messages(3, chat);
  const byId = Object.fromEntries(list.map((item) => [item.id, item]));
  assert.deepEqual(Object.keys(byId).sort(), ['M0', 'M1']);
  assert.equal(byId.M1.text, 'baru');
  assert.equal(byId.M1.history[0].text, 'lama');
  assert.equal(byId.M0.text, 'tetap');
  assert.ok(byId.M0.edited);
  assert.equal(normalizeMessage({ key: { remoteJid: chat, id: 'R1' }, message: { encReactionMessage: {} } }), null);
});

test('the messageSecret of an own DM is kept from the deviceSentMessage wrapper', () => {
  const secret = crypto.randomBytes(32);
  const pad = (message) => Buffer.concat([proto.Message.encode(message).finish(), Buffer.alloc(5, 5)]);
  const wrapped = pad({ deviceSentMessage: { destinationJid: '62@s.whatsapp.net', message: { conversation: 'halo' } }, messageContextInfo: { messageSecret: secret } });
  const inner = proto.Message.decode(unpadRandomMax16(keepDeviceSentSecret(wrapped))).deviceSentMessage;
  assert.deepEqual(Buffer.from(inner.message.messageContextInfo.messageSecret), secret);
  assert.equal(inner.message.conversation, 'halo');
  assert.equal(inner.destinationJid, '62@s.whatsapp.net');

  const plain = pad({ conversation: 'biasa', messageContextInfo: { messageSecret: secret } });
  assert.equal(keepDeviceSentSecret(plain), plain, 'other messages pass through untouched');
});

test('the chat list preview follows an edit of the newest message only', async () => {
  const { store } = await makeStore();
  const chat = '62@s.whatsapp.net';
  const message = (id, ts, text) => ({ t: 'msg', id, chat, ts, sender: chat, fromMe: false, kind: 'text', text });
  await store.append(3, message('A', 1_700_000_000_000, 'satu'));
  await store.append(3, message('B', 1_700_000_001_000, 'dua'));
  const preview = async () => (await store.chats(3)).find((item) => item.jid === chat).lastPreview;
  await store.append(3, { t: 'edit', id: 'A', chat, ts: 1_700_000_002_000, text: 'satu baru' });
  assert.equal(await preview(), 'dua');
  await store.append(3, { t: 'edit', id: 'B', chat, ts: 1_700_000_003_000, text: 'dua baru' });
  assert.equal(await preview(), 'dua baru');
});

test('a message deleted for me stays readable and is marked, even when the mark was stored first', async () => {
  const { store } = await makeStore();
  const chat = '62@s.whatsapp.net';
  const now = 1_700_000_000_000;
  await store.append(3, { t: 'dfm', id: 'A', chat, ts: now + 500 });
  await store.append(3, { t: 'msg', id: 'A', chat, ts: now, sender: 'me', fromMe: true, kind: 'text', text: 'halo' });
  const [message] = await store.messages(3, chat);
  assert.deepEqual([message.text, message.deletedForMe, message.deleted], ['halo', now + 500, undefined]);
});

test('Web UI routes: delete for everyone, backup folder and webhooks', async () => {
  const dir = await tempDir();
  const auth = await new ImportantAuth(path.join(dir, 'auth.json')).load();
  const key = await auth.createKey();
  const { store } = await makeStore();
  const calls = [];
  const record = (name, result) => async (...args) => { calls.push([name, ...args]); return result; };
  const web = new ImportantWeb({
    auth, store, host: '127.0.0.1', port: 0,
    workers: { isImportant: () => true, list: async () => [], avatar: async () => null },
    compose: { deleteForEveryone: async (worker, jid, id) => { if (id === 'OLD') throw new Error('terlalu lama'); calls.push(['revoke', worker, jid, id]); return { ok: true, deleted: 5 }; } },
    backup: { get: record('backup-get', { mode: 'group' }), update: record('backup-set', { mode: 'local' }) },
    webhooks: { list: record('list', { hooks: [] }), groups: record('groups', []), create: record('create', {}), update: record('update', {}), remove: record('remove', {}), regenerate: record('regenerate', {}), test: record('test') }
  });
  await web.start();
  const base = `http://127.0.0.1:${web.server.address().port}`;
  try {
    for (const route of ['/api/backup', '/api/webhooks']) assert.equal((await fetch(base + route)).status, 401);
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'X-Requested-With': 'iw', 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
    const headers = { cookie: login.headers.get('set-cookie').split(';')[0], 'X-Requested-With': 'iw', 'Content-Type': 'application/json' };
    const send = (route, method = 'GET', body = undefined) => fetch(base + route, { method, headers, body: body && JSON.stringify(body) });
    const chat = encodeURIComponent('62@s.whatsapp.net');
    assert.deepEqual(await (await send(`/api/w/me/chats/${chat}/delete-message`, 'POST', { id: 'A' })).json(), { ok: true, deleted: 5 });
    const old = await send(`/api/w/me/chats/${chat}/delete-message`, 'POST', { id: 'OLD' });
    assert.equal(old.status, 400);
    assert.match((await old.json()).error, /terlalu lama/);
    const id = 'a1b2c3d4e5f6';
    await send('/api/backup', 'PUT', { mode: 'local', path: '/x' });
    await send('/api/webhooks');
    await send('/api/webhooks/groups?sender=me');
    await send('/api/webhooks', 'POST', { name: 'CI' });
    await send(`/api/webhooks/${id}`, 'PUT', { enabled: false });
    await send(`/api/webhooks/${id}/regenerate`, 'POST', {});
    await send(`/api/webhooks/${id}/test`, 'POST', {});
    await send(`/api/webhooks/${id}`, 'DELETE');
    assert.equal((await send('/api/webhooks/nope', 'DELETE')).status, 404);
    assert.deepEqual(calls, [
      ['revoke', 'me', '62@s.whatsapp.net', 'A'], ['backup-set', { mode: 'local', path: '/x' }], ['list'], ['groups', 'me'],
      ['create', { name: 'CI' }], ['update', id, { enabled: false }], ['regenerate', id], ['test', id], ['remove', id]
    ]);
  } finally {
    await web.stop();
  }
});

test('auth shows a key once, verifies it loosely, rate limits and resets', async () => {
  const dir = await tempDir();
  let now = 1_000_000;
  const file = path.join(dir, 'auth.json');
  const auth = await new ImportantAuth(file, { now: () => now }).load();
  assert.equal(auth.hasKey(), false);
  const key = await auth.createKey();
  assert.match(key, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){5}$/);
  assert.equal((await fs.readFile(file, 'utf8')).includes(normalizeKey(key)), false);

  const { token } = await auth.login(key.toLowerCase().replaceAll('-', ' '), 'ip1');
  assert.ok(auth.check(token));
  const reloaded = await new ImportantAuth(file, { now: () => now }).load();
  assert.ok(reloaded.check(token), 'session survives restart');

  for (let i = 0; i < 5; i += 1) assert.equal((await auth.login('salah', 'ip2')).token, undefined);
  assert.ok((await auth.login(key, 'ip2')).retryAfter > 0, 'blocked after 5 failures');
  now += 16 * 60 * 1000;
  assert.ok((await auth.login(key, 'ip2')).token, 'unblocked after window');

  const next = await auth.createKey();
  assert.notEqual(next, key);
  assert.equal(auth.check(token), false, 'reset logs out old sessions');
  assert.equal(auth.verify(key), false);
  assert.ok(auth.verify(next));
  assert.notEqual(generateKey(), generateKey());
});

test('web UI requires the key and only serves important workers', async () => {
  const { store } = await makeStore();
  const dir = await tempDir();
  const auth = await new ImportantAuth(path.join(dir, 'auth.json')).load();
  const key = await auth.createKey();
  let retention = false;
  const exported = [];
  const web = new ImportantWeb({
    auth,
    store,
    exportSticker: async (image, audio) => {
      exported.push([image.toString(), audio?.toString() || null]);
      return audio ? { buffer: Buffer.from('mp4'), mimetype: 'video/mp4', ext: 'mp4' } : { buffer: Buffer.from('gif'), mimetype: 'image/gif', ext: 'gif' };
    },
    port: 0,
    host: '127.0.0.1',
    workers: {
      isImportant: (id) => Number(id) === 7,
      list: async () => [{ id: 7, name: 'W', phone: '62', status: 'online' }],
      avatar: async () => null,
      retention: () => retention,
      setRetention: async (_, value) => { retention = value; }
    }
  });
  web.port = 0;
  await web.start();
  const { port } = web.server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await fetch(`${base}/api/workers`)).status, 401);
    assert.equal((await fetch(`${base}/`)).status, 200);
    const headers = { 'X-Requested-With': 'iw', 'Content-Type': 'application/json' };
    assert.equal((await fetch(`${base}/api/login`, { method: 'POST', headers, body: JSON.stringify({ key: 'nope' }) })).status, 401);
    assert.equal((await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) })).status, 403);
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers, body: JSON.stringify({ key }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    const auth1 = { cookie };
    assert.equal((await (await fetch(`${base}/api/workers`, { headers: auth1 })).json()).workers[0].id, 7);
    assert.equal((await fetch(`${base}/api/w/8/chats`, { headers: auth1 })).status, 404);

    const chat = '628@s.whatsapp.net';
    const mediaId = await store.saveMedia(7, Date.now(), Buffer.from('hello media'));
    await store.append(7, { t: 'msg', id: 'M', chat, ts: Date.now(), sender: chat, kind: 'document', text: '', media: { id: mediaId } });
    const chats = await (await fetch(`${base}/api/w/7/chats`, { headers: auth1 })).json();
    assert.equal(chats.chats[0].jid, chat);
    const messages = await (await fetch(`${base}/api/w/7/chats/${encodeURIComponent(chat)}/messages`, { headers: auth1 })).json();
    assert.equal(messages.messages[0].id, 'M');
    const stats = await (await fetch(`${base}/api/w/7/chats/${encodeURIComponent(chat)}/stats?range=24h`, { headers: auth1 })).json();
    assert.equal(stats.total, 1);
    assert.equal(stats.kinds.document, 1);
    const badRange = await fetch(`${base}/api/w/7/chats/${encodeURIComponent(chat)}/stats?range=99y`, { headers: auth1 });
    assert.equal(badRange.status, 400);
    // A referenced chat that is not in this account is refused before anything is sent to the AI.
    const ask = (extraChats) => fetch(`${base}/api/w/7/chats/${encodeURIComponent(chat)}/assistant`, { method: 'POST', headers: { ...auth1, 'X-Requested-With': 'iw', 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'hai', extraChats }) });
    const unknown = await ask(['nobody@g.us']);
    assert.equal(unknown.status, 400);
    assert.match((await unknown.json()).error, /tidak ditemukan/);
    assert.equal((await ask('nobody@g.us')).status, 400, 'not a list');
    const media = await fetch(`${base}/api/w/7/media/${mediaId}`, { headers: { ...auth1, range: 'bytes=0-4' } });
    assert.equal(media.status, 206);
    assert.equal(await media.text(), 'hello');

    const stickerId = await store.saveMedia(7, Date.now(), Buffer.from('webp'));
    const soundId = await store.saveMedia(7, Date.now(), Buffer.from('ogg'));
    const asVideo = await fetch(`${base}/api/w/7/sticker/${stickerId}?audio=${soundId}`, { headers: auth1 });
    assert.equal(asVideo.headers.get('content-type'), 'video/mp4');
    assert.match(asVideo.headers.get('content-disposition'), /attachment; filename="sticker-.+\.mp4"/);
    const asGif = await fetch(`${base}/api/w/7/sticker/${stickerId}`, { headers: auth1 });
    assert.equal(asGif.headers.get('content-type'), 'image/gif');
    assert.deepEqual(exported, [['webp', 'ogg'], ['webp', null]]);
    assert.equal((await fetch(`${base}/api/w/7/sticker/${stickerId}`)).status, 401);

    await store.append(7, { t: 'msg', id: 'T', chat, ts: Date.now() + 1, sender: chat, pushName: 'Budi', kind: 'text', text: 'halo' });
    const txt = await fetch(`${base}/api/w/7/chats/${encodeURIComponent(chat)}/export`, { headers: auth1 });
    assert.equal(txt.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.match(txt.headers.get('content-disposition'), /attachment; filename="chat-.+\.txt"/);
    assert.match(await txt.text(), /\] Budi : halo/);
    // Exercise server-side filters and exact cursors with historical messages sharing a timestamp.
    const oldTs = Date.parse('2026-01-02T23:59:59+07:00');
    const oldChat = '629@s.whatsapp.net';
    await store.append(7, { t: 'msg', id: 'A', chat: oldChat, ts: oldTs, kind: 'text', text: 'lama' });
    await store.append(7, { t: 'msg', id: 'B', chat: oldChat, ts: oldTs, kind: 'text', text: 'sebelum', fromMe: true });
    await store.append(7, { t: 'edit', id: 'B', chat: oldChat, ts: oldTs + 2000, text: 'Laporan Januari' });
    const workerApi = `${base}/api/w/7/chats`;
    const oldApi = `${workerApi}/${encodeURIComponent(oldChat)}`;
    const get = (url) => fetch(url, { headers: auth1 });
    const search = await (await get(`${workerApi}/search?q=januari&from=2026-01-02&to=2026-01-02&direction=out&status=edited&kind=text`)).json();
    assert.deepEqual(search.messages.map(({ id }) => id), ['B']);
    assert.equal(search.messages[0].text, 'Laporan Januari');
    assert.equal((await fetch(`${workerApi}/search`)).status, 401);
    assert.equal((await get(`${workerApi}/search?from=2026-02-30`)).status, 400);
    assert.equal((await get(`${oldApi}/export?from=2026-01-03&to=2026-01-02`)).status, 400);
    const anchor = await (await get(`${oldApi}/messages?before=${oldTs}&anchor=B&limit=1`)).json();
    assert.deepEqual(anchor.messages.map(({ id }) => id), ['B']);
    assert.equal(anchor.hasMore, true);
    const older = await (await get(`${oldApi}/messages?before=${oldTs}&beforeId=B&limit=1`)).json();
    assert.deepEqual(older.messages.map(({ id }) => id), ['A']);
    assert.equal(older.hasMore, false);
    // Newer page after a search jump: messages after the cursor, including same-timestamp ones.
    await store.append(7, { t: 'msg', id: 'C', chat: oldChat, ts: oldTs + 5000, kind: 'text', text: 'sesudah' });
    const newerA = await (await get(`${oldApi}/messages?after=${oldTs}&afterId=A&limit=1`)).json();
    assert.deepEqual(newerA.messages.map(({ id }) => id), ['B']);
    assert.equal(newerA.hasNewer, true);
    const newerB = await (await get(`${oldApi}/messages?after=${oldTs}&afterId=B&limit=5`)).json();
    assert.deepEqual(newerB.messages.map(({ id }) => id), ['C']);
    assert.equal(newerB.hasNewer, false);
    // Search by a specific sender: name or number, never the worker's own messages.
    const byName = await (await get(`${workerApi}/search?sender=budi`)).json();
    assert.deepEqual(byName.messages.map(({ id }) => id).sort(), ['M', 'T']);
    const byNumber = await (await get(`${workerApi}/search?sender=${encodeURIComponent('+629')}`)).json();
    assert.deepEqual(byNumber.messages.map(({ id }) => id).sort(), ['A', 'C']);
    const gallery = await (await get(`${workerApi}/${encodeURIComponent(chat)}/media?kind=document`)).json();
    assert.deepEqual(gallery.messages.map(({ id }) => id), ['M']);
    const jsonExport = await get(`${oldApi}/export?format=json&from=2026-01-02&to=2026-01-02`);
    assert.match(jsonExport.headers.get('content-disposition'), /\.json/);
    assert.deepEqual((await jsonExport.json()).messages.map(({ id }) => id), ['A', 'B']);
    const settings = await (await get(`${base}/api/w/7/settings`)).json();
    assert.ok(settings.breakdown.messages > 0);
    assert.ok(settings.breakdown.media > 0);
    assert.ok(settings.breakdown.expiring > 0);

    const off = await fetch(`${base}/api/w/7/chats/${encodeURIComponent(chat)}/logging`, { method: 'PUT', headers: { ...headers, ...auth1 }, body: JSON.stringify({ enabled: false }) });
    assert.deepEqual(await off.json(), { ok: true, logging: false });
    assert.equal(await store.isPaused(7, chat), true);

    const mediaSaving = (enabled) => fetch(`${workerApi}/${encodeURIComponent(chat)}/media-saving`, { method: 'PUT', headers: { ...headers, ...auth1 }, body: JSON.stringify({ enabled }) });
    assert.deepEqual(await (await mediaSaving(false)).json(), { ok: true, mediaSaving: false });
    assert.equal(await store.isMediaOff(7, chat), true);
    assert.deepEqual(await (await mediaSaving(true)).json(), { ok: true, mediaSaving: true });
    const deleteAll = (withAuth) => fetch(`${workerApi}/${encodeURIComponent(chat)}/delete-all-media`, { method: 'POST', headers: { ...headers, ...withAuth } });
    assert.equal((await deleteAll({})).status, 401);
    const deleted = await (await deleteAll(auth1)).json();
    assert.ok(deleted.count > 0);
    assert.deepEqual(await (await deleteAll(auth1)).json(), { ok: true, count: 0 });

    const setArchive = (jid, archived, withAuth = auth1) => fetch(`${workerApi}/${encodeURIComponent(jid)}/archive`, { method: 'PUT', headers: { ...headers, ...withAuth }, body: JSON.stringify({ archived }) });
    const archivedJids = async () => (await (await get(workerApi)).json()).chats.filter((item) => item.archived).map((item) => item.jid);
    assert.equal((await setArchive(oldChat, true, {})).status, 401);
    assert.equal((await setArchive('999@s.whatsapp.net', true)).status, 404);
    assert.deepEqual(await (await setArchive(oldChat, true)).json(), { ok: true, archived: true });
    await store.append(7, { t: 'msg', id: 'D', chat: oldChat, ts: oldTs + 6000, kind: 'text', text: 'baru' });
    assert.deepEqual(await archivedJids(), [oldChat], 'a new message does not take it out of the archive');
    assert.deepEqual(await (await setArchive(oldChat, false)).json(), { ok: true, archived: false });
    assert.deepEqual(await archivedJids(), []);

    const put = await fetch(`${base}/api/w/7/retention`, { method: 'PUT', headers: { ...headers, ...auth1 }, body: JSON.stringify({ enabled: true }) });
    assert.equal(put.status, 200);
    assert.equal(retention, true);
    assert.equal((await fetch(`${base}/api/w/7/data`, { method: 'DELETE', headers: { ...headers, ...auth1 } })).status, 200);
    assert.equal((await (await fetch(`${base}/api/w/7/chats`, { headers: auth1 })).json()).chats.length, 0);

    await auth.createKey();
    assert.equal((await fetch(`${base}/api/workers`, { headers: auth1 })).status, 401);
  } finally {
    await web.stop();
  }
});

test('sound sticker keeps its audio as a second encrypted media file', async () => {
  const { store } = await makeStore();
  const recorder = new ImportantRecorder({
    store,
    fetchImpl: async () => ({ ok: false }),
    downloadMedia: async () => ({ buffer: Buffer.from('webp'), mimetype: 'image/webp', audio: { buffer: Buffer.from('ogg'), mimetype: 'audio/ogg' } })
  });
  const chat = '628@s.whatsapp.net';
  const message = { key: { remoteJid: chat, id: 'S1', fromMe: false }, messageTimestamp: 1_700_000_000, message: { stickerMessage: { mimetype: 'image/webp', soundAudio: { seconds: 4 } } } };
  await recorder.record(6, null, { type: 'notify', messages: [message] });
  const [saved] = await store.messages(6, chat);
  assert.equal(saved.media.sound, true);
  assert.equal(saved.media.soundSeconds, 4);
  assert.equal((await store.readMedia(6, saved.media.audioId)).toString(), 'ogg');
  assert.match((await store.chats(6))[0].lastPreview, /🔊/);
});

test('exportText writes [time] name : message with media as labels', async () => {
  const { store } = await makeStore();
  const group = '120@g.us';
  const ts = Date.UTC(2026, 10, 26, 7, 5); // 14:05 WIB
  await store.setContact(3, '628111@s.whatsapp.net', 'Ani');
  await store.updateChat(3, group, { name: 'Keluarga' });
  await store.append(3, { t: 'msg', id: 'A', chat: group, ts, sender: '628111@s.whatsapp.net', kind: 'text', text: 'halo\nsemua' });
  await store.append(3, { t: 'msg', id: 'B', chat: group, ts: ts + 1000, sender: '99@lid', pushName: 'Budi', kind: 'sticker', text: '', media: {} });
  await store.append(3, { t: 'msg', id: 'C', chat: group, ts: ts + 2000, sender: 'me', fromMe: true, kind: 'video', text: 'lihat', media: {} });
  await store.append(3, { t: 'msg', id: 'D', chat: group, ts: ts + 3000, sender: '6281234567@s.whatsapp.net', kind: 'document', text: '', media: { fileName: 'a.pdf' } });
  await store.append(3, { t: 'del', id: 'D', chat: group, ts: ts + 4000, sender: '6281234567@s.whatsapp.net' });
  const { title, text } = await store.exportText(3, group, { meName: 'Worker X' });
  assert.equal(title, 'Keluarga');
  const rows = text.split('\n').filter((row) => row.startsWith('['));
  assert.deepEqual(rows, [
    '[26/11/2026 14:05] Ani : halo',
    '[26/11/2026 14:05] Budi : [stiker]',
    '[26/11/2026 14:05] Worker X : [video] lihat',
    '[26/11/2026 14:05] +6281234567 : [dokumen: a.pdf] (dihapus)'
  ]);
  assert.match(text, /\n  semua\n/);
});

test('an archived chat emptied by retention is unlisted but comes back archived', async () => {
  const { store } = await makeStore();
  const old = Date.now() - 20 * 86_400_000;
  const [kept, plain] = ['1@s.whatsapp.net', '2@s.whatsapp.net'];
  for (const chat of [kept, plain]) await store.append(7, { t: 'msg', id: 'A', chat, ts: old, kind: 'text', text: 'x' });
  await store.setArchived(7, kept, true);
  await store.purgeOlderThan(7, 7);
  assert.deepEqual(await store.chats(7), []);
  for (const chat of [kept, plain]) await store.append(7, { t: 'msg', id: 'B', chat, ts: Date.now(), kind: 'text', text: 'y' });
  const archived = Object.fromEntries((await store.chats(7)).map((chat) => [chat.jid, Boolean(chat.archived)]));
  assert.deepEqual(archived, { [kept]: true, [plain]: false });
});

test('retention keeps a chat with its log off: still off, still listed, without message text', async () => {
  const { store } = await makeStore();
  const old = Date.now() - 20 * 86_400_000;
  const [off, noMedia] = ['1@s.whatsapp.net', '2@s.whatsapp.net'];
  for (const chat of [off, noMedia]) await store.append(7, { t: 'msg', id: 'A', chat, ts: old, kind: 'text', text: 'rahasia', pushName: 'Ani' });
  await store.setLogging(7, off, false);
  await store.setMediaSaving(7, noMedia, false);
  for (let pass = 0; pass < 2; pass += 1) await store.purgeOlderThan(7, 7);
  const list = await store.chats(7);
  assert.deepEqual(list.map((chat) => [chat.jid, chat.paused, chat.displayName, chat.lastTs]), [[off, true, 'Ani', old]]);
  assert.equal(JSON.stringify(list).includes('rahasia'), false);
  assert.equal(await store.isPaused(7, off), true);
  assert.equal(await store.isMediaOff(7, noMedia), true);
});

test('recorder skips chats whose logging is switched off', async () => {
  const { store } = await makeStore();
  let downloads = 0;
  const recorder = new ImportantRecorder({ store, fetchImpl: async () => ({ ok: false }), downloadMedia: async () => { downloads += 1; return { buffer: Buffer.from('x') }; } });
  const sock = { profilePictureUrl: async () => null, groupMetadata: async () => ({}) };
  const chat = '628@s.whatsapp.net';
  const message = (id) => ({ key: { remoteJid: chat, id, fromMe: false }, messageTimestamp: 1_700_000_000, message: { imageMessage: { mimetype: 'image/jpeg' } } });
  await store.setLogging(9, chat, false);
  await recorder.record(9, sock, { type: 'notify', messages: [message('P1')] });
  assert.equal((await store.messages(9, chat)).length, 0);
  assert.equal(downloads, 0);
  await store.setLogging(9, chat, true);
  await recorder.record(9, sock, { type: 'notify', messages: [message('P2')] });
  assert.deepEqual((await store.messages(9, chat)).map((item) => item.id), ['P2']);
});

test('netbirdAddress reads the CLI status and falls back to the wt0 interface', async () => {
  const status = JSON.stringify({ netbirdIp: '100.122.76.124/16', fqdn: 'minipc.netbird.cloud' });
  assert.deepEqual(await netbirdAddress({ run: async () => ({ stdout: status }), interfaces: () => ({}) }),
    { ip: '100.122.76.124', fqdn: 'minipc.netbird.cloud' });
  const interfaces = () => ({ eth0: [{ family: 'IPv4', address: '192.168.1.2' }], wt0: [{ family: 'IPv4', address: '100.122.1.1', internal: false }] });
  assert.deepEqual(await netbirdAddress({ run: async () => { throw new Error('no cli'); }, interfaces }), { ip: '100.122.1.1', fqdn: null });
  assert.equal(await netbirdAddress({ run: async () => { throw new Error('no cli'); }, interfaces: () => ({}) }), null);
});

test('web UI listens on every VPN address (Tailscale and NetBird)', async () => {
  const { store } = await makeStore();
  const dir = await tempDir();
  const auth = await new ImportantAuth(path.join(dir, 'auth.json')).load();
  const web = new ImportantWeb({
    auth, store, port: 0,
    resolveHost: async () => [{ ip: '127.0.0.1', kind: 'tailscale' }, { ip: '127.0.0.2', kind: 'netbird', name: 'minipc.netbird.cloud' }],
    workers: { isImportant: () => true, list: async () => [], avatar: async () => null, retention: () => false, setRetention: async () => {} }
  });
  try {
    await web.start();
    assert.equal(web.running, true);
    assert.deepEqual(web.hosts.map((host) => host.kind), ['tailscale', 'netbird']);
    for (const server of web.servers.values()) {
      const { address, port } = server.address();
      const response = await fetch(`http://${address}:${port}/`);
      assert.equal(response.status, 200);
    }
  } finally {
    await web.stop();
  }
  assert.equal(web.running, false);
});

test('Web UI compose and status routes pass payloads through and require login', async () => {
  const { store } = await makeStore();
  const dir = await tempDir();
  const auth = await new ImportantAuth(path.join(dir, 'auth.json')).load();
  const key = await auth.createKey();
  const calls = [];
  const web = new ImportantWeb({
    auth, store, port: 0, host: '127.0.0.1',
    workers: { isImportant: (id) => id === 'me' || Number(id) === 7, list: async () => [], avatar: async () => null, retention: () => false, setRetention: async () => {} },
    compose: {
      send: async (workerId, jid, payload) => {
        calls.push({ workerId, jid, payload });
        if (payload.text === ',bad') throw new Error('Command gagal');
        return { ok: true, command: null, sent: ['S1'], log: [], errors: [] };
      }
    },
    status: { get: async () => ({ now: 1, bot: { enabled: true } }), action: async (name) => { if (name !== 'pause') throw new Error('Aksi tidak dikenal.'); return 'Bot di-pause.'; } }
  });
  await web.start();
  const { port } = web.server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const headers = { 'X-Requested-With': 'iw', 'Content-Type': 'application/json' };
    const chat = encodeURIComponent('628@s.whatsapp.net');
    assert.equal((await fetch(`${base}/api/w/me/chats/${chat}/send`, { method: 'POST', headers, body: '{"text":"x"}' })).status, 401);
    assert.equal((await fetch(`${base}/api/status`)).status, 401);
    assert.equal((await fetch(`${base}/status`)).status, 200);
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers, body: JSON.stringify({ key }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const withCookie = { ...headers, cookie };

    const sent = await fetch(`${base}/api/w/me/chats/${chat}/send`, { method: 'POST', headers: withCookie, body: JSON.stringify({ text: 'halo', quotedId: 'Q1' }) });
    assert.equal(sent.status, 200);
    assert.deepEqual(calls.at(-1), { workerId: 'me', jid: '628@s.whatsapp.net', payload: { text: 'halo', quotedId: 'Q1' } });

    const upload = await fetch(`${base}/api/w/7/chats/${chat}/send-media`, {
      method: 'POST',
      headers: { cookie, 'X-Requested-With': 'iw', 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('a b.png'), 'X-Caption': encodeURIComponent(',s -q 50') },
      body: Buffer.from('png-bytes')
    });
    assert.equal(upload.status, 200);
    const last = calls.at(-1);
    assert.equal(last.workerId, 7);
    assert.equal(last.payload.text, ',s -q 50');
    assert.equal(last.payload.upload.fileName, 'a b.png');
    assert.equal(last.payload.upload.mimetype, 'image/png');
    assert.equal(last.payload.upload.buffer.toString(), 'png-bytes');

    const bad = await fetch(`${base}/api/w/me/chats/${chat}/send`, { method: 'POST', headers: withCookie, body: JSON.stringify({ text: ',bad' }) });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, 'Command gagal');

    assert.equal((await (await fetch(`${base}/api/status`, { headers: withCookie })).json()).bot.enabled, true);
    const action = await fetch(`${base}/api/status/action`, { method: 'POST', headers: withCookie, body: JSON.stringify({ action: 'pause' }) });
    assert.equal((await action.json()).message, 'Bot di-pause.');
    assert.equal((await fetch(`${base}/api/status/action`, { method: 'POST', headers: withCookie, body: JSON.stringify({ action: 'nope' }) })).status, 400);
  } finally {
    await web.stop();
  }
});

test('Web UI GIF search: needs a login, proxies previews by id, and sends as sticker or GIF', async () => {
  const { store } = await makeStore();
  const auth = await new ImportantAuth(path.join(await tempDir(), 'auth.json')).load();
  const key = await auth.createKey();
  const calls = [];
  const web = new ImportantWeb({
    auth, store, port: 0, host: '127.0.0.1',
    workers: { isImportant: (id) => id === 'me', list: async () => [], avatar: async () => null, retention: () => false, setRetention: async () => {} },
    gifs: {
      search: async (q, page) => { if (!q) throw new Error('Isi kata kunci dulu.'); return { items: [{ id: 'k-1', title: q, provider: 'KLIPY' }], more: false, configured: true, failed: [], page }; },
      preview: async (id) => (id === 'k-1' ? { buffer: Buffer.from('webp'), mimetype: 'image/webp' } : null)
    },
    compose: { sendGif: async (...args) => { calls.push(args); return { ok: true, sent: ['G1'] }; } }
  });
  await web.start();
  const base = `http://127.0.0.1:${web.server.address().port}`;
  try {
    const headers = { 'X-Requested-With': 'iw', 'Content-Type': 'application/json' };
    const send = `${base}/api/w/me/chats/${encodeURIComponent('628@s.whatsapp.net')}/send-gif`;
    for (const url of [`${base}/api/gifs?q=x`, `${base}/api/gifs/k-1/preview`]) assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(send, { method: 'POST', headers, body: '{"id":"k-1"}' })).status, 401);
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers, body: JSON.stringify({ key }) });
    const withCookie = { ...headers, cookie: login.headers.get('set-cookie').split(';')[0] };
    const get = (route) => fetch(`${base}${route}`, { headers: withCookie });
    assert.equal((await (await get('/api/gifs?q=kucing%20kaget&page=2')).json()).items[0].title, 'kucing kaget');
    assert.equal((await get('/api/gifs?q=')).status, 400);
    const preview = await get('/api/gifs/k-1/preview');
    assert.equal(preview.headers.get('content-type'), 'image/webp');
    assert.equal((await get('/api/gifs/k-2/preview')).status, 404);
    for (const as of ['gif', 'other']) assert.equal((await fetch(send, { method: 'POST', headers: withCookie, body: JSON.stringify({ id: 'k-1', as }) })).status, 200);
    assert.deepEqual(calls, ['gif', 'sticker'].map((as) => ['me', '628@s.whatsapp.net', { id: 'k-1', as, quotedId: null }]));
  } finally {
    await web.stop();
  }
});

test('Web UI trigger route reads and saves through the workers adapter', async () => {
  const { store } = await makeStore();
  const dir = await tempDir();
  const auth = await new ImportantAuth(path.join(dir, 'auth.json')).load();
  const key = await auth.createKey();
  let saved = { triggers: [], second: null };
  const web = new ImportantWeb({
    auth, store, port: 0, host: '127.0.0.1',
    workers: {
      isImportant: (id) => id === 'me', list: async () => [], avatar: async () => null, retention: () => false, setRetention: async () => {},
      triggerSettings: async () => saved,
      setTriggers: async (input) => {
        if (input === 'bad') throw new Error('Trigger tidak valid.');
        saved = { ...saved, triggers: input.split(',').map((item) => item.trim()) };
        return saved;
      }
    }
  });
  await web.start();
  const { port } = web.server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const headers = { 'X-Requested-With': 'iw', 'Content-Type': 'application/json' };
    assert.equal((await fetch(`${base}/api/triggers`)).status, 401);
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers, body: JSON.stringify({ key }) });
    const withCookie = { ...headers, cookie: login.headers.get('set-cookie').split(';')[0] };
    assert.deepEqual((await (await fetch(`${base}/api/triggers`, { headers: withCookie })).json()).triggers, []);
    const put = await fetch(`${base}/api/triggers`, { method: 'PUT', headers: withCookie, body: JSON.stringify({ triggers: 'paket, kurir' }) });
    const body = await put.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.triggers, ['paket', 'kurir']);
    const bad = await fetch(`${base}/api/triggers`, { method: 'PUT', headers: withCookie, body: JSON.stringify({ triggers: 'bad' }) });
    assert.equal(bad.status, 400);
  } finally {
    await web.stop();
  }
});

test('Web UI is installable: manifest, icons and service worker are served without login', async () => {
  const { store } = await makeStore();
  const dir = await tempDir();
  const auth = await new ImportantAuth(path.join(dir, 'auth.json')).load();
  const key = await auth.createKey();
  const web = new ImportantWeb({
    auth, store, port: 0, host: '127.0.0.1',
    workers: { isImportant: () => true, list: async () => [], avatar: async () => null, retention: () => false, setRetention: async () => {} }
  });
  await web.start();
  const { port } = web.server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const manifestRes = await fetch(`${base}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type'), /manifest\+json/);
    const manifest = await manifestRes.json();
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    for (const iconEntry of manifest.icons) {
      const res = await fetch(base + iconEntry.src);
      assert.equal(res.status, 200, iconEntry.src);
      assert.equal(res.headers.get('content-type'), iconEntry.type);
    }
    assert.ok(manifest.icons.some((item) => item.purpose === 'maskable' && item.sizes === '512x512'));
    const sw = await fetch(`${base}/sw.js`);
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get('content-type'), /javascript/);
    assert.match(await sw.text(), /startsWith\('\/api\/'\)/, 'the service worker must leave /api/ alone');
    for (const page of ['/', '/saved', '/status']) {
      const html = await (await fetch(base + page)).text();
      assert.match(html, /rel="manifest"/, page);
      assert.doesNotMatch(html, /\sstyle="/, `${page}: inline style attributes are blocked by the CSP`);
    }

    // Behind an HTTPS proxy (tailscale serve) the browser sends an https Origin for the same host.
    const login = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'iw', 'Content-Type': 'application/json', Origin: `https://127.0.0.1:${port}` },
      body: JSON.stringify({ key })
    });
    assert.equal(login.status, 200);
    const foreign = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'iw', 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ key })
    });
    assert.equal(foreign.status, 403);
    const proxied = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'iw', 'Content-Type': 'application/json', Origin: 'https://minipc.example.ts.net', 'X-Forwarded-Host': 'minipc.example.ts.net' },
      body: JSON.stringify({ key })
    });
    assert.equal(proxied.status, 200);
  } finally {
    await web.stop();
  }
});

test('recorder hands received and own stickers (not paused chats) to the sticker library', async () => {
  const { store } = await makeStore();
  const got = [];
  const recorder = new ImportantRecorder({
    store,
    fetchImpl: async () => ({ ok: false }),
    downloadMedia: async () => ({ buffer: Buffer.from('webp'), mimetype: 'image/webp', audio: { buffer: Buffer.from('ogg'), mimetype: 'audio/ogg' } }),
    onSticker: (item) => { got.push(item); }
  });
  const chat = '628@s.whatsapp.net';
  const sticker = (id, fromMe) => ({ key: { remoteJid: chat, id, fromMe }, messageTimestamp: 1_700_000_000, pushName: 'Ani', message: { stickerMessage: { mimetype: 'image/webp', isAnimated: true, soundAudio: { seconds: 4 } } } });
  await recorder.record(6, null, { type: 'notify', messages: [sticker('IN1', false)] });
  await recorder.record(6, null, { type: 'append', messages: [sticker('OUT1', true)] });
  await recorder.record(6, null, { type: 'notify', messages: [{ key: { remoteJid: chat, id: 'IMG', fromMe: false }, messageTimestamp: 1_700_000_001, message: { imageMessage: { mimetype: 'image/jpeg' } } }] });
  await store.setLogging(6, '629@s.whatsapp.net', false);
  await recorder.record(6, null, { type: 'notify', messages: [{ ...sticker('IN2', false), key: { remoteJid: '629@s.whatsapp.net', id: 'IN2', fromMe: false } }] });
  assert.equal(got.length, 2);
  assert.equal(got[1].from, 'Saya', 'a sticker the worker sent itself is collected too');
  const mine = [];
  const main = new ImportantRecorder({ store, fetchImpl: async () => ({ ok: false }), downloadMedia: async () => ({ buffer: Buffer.from('webp') }), onSticker: (item) => { mine.push(item); } });
  await main.record('me', null, { type: 'append', messages: [sticker('OWN', true)] });
  await main.record('me', null, { type: 'notify', messages: [sticker('IN9', false)] });
  assert.deepEqual(mine.map((item) => item.from), ['Ani'], 'the main account only collects stickers it receives');
  assert.equal(got[0].workerId, 6);
  assert.equal(got[0].buffer.toString(), 'webp');
  assert.equal(got[0].audio.toString(), 'ogg');
  assert.equal(got[0].audioSeconds, 4);
  assert.equal(got[0].animated, true);
  assert.equal(got[0].from, 'Ani');
});

test('collectStickers downloads received and sent stickers only and writes no chat log', async () => {
  const { store } = await makeStore();
  const got = [];
  const downloads = [];
  const recorder = new ImportantRecorder({
    store,
    fetchImpl: async () => { throw new Error('no profile lookups'); },
    downloadMedia: async (sock, message) => { downloads.push(message.key.id); return { buffer: Buffer.from('webp') }; },
    onSticker: (item) => { got.push(item); }
  });
  const chat = '628@s.whatsapp.net';
  const make = (id, message, fromMe = false) => ({ key: { remoteJid: chat, id, fromMe }, messageTimestamp: 1_700_000_000, pushName: 'Ani', message });
  const stickerMessage = { mimetype: 'image/webp', isAnimated: true };
  const event = { type: 'notify', messages: [
    make('S1', { stickerMessage }), make('OUT', { stickerMessage }, true),
    make('IMG', { imageMessage: { mimetype: 'image/jpeg' } }), make('TXT', { conversation: 'halo' })
  ] };
  await recorder.collectStickers(3, null, event);
  await recorder.collectStickers(3, null, event);
  assert.deepEqual(downloads, ['S1', 'OUT'], 'one download each, the repeat is skipped');
  assert.deepEqual([got.length, got[0].workerId, got[0].from, got[0].animated, got[1].from], [2, 3, 'Ani', true, 'Saya']);
  assert.deepEqual(await store.messages(3, chat), []);
  assert.equal(Object.keys(await store.contacts(3)).length, 0);
});

test('Web UI sticker library and saved previews: list, picture, favorite, send, entries', async () => {
  const { store } = await makeStore();
  const dir = await tempDir();
  const auth = await new ImportantAuth(path.join(dir, 'auth.json')).load();
  const key = await auth.createKey();
  const id = 'a'.repeat(32);
  const calls = [];
  let favorite = false;
  let changed = null;
  const removed = [];
  const PACK = 'abcdef012345';
  const web = new ImportantWeb({
    auth, store, port: 0, host: '127.0.0.1',
    workers: {
      isImportant: (wid) => wid === 'me' || Number(wid) === 7,
      list: async () => [{ id: 'me', name: 'Saya (akun utama)', pushName: 'ryo' }, { id: 7, name: 'Toko' }, { id: 8, name: 'Bukan important' }],
      avatar: async () => null, retention: () => false, setRetention: async () => {}
    },
    stickers: {
      view: async () => ({ items: { [id]: { favorite, packs: [] } }, all: [id], accounts: { me: [id], 7: [] }, favorites: favorite ? [id] : [], packs: [], limit: null, bytes: 9 }),
      read: async (sid) => (sid === id ? { id, buffer: Buffer.from('RIFFwebp'), audio: Buffer.from('OggS') } : sid === 'c'.repeat(32) ? { id: sid, buffer: Buffer.from('RIFFwebp'), audio: null } : null),
      readPicture: async (sid) => (sid === id || sid === 'c'.repeat(32) ? Buffer.from('RIFFwebp') : null),
      setFavorites: async (ids, on) => { favorite = on; return ids.length; },
      remove: async (account, ids) => { removed.push([account, ids]); return ids.length; },
      createPack: async (name, ids) => { if (!name) throw new Error('Nama pack wajib diisi.'); return { id: PACK, name, count: ids.length }; },
      renamePack: async (pid, name) => ({ id: pid, name }),
      removePack: async () => 2,
      addToPack: async (pid, ids) => { removed.push(['add', pid, ids]); return ids.length; },
      removeFromPack: async (pid, ids) => ids.length,
      countOverLimit: async (limit) => Number(limit),
      setLimit: async (limit) => ({ limit: limit || null, removed: 0 }),
      onChange: (listener) => { changed = listener; }
    },
    compose: { send: async () => ({ ok: true }), sendSticker: async (workerId, jid, payload) => { calls.push({ workerId, jid, payload }); return { ok: true, sent: ['S1'] }; } },
    saved: {
      list: async () => [],
      detail: async (sid) => (sid === '3' ? { id: 3, title: 'meme', entries: [{ index: 0, kind: 'media', messageType: 'imageMessage' }] } : null),
      entryFile: async (sid, index) => (sid === '3' && index === '0' ? { buffer: Buffer.from('jpg'), mimetype: 'image/jpeg', fileName: 'a b.jpg' } : null)
    }
  });
  await web.start();
  const { port } = web.server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await fetch(`${base}/api/stickers`)).status, 401);
    const headers = { 'X-Requested-With': 'iw', 'Content-Type': 'application/json' };
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers, body: JSON.stringify({ key }) });
    const withCookie = { ...headers, cookie: login.headers.get('set-cookie').split(';')[0] };

    const library = await (await fetch(`${base}/api/stickers`, { headers: withCookie })).json();
    assert.deepEqual(library.accounts.map((item) => [item.id, item.name, item.ids.length]), [['me', 'ryo', 1], [7, 'Toko', 0]], 'one tab per Important account, named after it');
    assert.equal(library.limit, null);
    assert.deepEqual(library.all, [id]);

    const picture = await fetch(`${base}/api/stickers/${id}`, { headers: withCookie });
    assert.equal(picture.headers.get('content-type'), 'image/webp');
    assert.match(picture.headers.get('cache-control'), /immutable/);
    assert.equal((await fetch(`${base}/api/stickers/${'b'.repeat(32)}`, { headers: withCookie })).status, 404);
    const sound = await fetch(`${base}/api/stickers/${id}/audio`, { headers: withCookie });
    assert.equal(sound.headers.get('content-type'), 'audio/ogg');
    assert.equal(Buffer.from(await sound.arrayBuffer()).toString(), 'OggS');
    assert.equal((await fetch(`${base}/api/stickers/${'c'.repeat(32)}/audio`, { headers: withCookie })).status, 404, 'silent sticker has no audio');

    const call = async (method, url, body, sent = withCookie) => {
      const response = await fetch(base + url, { method, headers: sent, body: body && JSON.stringify(body) });
      return [response.status, await response.json()];
    };
    const bulk = (body, sent) => call('POST', '/api/stickers/bulk', body, sent);
    assert.equal((await bulk({ action: 'favorite', ids: [id] }, headers))[0], 401);
    assert.deepEqual(await bulk({ action: 'favorite', ids: [id] }), [200, { ok: true, count: 1 }]);
    assert.equal(favorite, true);
    assert.equal((await bulk({ action: 'delete', ids: [id] }))[0], 400, 'an account is required');
    assert.equal((await bulk({ action: 'delete', ids: [id], account: '__proto__' }))[0], 400);
    assert.equal((await bulk({ action: 'delete', ids: ['../x'], account: 'me' }))[0], 400);
    assert.equal((await bulk({ action: 'delete', ids: [], account: 'me' }))[0], 400);
    assert.equal((await bulk({ action: 'constructor', ids: [id] }))[0], 400);
    assert.deepEqual(removed, []);
    assert.equal((await bulk({ action: 'delete', ids: [id], account: 7 }))[0], 200);
    assert.equal((await bulk({ action: 'delete', ids: [id], account: 'all' }))[0], 200);
    const many = Array.from({ length: 3000 }, (_, n) => n.toString(16).padStart(32, '0'));
    assert.deepEqual(await bulk({ action: 'pack-add', ids: many, pack: PACK }), [200, { ok: true, count: 3000 }], 'a big selection fits');
    assert.deepEqual(removed, [[7, [id]], [null, [id]], ['add', PACK, many]]);

    assert.deepEqual((await call('POST', '/api/sticker-packs', { name: 'Kucing', ids: [id] }))[1].pack, { id: PACK, name: 'Kucing', count: 1 });
    assert.deepEqual(await call('POST', '/api/sticker-packs', { name: '' }), [400, { error: 'Nama pack wajib diisi.' }]);
    assert.equal((await call('PUT', `/api/sticker-packs/${PACK}`, { name: 'Baru' }))[1].pack.name, 'Baru');
    assert.equal((await call('DELETE', `/api/sticker-packs/${PACK}`))[1].count, 2);
    assert.equal((await call('DELETE', '/api/sticker-packs/nope'))[0], 404);
    assert.deepEqual(await call('GET', '/api/stickers/limit?preview=5'), [200, { removes: 5 }]);
    assert.deepEqual(await call('PUT', '/api/stickers/limit', { limit: '' }), [200, { ok: true, limit: null, removed: 0 }]);
    for (const page of ['/stickers', '/stickers.js', '/sticker-ui.js', '/ui.js']) assert.equal((await fetch(base + page)).status, 200, page);
    assert.equal(typeof changed, 'function', 'library changes are subscribed for live refresh');

    const chat = encodeURIComponent('628@s.whatsapp.net');
    const sent = await fetch(`${base}/api/w/7/chats/${chat}/send-sticker`, { method: 'POST', headers: withCookie, body: JSON.stringify({ sticker: id, from: 'me', quotedId: 'Q1' }) });
    assert.equal(sent.status, 200);
    assert.deepEqual(calls.at(-1), { workerId: 7, jid: '628@s.whatsapp.net', payload: { sticker: id, from: 'me', quotedId: 'Q1' } });
    await fetch(`${base}/api/w/me/chats/${chat}/send-sticker`, { method: 'POST', headers: withCookie, body: JSON.stringify({ sticker: id, from: 'favorites' }) });
    assert.equal(calls.at(-1).payload.from, null, 'from favorites: bump wherever it is');

    const detail = await (await fetch(`${base}/api/saved/3`, { headers: withCookie })).json();
    assert.equal(detail.entries[0].messageType, 'imageMessage');
    const file = await fetch(`${base}/api/saved/3/entries/0`, { headers: withCookie });
    assert.equal(file.headers.get('content-type'), 'image/jpeg');
    assert.equal(await file.text(), 'jpg');
    assert.equal((await fetch(`${base}/api/saved/3/entries/5`, { headers: withCookie })).status, 404);
    assert.equal((await fetch(`${base}/saved`)).status, 200);
  } finally {
    await web.stop();
  }
});

test('media saving off keeps the message without its file, and stickers still reach the library', async () => {
  const { store } = await makeStore();
  const downloads = [];
  const got = [];
  const recorder = new ImportantRecorder({
    store,
    fetchImpl: async () => ({ ok: false }),
    downloadMedia: async (sock, message) => { downloads.push(message.key.id); return { buffer: Buffer.from('x') }; },
    onSticker: (item) => { got.push(item); }
  });
  const chat = '628@s.whatsapp.net';
  const make = (id, message) => ({ key: { remoteJid: chat, id, fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message });
  await store.setMediaSaving(6, chat, false);
  await recorder.record(6, null, { type: 'notify', messages: [make('IMG', { imageMessage: { caption: 'foto' } }), make('ST', { stickerMessage: {} })] });
  assert.deepEqual(downloads, ['ST']);
  assert.equal(got.length, 1);
  const list = await store.messages(6, chat);
  assert.deepEqual(list.map((item) => [item.id, item.media.id]), [['IMG', undefined], ['ST', undefined]]);
  assert.match(list[0].media.skipped, /simpan media mati/);
  assert.equal((await store.usageDetails(6)).media, 0);
  await store.setMediaSaving(6, chat, true);
  await recorder.record(6, null, { type: 'notify', messages: [make('IMG2', { imageMessage: {} })] });
  assert.ok((await store.messages(6, chat)).find((item) => item.id === 'IMG2').media.id);
});

test('removeAllMedia clears one chat only, with one event', async () => {
  const { store } = await makeStore();
  const [chat, other] = ['628@s.whatsapp.net', '629@s.whatsapp.net'];
  const ts = Date.now() - 60_000;
  const files = [];
  for (const [id, jid] of [['A', chat], ['B', chat], ['C', other]]) {
    const mediaId = await store.saveMedia(4, ts, Buffer.from(id));
    files.push(mediaId);
    await store.append(4, { t: 'msg', id, chat: jid, ts, kind: 'image', media: { id: mediaId } });
  }
  const events = [];
  store.on('event', ({ event }) => events.push(event));
  assert.equal(await store.removeAllMedia(4, chat), 2);
  assert.equal(await store.removeAllMedia(4, chat), 0);
  assert.equal(events.length, 1);
  assert.deepEqual(await Promise.all(files.map(async (id) => (await store.readMedia(4, id))?.toString() ?? null)), [null, null, 'C']);
  const reread = new ImportantStore(store.root, store.vault);
  assert.deepEqual((await reread.messages(4, chat)).map((item) => item.media.skipped), ['dihapus dari arsip', 'dihapus dari arsip']);
});

test('removeMedia deletes the files from the archive and marks the message', async () => {
  const { store } = await makeStore();
  const chat = '628@s.whatsapp.net';
  const ts = Date.now() - 60_000;
  const mediaId = await store.saveMedia(4, ts, Buffer.from('JPEG'));
  await store.append(4, { t: 'msg', id: 'M1', chat, ts, kind: 'image', media: { id: mediaId, mimetype: 'image/jpeg' } });
  await store.append(4, { t: 'msg', id: 'T1', chat, ts: ts + 1, kind: 'text', text: 'halo' });
  assert.equal(await store.removeMedia(4, chat, 'T1'), false, 'a text message has no media');
  assert.equal(await store.removeMedia(4, chat, 'M1'), true);
  assert.equal(await store.readMedia(4, mediaId), null);
  const [message] = (await store.messages(4, chat)).filter((item) => item.id === 'M1');
  assert.equal(message.media.id, undefined);
  assert.equal(message.media.skipped, 'dihapus dari arsip');
  assert.equal(await store.removeMedia(4, chat, 'M1'), false, 'already gone');
});
