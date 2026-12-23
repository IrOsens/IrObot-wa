import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {
  buildSyntheticMessage, contentForUpload, keyFromEvent, protoFromEvent, rewriteQuotedOption, uploadNode, webOutputPolicy
} from '../src/webCompose.js';
import { extractQuotedMessage } from '../src/text.js';
import { mediaNode, preloadedMediaBuffer, registerPreloadedMedia } from '../src/media.js';
import os from 'node:os';
import { collectDashboardStatus, composeFromWeb, deleteForEveryoneFromWeb, deliverWebhookMessage, sendStickerFromWeb, state } from '../src/index.js';
import { ImportantVault } from '../src/importantStore.js';
import { StickerLibrary } from '../src/stickerLibrary.js';
import { StimpaSessions } from '../src/stimpa.js';
import { workerRuntimes } from '../src/runtime.js';
import { ChatDirectory, ViewOnceCache } from '../src/chatDirectory.js';
import { ReplyLimiter } from '../src/workerServices.js';

const ctx = (extra = {}) => ({ syntheticId: 'WEBCMD1', heldIds: new Set(['WEBHELD1']), textResults: false, ...extra });

test('silent mode holds bot chatter and lets results through', () => {
  assert.equal(webOutputPolicy({ text: '⏳ *Membuat stiker…*' }, ctx()), 'hold');
  assert.equal(webOutputPolicy({ text: 'jawaban', edit: { id: 'WEBHELD1' } }, ctx()), 'hold');
  assert.equal(webOutputPolicy({ react: { text: '⏳', key: { id: 'WEBCMD1' } } }, ctx()), 'hold');
  assert.equal(webOutputPolicy({ delete: { id: 'WEBHELD1' } }, ctx()), 'hold');
  assert.equal(webOutputPolicy({ delete: { id: 'REAL' } }, ctx()), 'send');
  for (const content of [{ sticker: Buffer.alloc(1) }, { image: Buffer.alloc(1), caption: 'x' }, { audio: Buffer.alloc(1) }, { document: Buffer.alloc(1) }]) {
    assert.equal(webOutputPolicy(content, ctx()), 'send');
  }
  // ,kbbi answers are the result; their errors are not.
  assert.equal(webOutputPolicy({ text: 'langit biru karena…' }, ctx({ textResults: true })), 'send');
  assert.equal(webOutputPolicy({ text: '⚠️ Gagal.' }, ctx({ textResults: true })), 'hold');
});

test('results never quote the synthetic command', () => {
  const target = { key: { id: 'REAL' }, message: { conversation: 'hi' } };
  assert.deepEqual(rewriteQuotedOption({ quoted: { key: { id: 'WEBCMD1' } }, x: 1 }, ctx({ quotedTarget: target })), { quoted: target, x: 1 });
  assert.deepEqual(rewriteQuotedOption({ quoted: { key: { id: 'WEBCMD1' } } }, ctx()), {});
  const other = { quoted: { key: { id: 'OTHER' } } };
  assert.equal(rewriteQuotedOption(other, ctx()), other);
});

test('stored events become message nodes the handlers understand', () => {
  const ref = registerPreloadedMedia(Buffer.from('img'));
  const proto = protoFromEvent({ kind: 'image', text: 'cap', media: { mimetype: 'image/png', width: 2 } }, { mediaRef: ref });
  assert.equal(proto.imageMessage.caption, 'cap');
  const synthetic = buildSyntheticMessage({
    chatJid: 'g@g.us', text: ',s', id: 'WEBCMDX',
    quoted: { key: keyFromEvent({ id: 'Q1', fromMe: false, sender: '62811@s.whatsapp.net' }, 'g@g.us'), message: proto }
  });
  const quoted = extractQuotedMessage(synthetic);
  assert.equal(quoted.key.id, 'Q1');
  assert.equal(quoted.key.participant, '62811@s.whatsapp.net');
  const found = mediaNode(quoted);
  assert.equal(found.type, 'imageMessage');
  assert.equal(preloadedMediaBuffer(found.node).toString(), 'img');
  const sticker = protoFromEvent({ kind: 'sticker', media: { animated: true } }, { mediaRef: ref, audioRef: ref });
  assert.equal(sticker.stickerMessage.isAnimated, true);
  assert.equal(sticker.stickerMessage.soundAudio.webMediaRef, ref);
});

