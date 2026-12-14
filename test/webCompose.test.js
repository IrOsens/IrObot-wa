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
import { collectDashboardStatus, composeFromWeb, state } from '../src/index.js';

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
  // ,ai answers are the result; their errors are not.
  assert.equal(webOutputPolicy({ text: 'langit biru karena…' }, ctx({ textResults: true })), 'send');
  assert.equal(webOutputPolicy({ text: '⚠️ Gagal menghubungi model.' }, ctx({ textResults: true })), 'hold');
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
  const sessionKeys = ['pdfSessions', 'toVideoSessions', 'stimpaSessions', 'qrSessions', 'restoreSessions', 'saveRecorder', 'taskRecorder', 'anticall'];
  const original = { sock: state.sock, connected: state.connected, important: state.important, commandAccess: state.commandAccess };
  state.commandAccess ??= { canUseAs: (_name, _jid, _actor, { owner } = {}) => Boolean(owner), isAdmin: () => false, isOpen: () => false };
  for (const key of sessionKeys) {
    original[key] = state[key];
    state[key] ??= { has: () => false, get: () => null };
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
  for (const key of ['bot', 'system', 'disks', 'accounts', 'backups', 'errors', 'tools', 'ai']) assert.ok(key in status, key);
  assert.equal(status.accounts[0].id, 'me');
  assert.ok(status.disks.length >= 1);
  assert.equal(typeof status.bot.uptime, 'number');
});
