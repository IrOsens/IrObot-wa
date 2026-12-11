import test from 'node:test';
import assert from 'node:assert/strict';
import { AiChat } from '../src/aiChat.js';
import { CommandAccessStore } from '../src/commandAccess.js';
import { onMessageUpsert, state } from '../src/index.js';
import { workerPublicCommandAllowed } from '../src/workerServices.js';

const request = {
  bot: null,
  chat: 'group@g.us',
  actor: 'sender@s.whatsapp.net',
  prefix: ',',
  question: 'Pertanyaan'
};

test('AI context is scoped to the sender, chat and bot account', async () => {
  const calls = [];
  const chat = new AiChat(async (question, previous) => {
    calls.push({ question, previous });
    return 'Jawaban';
  });
  await chat.reply(request);
  await chat.reply({ ...request, actor: 'other@s.whatsapp.net' });
  await chat.reply({ ...request, chat: 'other@g.us' });
  await chat.reply({ ...request, bot: 1 });
  await chat.reply({ ...request, question: 'Lanjut' });
  assert.deepEqual(calls.map(({ previous }) => previous), [
    undefined, undefined, undefined, undefined,
    { question: 'Pertanyaan', answer: 'Jawaban' }
  ]);
  await chat.reply({ ...request, question: 'reset' });
  await chat.reply(request);
  assert.equal(calls.at(-1).previous, undefined);
});

test('AI limits are shared across bots and enforced before calling Codex', async () => {
  let calls = 0;
  const chat = new AiChat(async () => {
    calls++;
    return 'x'.repeat(950);
  });
  await assert.rejects(chat.reply({ ...request, question: 'x'.repeat(1001) }), /1000 karakter/);
  for (let bot = 1; bot <= 5; bot++) {
    assert.equal((await chat.reply({ ...request, bot })).length, 900);
  }
  await assert.rejects(chat.reply(request), /5 pesan/);
  for (let actor = 1; actor <= 15; actor++) {
    await chat.reply({ ...request, actor: `${actor}@s.whatsapp.net` });
  }
  await assert.rejects(chat.reply({ ...request, actor: 'another@s.whatsapp.net' }), /Kuota/);
  assert.equal(calls, 20);
});

test('AI follows the existing command permissions', () => {
  const access = new CommandAccessStore();
  assert.equal(access.canUseAs('ai', request.chat, request.actor), false);
  access.data.chats[request.chat] = true;
  assert.equal(access.canUseAs('ai', request.chat, request.actor), true);
  assert.equal(workerPublicCommandAllowed({ service: null }, 'ai'), true);
  assert.equal(workerPublicCommandAllowed({ service: 'audit' }, 'ai'), false);
});

test('AI handles a live public command but ignores a closed chat and an offline replay', async () => {
  const emptySessions = ['saveRecorder', 'taskRecorder', 'anticall', 'restoreSessions', 'qrSessions', 'toVideoSessions'];
  const original = Object.fromEntries(
    ['sock', 'commandAccess', ...emptySessions].map((key) => [key, state[key]])
  );
  const originalEnabled = process.env.AI_CODEX_ENABLED;
  const sent = [];
  const access = new CommandAccessStore();
  const message = (id) => ({
    key: { id, remoteJid: request.chat, participant: '628111111111@s.whatsapp.net' },
    message: { conversation: ',ai reset' }
  });
  try {
    process.env.AI_CODEX_ENABLED = '1';
    state.commandAccess = access;
    for (const key of emptySessions) state[key] = new Set();
    state.sock = {
      user: { id: '628222222222@s.whatsapp.net' },
      sendMessage: async (jid, content, options) => {
        sent.push({ jid, content, options });
        return { key: { id: 'ai-reply' } };
      }
    };
    await onMessageUpsert({ type: 'notify', messages: [message('ai-closed')] });
    access.data.chats[request.chat] = true;
    await onMessageUpsert({ type: 'append', messages: [message('ai-append')] });
    assert.equal(sent.length, 0);
    await onMessageUpsert({ type: 'notify', messages: [message('ai-live')] });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, request.chat);
    assert.match(sent[0].content.text, /sudah direset/);
    assert.equal(sent[0].options.quoted.key.id, 'ai-live');
  } finally {
    Object.assign(state, original);
    if (originalEnabled === undefined) delete process.env.AI_CODEX_ENABLED;
    else process.env.AI_CODEX_ENABLED = originalEnabled;
  }
});