test('uploads map to the right WhatsApp content', () => {
  const buffer = Buffer.alloc(3);
  assert.ok(contentForUpload({ buffer, mimetype: 'image/png', caption: 'a' }).image);
  assert.ok(contentForUpload({ buffer, mimetype: 'image/webp' }).sticker);
  assert.ok(contentForUpload({ buffer, mimetype: 'video/mp4' }).video);
  assert.equal(contentForUpload({ buffer, mimetype: 'audio/ogg' }).ptt, true);
  assert.equal(contentForUpload({ buffer, mimetype: 'application/pdf', fileName: 'x.pdf' }).fileName, 'x.pdf');
  assert.equal(uploadNode({ mimetype: 'image/jpeg' }, 'r').type, 'imageMessage');
});

async function withFakeAccount(stored, run) {
  await fs.mkdir(path.join(process.cwd(), 'temp'), { recursive: true });
  const sessionKeys = ['pdfSessions', 'toVideoSessions', 'stimpaSessions', 'qrSessions', 'restoreSessions', 'saveRecorder', 'taskRecorder', 'anticall', 'cintaRecorder', 'reactionActions'];
  // An idle session store: every lookup answers "nothing here" (the bot is not started in tests).
  const idle = () => new Proxy({}, { get: (_target, prop) => (prop === 'sessions' ? new Map() : prop === 'then' ? undefined : () => (prop === 'isActor' ? true : null)) });
  const original = { sock: state.sock, connected: state.connected, important: state.important, commandAccess: state.commandAccess };
  state.commandAccess ??= { canUseAs: (_name, _jid, _actor, { owner } = {}) => Boolean(owner), isAdmin: () => false, isOpen: () => false };
  for (const key of sessionKeys) {
    original[key] = state[key];
    state[key] ??= idle();
  }
  const sent = [];
  state.sock = {
    user: { id: '628222222222@s.whatsapp.net' },
    sendMessage: async (to, content, options = {}) => { sent.push({ to, content, options }); return { key: { remoteJid: to, id: `S${sent.length}`, fromMe: true } }; },
    sendPresenceUpdate: async () => {}
  };
  state.connected = true;
  state.important = {
    store: {
      messages: async (_w, _jid, { matches }) => stored.events.filter(matches).slice(0, 1),
      readMedia: async (_w, id) => stored.media[id] || null
    }
  };
  try { await run(sent); } finally { Object.assign(state, original); }
}

test('a web ,s reply to an archived image sends only the sticker', async () => {
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#f00' } }).png().toBuffer();
  const stored = {
    events: [{ id: 'IMG1', chat: 'webtest@g.us', fromMe: false, sender: '62811@s.whatsapp.net', kind: 'image', text: '', media: { id: 'm1', mimetype: 'image/png', width: 40, height: 30 } }],
    media: { m1: png }
  };
  await withFakeAccount(stored, async (sent) => {
    const result = await composeFromWeb('me', 'webtest@g.us', { text: ',s', quotedId: 'IMG1' });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.command, 's');
    assert.equal(sent.length, 1, `only the result is sent, got ${JSON.stringify(sent.map((item) => Object.keys(item.content)))}`);
    assert.ok(sent[0].content.sticker);
    assert.notEqual(sent[0].options.quoted?.key?.id?.startsWith('WEBCMD'), true);
  });
});

test('a failing web command sends nothing and reports the error', async () => {
  await withFakeAccount({ events: [], media: {} }, async (sent) => {
    const result = await composeFromWeb('me', 'webtest@g.us', { text: ',s' });
    assert.equal(result.ok, false);
    assert.equal(sent.length, 0);
    assert.ok(result.errors[0]);
  });
});

test('plain web text is sent for real, as a reply when asked', async () => {
  const stored = { events: [{ id: 'T1', chat: '62811@s.whatsapp.net', fromMe: false, sender: '62811@s.whatsapp.net', kind: 'text', text: 'halo' }], media: {} };
  await withFakeAccount(stored, async (sent) => {
    const result = await composeFromWeb('me', '62811@s.whatsapp.net', { text: 'hai juga', quotedId: 'T1' });
    assert.equal(result.ok, true);
    assert.deepEqual(sent[0].content, { text: 'hai juga' });
    assert.equal(sent[0].options.quoted.key.id, 'T1');
  });
});

