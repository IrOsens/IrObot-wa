import test from 'node:test';
import assert from 'node:assert/strict';
import { captureWebOutput, guardSocketForCapture } from '../src/messaging.js';
import { webContext } from '../src/runtime.js';
import { assistantCommand } from '../src/index.js';

const newContext = () => ({ capture: true, replies: [], captured: new Map(), errors: [] });

test('captured replies are collected, edits replace text, reactions are dropped', () => {
  const web = newContext();
  const first = captureWebOutput(web, 'web-assistant@s.whatsapp.net', { text: '⏳ proses' });
  captureWebOutput(web, 'web-assistant@s.whatsapp.net', { text: 'selesai', edit: { id: first.key.id } });
  captureWebOutput(web, 'web-assistant@s.whatsapp.net', { react: { text: '✅', key: first.key } });
  captureWebOutput(web, 'web-assistant@s.whatsapp.net', { image: Buffer.from('abc'), mimetype: 'image/png', caption: 'gambar' });
  assert.equal(web.replies.length, 2);
  assert.equal(web.replies[0].text, 'selesai');
  assert.equal(web.replies[1].kind, 'image');
  assert.equal(web.replies[1].data, Buffer.from('abc').toString('base64'));
});

test('media over the limit is only a note in the panel', () => {
  const web = newContext();
  captureWebOutput(web, 'x@s.whatsapp.net', { video: Buffer.alloc(8 * 1024 * 1024 + 1), caption: 'besar' });
  assert.equal(web.replies[0].data, undefined);
  assert.match(web.replies[0].text, /tidak bisa ditampilkan/);
});

test('the guarded socket captures direct sends in capture mode and sends normally otherwise', async () => {
  const sent = [];
  const sock = { sendMessage: async (jid, content) => { sent.push({ jid, content }); return { key: { id: 'REAL' } }; }, relayMessage: async () => 'relayed' };
  assert.equal(guardSocketForCapture(sock), true);
  assert.equal(guardSocketForCapture(sock), true); // installed once
  const web = newContext();
  const captured = await webContext.run(web, () => sock.sendMessage('web-assistant@s.whatsapp.net', { text: 'halo' }));
  assert.equal(sent.length, 0);
  assert.equal(web.replies[0].text, 'halo');
  assert.ok(captured.held);
  await webContext.run(web, () => sock.relayMessage('web-assistant@s.whatsapp.net', { key: { id: 'K' } }));
  assert.equal(sent.length, 0);
  await sock.sendMessage('628@s.whatsapp.net', { text: 'asli' });
  assert.equal(sent.length, 1);
  assert.equal(guardSocketForCapture(null), false);
});

test('panel commands: workers, ,ai and plain text are refused before anything runs', async () => {
  await assert.rejects(assistantCommand(2, ',help'), /hanya untuk akun utama/);
  await assert.rejects(assistantCommand('me', 'bukan command'), /diawali koma/);
  await assert.rejects(assistantCommand('me', ',ai ringkas'), /tidak aktif di panel/);
});
