import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { AiChat } from '../src/aiChat.js';
import { CommandAccessStore, PUBLIC_COMMANDS } from '../src/commandAccess.js';
import { WORKER_PUBLIC_COMMANDS, WORKER_DEFAULT_COMMANDS } from '../src/workerServices.js';

function tmpState() {
  return path.join(os.tmpdir(), `ai-state-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
}

test('autoReply forwards persona + style, keeps per-chat memory, and truncates to 900', async () => {
  const calls = [];
  const ai = new AiChat(async (question, previous, opts) => {
    calls.push({ question, previous, opts });
    return 'Jawaban panjang '.repeat(100); // well over 900 characters
  }, { stateFile: tmpState() });
  ai.enabled = true;
  ai.sleep = { enabled: false, start: '23:00', end: '05:00', note: '- pesan otomatis' };
  ai.persona = 'santai, suka "wkwk"';
  const chat = '628999@s.whatsapp.net';

  const first = await ai.autoReply({ chat, text: 'halo', style: ['oy', 'wkwk iya'] });
  assert.equal(Array.from(first).length, 900);
  assert.equal(calls[0].previous, undefined);
  assert.equal(calls[0].opts.persona, 'santai, suka "wkwk"');
  assert.deepEqual(calls[0].opts.style, ['oy', 'wkwk iya']);

  await ai.autoReply({ chat, text: 'apa kabar' });
  assert.equal(calls[1].previous.length, 1);
  assert.equal(calls[1].previous[0].question, 'halo');

  // A different chat gets its own fresh thread.
  await ai.autoReply({ chat: 'lain@s.whatsapp.net', text: 'hi' });
  assert.equal(calls[2].previous, undefined);
});

test('sleep window: appends the auto note and passes a sleeping flag', async () => {
  let opts = null;
  const ai = new AiChat(async (q, p, o) => { opts = o; return 'ok tidur dulu ya'; }, { stateFile: tmpState() });
  ai.enabled = true;
  ai.sleep = { enabled: true, start: '00:00', end: '23:59', note: '- pesan otomatis' }; // selalu jam tidur
  const out = await ai.autoReply({ chat: 'z@s.whatsapp.net', text: 'halo' });
  assert.equal(opts.sleeping, true);
  assert.equal(out, 'ok tidur dulu ya\n\n- pesan otomatis');

  ai.sleep = { enabled: false, start: '00:00', end: '23:59', note: '- pesan otomatis' };
  const out2 = await ai.autoReply({ chat: 'z2@s.whatsapp.net', text: 'halo' });
  assert.equal(out2, 'ok tidur dulu ya');
});

test('autoReply ignores empty/oversized text and enforces the per-chat limit', async () => {
  let calls = 0;
  const ai = new AiChat(async () => { calls++; return 'ok'; }, { stateFile: tmpState() });
  ai.enabled = true;
  ai.sleep = { enabled: false, start: '23:00', end: '05:00', note: '- pesan otomatis' };
  const chat = 'c@s.whatsapp.net';

  assert.equal(await ai.autoReply({ chat, text: '   ' }), null);
  assert.equal(await ai.autoReply({ chat, text: 'x'.repeat(1001) }), null);
  for (let i = 0; i < 8; i++) assert.equal(await ai.autoReply({ chat, text: `m${i}` }), 'ok');
  assert.equal(await ai.autoReply({ chat, text: 'sekali lagi' }), null); // chat limit 8 / 10 min
  assert.equal(calls, 8);
});

test('enabled flag and persona persist across load', async () => {
  const file = tmpState();
  const ai = new AiChat(async () => 'x', { stateFile: file });
  await ai.setEnabled(true);
  await ai.setPersona('gaya saya');
  const reloaded = await new AiChat(async () => 'x', { stateFile: file }).load();
  assert.equal(reloaded.isEnabled(), true);
  assert.equal(reloaded.persona, 'gaya saya');
  await fs.rm(file, { force: true });
});

test('ai is public like its alias chat (AFK settings are gated inside the handler)', () => {
  for (const name of ['ai', 'chat']) {
    assert.equal(PUBLIC_COMMANDS.has(name), true);
    assert.equal(WORKER_PUBLIC_COMMANDS.has(name), true);
    assert.equal(WORKER_DEFAULT_COMMANDS.has(name), true);
  }
  const access = new CommandAccessStore();
  access.data.chats['g@g.us'] = true; // chat opened with ,allow here on
  assert.equal(access.canUseAs('ai', 'g@g.us', 'someone@s.whatsapp.net'), true);
  assert.equal(access.canUseAs('ai', 'closed@g.us', 'someone@s.whatsapp.net'), false);
});