test('dashboard status collects every section without a live connection', async () => {
  const status = await collectDashboardStatus();
  for (const key of ['bot', 'system', 'disks', 'storage', 'accounts', 'backups', 'errors', 'tools']) assert.ok(key in status, key);
  assert.equal(status.accounts[0].id, 'me');
  assert.ok(status.disks.length >= 1);
  assert.ok(status.storage.some((item) => item.label === 'File sementara' && item.cleanable));
  assert.equal(typeof status.bot.uptime, 'number');
});

test('web ,stimpa keeps the canvas in the web log, takes the edit from an upload and sends only the sticker', async () => {
  const webp = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#3a7' } }).webp().toBuffer();
  const jid = 'stimpatest@g.us';
  const stored = {
    events: [{ id: 'ST1', chat: jid, fromMe: false, sender: '62811@s.whatsapp.net', kind: 'sticker', text: '', media: { id: 'st1', mimetype: 'image/webp', width: 64, height: 64 } }],
    media: { st1: webp }
  };
  await withFakeAccount(stored, async (sent) => {
    const originalSessions = state.stimpaSessions;
    const originalPrompts = state.sessionPrompts;
    state.stimpaSessions = new StimpaSessions();
    state.sessionPrompts ??= new Map();
    try {
      const started = await composeFromWeb('me', jid, { text: ',stimpa', quotedId: 'ST1' });
      assert.equal(started.ok, true, JSON.stringify(started.errors));
      assert.equal(sent.length, 0, 'neither the canvas nor the instructions reach the chat');
      assert.equal(started.media.length, 1, 'the canvas comes back to the web log');
      assert.ok(state.stimpaSessions.has(jid));

      const canvas = Buffer.from(started.media[0].data, 'base64');
      const { width, height } = await sharp(canvas).metadata();
      const dot = await sharp({ create: { width: 10, height: 10, channels: 4, background: '#f00' } }).png().toBuffer();
      const edited = await sharp(canvas).composite([{ input: dot, left: Math.floor(width / 2), top: Math.floor(height / 2) }]).png().toBuffer();
      const fed = await composeFromWeb('me', jid, { upload: { buffer: edited, mimetype: 'image/png', fileName: 'edit.png' } });
      assert.equal(fed.ok, true, JSON.stringify(fed.errors));
      assert.equal(fed.session, 'stimpa');
      assert.equal(sent.length, 0, 'the edited canvas is session input, not a chat message');

      const ended = await composeFromWeb('me', jid, { text: ',end' });
      assert.equal(ended.ok, true, JSON.stringify(ended.errors));
      assert.equal(sent.length, 1, `only the sticker is sent, got ${JSON.stringify(sent.map((item) => Object.keys(item.content)))}`);
      assert.ok(sent[0].content.sticker);
      assert.equal(state.stimpaSessions.has(jid), false);
    } finally {
      if (state.stimpaSessions.has(jid)) await state.stimpaSessions.cancel(jid).catch(() => {});
      state.stimpaSessions = originalSessions;
      state.sessionPrompts = originalPrompts;
    }
  });
});

test('a worker tab sends as that worker: plain text for real, a command with only its result', async () => {
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#00f' } }).png().toBuffer();
  const jid = 'workertest@g.us';
  const stored = {
    events: [{ id: 'IMGW', chat: jid, fromMe: false, sender: '62811@s.whatsapp.net', kind: 'image', text: '', media: { id: 'mw', mimetype: 'image/png', width: 40, height: 30 } }],
    media: { mw: png }
  };
  await withFakeAccount(stored, async (ownerSent) => {
    const workerSent = [];
    const idle = () => new Proxy({}, { get: (_target, prop) => (prop === 'sessions' ? new Map() : prop === 'then' ? undefined : () => (prop === 'isActor' ? true : null)) });
    const runtime = {
      workerId: 7,
      limiter: new ReplyLimiter(),
      scope: {
        workerId: 7,
        state: {
          sock: {
            user: { id: '62833333333@s.whatsapp.net' },
            sendMessage: async (to, content, options = {}) => { workerSent.push({ to, content, options }); return { key: { remoteJid: to, id: `W${workerSent.length}`, fromMe: true } }; },
            sendPresenceUpdate: async () => {}
          },
          connected: true,
          chatDirectory: new ChatDirectory(),
          viewOnceCache: new ViewOnceCache(),
          sessionPrompts: new Map(),
          ignoredOwnMessageIds: new Set(),
          ...Object.fromEntries(['pdfSessions', 'toVideoSessions', 'stimpaSessions', 'qrSessions', 'restoreSessions', 'saveRecorder', 'taskRecorder', 'anticall', 'cintaRecorder', 'reactionActions', 'confirmStore'].map((key) => [key, idle()])),
          commandAccess: { canUseAs: () => true, isAdmin: () => false, isOpen: () => false }
        }
      }
    };
    const originalStore = state.workerStore;
    state.workerStore = { get: (id) => (id === 7 ? { id: 7, phone: '62833333333', service: 'important', allowDefaultCommands: true } : null) };
    workerRuntimes.set(7, runtime);
    try {
      const text = await composeFromWeb(7, jid, { text: 'halo dari worker' });
      assert.equal(text.ok, true);
      assert.deepEqual(workerSent.map((item) => item.content), [{ text: 'halo dari worker' }]);

      const command = await composeFromWeb(7, jid, { text: ',s', quotedId: 'IMGW' });
      assert.equal(command.ok, true, JSON.stringify(command.errors));
      assert.equal(workerSent.length, 2, `only the sticker follows, got ${JSON.stringify(workerSent.map((item) => Object.keys(item.content)))}`);
      assert.ok(workerSent[1].content.sticker);
      assert.equal(ownerSent.length, 0, 'nothing goes out from the main account');
    } finally {
      workerRuntimes.delete(7);
      state.workerStore = originalStore;
    }
  });
});

test('a library sticker is sent from the tab account, quoting when asked, and moves back to the top', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'web-stickers-'));
  const vault = await new ImportantVault(path.join(dir, 'secret.json')).load();
  const library = new StickerLibrary(path.join(dir, 'stickers'), vault, { limit: 3 });
  const webp = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#09f' } }).webp().toBuffer();
  const { entry } = await library.add('me', webp, { animated: false });
  await library.add('me', Buffer.from('other-sticker'));
  const jid = '62811@s.whatsapp.net';
  const stored = { events: [{ id: 'T1', chat: jid, fromMe: false, sender: jid, kind: 'text', text: 'kirim stiker dong' }], media: {} };
  await withFakeAccount(stored, async (sent) => {
    state.important.stickers = library;
    const result = await sendStickerFromWeb('me', jid, { sticker: entry.id, from: 'me', quotedId: 'T1' });
    assert.equal(result.ok, true);
    assert.equal(sent.length, 1);
    assert.equal(Buffer.compare(sent[0].content.sticker, webp), 0);
    assert.equal(sent[0].options.quoted.key.id, 'T1');
    assert.equal((await library.list()).accounts.me[0].id, entry.id, 'used sticker is back on top');
    // From the All, Favorites or a pack tab (no account): it moves up wherever it is.
    await library.add(5, webp);
    await library.add(5, Buffer.from('newer'));
    await sendStickerFromWeb('me', jid, { sticker: entry.id, from: null });
    assert.equal((await library.view()).all[0], entry.id);
    await assert.rejects(sendStickerFromWeb('me', jid, { sticker: 'f'.repeat(32) }), /tidak ditemukan/);
  });
});

test('a sound sticker from the library quotes the replied message too', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'web-sound-stickers-'));
  const vault = await new ImportantVault(path.join(dir, 'secret.json')).load();
  const library = new StickerLibrary(path.join(dir, 'stickers'), vault);
  const webp = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#0f9' } }).webp().toBuffer();
  const { entry } = await library.add('me', webp, { audio: Buffer.from('OggS-fake'), audioSeconds: 2 });
  const jid = 'soundreply@g.us';
  const stored = { events: [{ id: 'Q9', chat: jid, fromMe: false, sender: '62811@s.whatsapp.net', kind: 'text', text: 'mana stikernya' }], media: {} };
  await withFakeAccount(stored, async (sent) => {
    const relayed = [];
    state.important.stickers = library;
    state.sock.waUploadToServer = async () => ({ mediaUrl: 'https://mmg.whatsapp.net/x', directPath: '/x' });
    state.sock.relayMessage = async (to, message) => { relayed.push(message); };
    const result = await sendStickerFromWeb('me', jid, { sticker: entry.id, from: 'me', quotedId: 'Q9' });
    assert.equal(result.ok, true);
    assert.equal(sent.length, 0, 'not the silent fallback');
    const node = relayed[0].stickerMessage;
    assert.ok(node.soundAudio, 'still a sound sticker');
    assert.equal(node.contextInfo.stanzaId, 'Q9');
    assert.equal(node.contextInfo.participant, '62811@s.whatsapp.net');
    assert.equal(node.contextInfo.quotedMessage.conversation, 'mana stikernya');
    await assert.rejects(sendStickerFromWeb('me', jid, { sticker: entry.id, quotedId: 'NOPE' }), /dibalas tidak ditemukan/);
  });
});

test('delete-for-me mode removes each web-sent message from this account right after sending', async () => {
  const { ownerState } = await import('../src/runtime.js');
  const originalBotState = ownerState.botState;
  let mode = true;
  ownerState.botState = { webDeleteForMe: () => mode };
  try {
    await withFakeAccount({ events: [], media: {} }, async (sent) => {
      const modified = [];
      state.sock.chatModify = async (mod, jid) => { modified.push({ mod, jid }); };
      const marked = [];
      Object.assign(state.important.store, { isPaused: async () => false, append: async (workerId, event) => { marked.push([workerId, event.t, event.id, event.chat]); } });
      const on = await composeFromWeb('me', '62811@s.whatsapp.net', { text: 'rahasia' });
      assert.equal(on.deletedForMe, true);
      assert.equal(modified.length, 1);
      assert.equal(modified[0].jid, '62811@s.whatsapp.net');
      assert.equal(modified[0].mod.deleteForMe.key.id, sent[0].options.messageId || 'S1');
      assert.equal(modified[0].mod.deleteForMe.key.fromMe, true);

      assert.deepEqual(marked, [['me', 'dfm', modified[0].mod.deleteForMe.key.id, '62811@s.whatsapp.net']], 'the archive marks it');

      mode = false;
      const off = await composeFromWeb('me', '62811@s.whatsapp.net', { text: 'biasa' });
      assert.equal(off.deletedForMe, false);
      assert.equal(modified.length, 1, 'normal mode leaves the message alone');
    });
  } finally {
    ownerState.botState = originalBotState;
  }
});

test('delete for everyone revokes only an own, recent message and marks the archive', async () => {
  const jid = '62811@s.whatsapp.net';
  const now = Date.now();
  const own = { chat: jid, fromMe: true, sender: 'me', kind: 'text', text: 'x' };
  const events = [
    { ...own, id: 'OK', ts: now - 1000, deletedForMe: now },
    { ...own, id: 'OLD', ts: now - 70 * 3_600_000 },
    { ...own, id: 'GONE', ts: now, deleted: now },
    { ...own, id: 'THEIRS', ts: now, fromMe: false, sender: jid }
  ];
  await withFakeAccount({ events, media: {} }, async (sent) => {
    const marked = [];
    state.important.store.append = async (workerId, event) => { marked.push([workerId, event.t, event.id]); };
    const result = await deleteForEveryoneFromWeb('me', jid, 'OK');
    assert.equal(result.ok, true);
    assert.deepEqual(sent.map((item) => item.content), [{ delete: { remoteJid: jid, id: 'OK', fromMe: true } }]);
    assert.deepEqual(marked, [['me', 'del', 'OK']]);
    for (const [id, error] of [['OLD', /2 hari/], ['GONE', /sudah dihapus/], ['THEIRS', /Hanya pesan/], ['NOPE', /tidak ditemukan/]]) {
      await assert.rejects(deleteForEveryoneFromWeb('me', jid, id), error);
    }
    assert.equal(sent.length, 1);
  });
});

test('a webhook goes from the second worker to the main account by default, and never falls back', async () => {
  const jid = '62811@s.whatsapp.net';
  await withFakeAccount({ events: [], media: {} }, async (sent) => {
    const hook = { id: 'a', name: 'CI', sender: 'second', target: 'me' };
    const originalStore = state.workerStore;
    state.workerStore = { list: () => [], get: () => null };
    try {
      await assert.rejects(deliverWebhookMessage(hook, { content: 'hai', username: '' }), (error) => error.status === 503 && /second/.test(error.message));
      assert.equal(sent.length, 0, 'the main account does not send in its place');
      await deliverWebhookMessage({ ...hook, sender: 'me', target: jid }, { content: ',restartbot', username: '' });
      assert.equal(sent[0].content.text, '\u200b,restartbot', 'never readable as a command');
      await deliverWebhookMessage({ ...hook, sender: 'me', target: jid }, { content: 'hai', username: 'CI' });
      assert.equal(sent[1].content.text, '*CI*\nhai');
    } finally {
      state.workerStore = originalStore;
    }
  });
});
