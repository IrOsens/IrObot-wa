import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultConfig, normalizeHost, coerceOptionValue, parseOptionString,
  applyChatFlags, buildMessages, buildRequestBody, cleanAnswer, toWhatsappFormat, splitMessage, OllamaChat
} from '../src/ollamaChat.js';

test('splitMessage keeps short text as one part and drops empty', () => {
  assert.deepEqual(splitMessage('halo', 100), ['halo']);
  assert.deepEqual(splitMessage('   ', 100), []);
});

test('splitMessage breaks long text into parts under max, no content lost', () => {
  const para = Array.from({ length: 50 }, (_, i) => `Kalimat nomor ${i} yang cukup panjang.`).join(' ');
  const parts = splitMessage(para, 120);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(p.length <= 120, `part too long: ${p.length}`);
  const joined = parts.join(' ').replace(/\s+/g, ' ');
  assert.equal(joined, para.replace(/\s+/g, ' '));
});

test('splitMessage hard-cuts a single word longer than max', () => {
  const parts = splitMessage('x'.repeat(250), 100);
  assert.equal(parts.length, 3);
  assert.equal(parts[0].length, 100);
});

test('normalizeHost adds scheme and default port, trims slash', () => {
  assert.equal(normalizeHost('100.116.176.90'), 'http://100.116.176.90:11434');
  assert.equal(normalizeHost('http://1.2.3.4:11434/'), 'http://1.2.3.4:11434');
  assert.equal(normalizeHost('https://host:8080'), 'https://host:8080');
  assert.equal(normalizeHost(''), '');
});

test('coerceOptionValue parses numbers and booleans', () => {
  assert.equal(coerceOptionValue('num_predict', '200'), 200);
  assert.equal(coerceOptionValue('temperature', '0.7'), 0.7);
  assert.equal(coerceOptionValue('anything', 'true'), true);
  assert.equal(coerceOptionValue('x', 'hello'), 'hello');
});

test('parseOptionString collects and removes options', () => {
  const { options, removed } = parseOptionString('temperature=0.5; top_p=0.9, seed=default');
  assert.deepEqual(options, { temperature: 0.5, top_p: 0.9 });
  assert.deepEqual(removed, ['seed']);
});

test('applyChatFlags sets model/host/instruction/think/options', () => {
  const { config, changes } = applyChatFlags(defaultConfig(), {
    model: 'llama3', ip: '5.6.7.8', role: 'kamu asisten', num: '123', temp: '0.2', think: 'on', opt: 'top_k=40'
  });
  assert.equal(config.model, 'llama3');
  assert.equal(config.host, 'http://5.6.7.8:11434');
  assert.equal(config.instruction, 'kamu asisten');
  assert.equal(config.options.num_predict, 123);
  assert.equal(config.options.temperature, 0.2);
  assert.equal(config.options.top_k, 40);
  assert.equal(config.think, true);
  assert.ok(changes.length >= 6);
});

test('applyChatFlags instruction flag and -role both write instruction', () => {
  assert.equal(applyChatFlags(defaultConfig(), { instruction: 'web teks' }).config.instruction, 'web teks');
  assert.equal(applyChatFlags(defaultConfig(), { role: 'cmd teks' }).config.instruction, 'cmd teks');
});

test('applyChatFlags reset returns defaults', () => {
  const start = applyChatFlags(defaultConfig(), { model: 'x' }).config;
  const { config } = applyChatFlags(start, { reset: true });
  assert.deepEqual(config, defaultConfig());
});

test('applyChatFlags instruction clear/default restores default; nothink turns off', () => {
  const base = applyChatFlags(defaultConfig(), { role: 'hi', think: 'on' }).config;
  const cleared = applyChatFlags(base, { instruction: 'default', nothink: true }).config;
  assert.equal(cleared.instruction, defaultConfig().instruction);
  assert.equal(cleared.think, false);
});

test('buildMessages includes system (instruction+persona), history and user images', () => {
  const messages = buildMessages({
    instruction: 'INSTRUKSIKU', persona: 'sys',
    history: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }],
    text: 'apa ini', images: ['BASE64']
  });
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /INSTRUKSIKU/);
  assert.match(messages[0].content, /sys/);
  assert.equal(messages.length, 4);
  assert.deepEqual(messages[3], { role: 'user', content: 'apa ini', images: ['BASE64'] });
});

test('buildMessages falls back to default instruction when none given, omits images when none', () => {
  const messages = buildMessages({ persona: '', text: 'hi' });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /Bahasa Indonesia/);
  assert.equal(messages[1].images, undefined);
});

test('buildRequestBody carries model, think and options', () => {
  const body = buildRequestBody({ model: 'm', think: false, options: { num_predict: 10 } }, [{ role: 'user', content: 'x' }]);
  assert.equal(body.model, 'm');
  assert.equal(body.stream, false);
  assert.equal(body.think, false);
  assert.deepEqual(body.options, { num_predict: 10 });
});

test('cleanAnswer strips think blocks and normalizes markdown to WhatsApp', () => {
  assert.equal(cleanAnswer('<think>reasoning</think>Jawaban'), 'Jawaban');
  assert.equal(cleanAnswer('  plain  '), 'plain');
  assert.equal(cleanAnswer('ini **tebal** ya'), 'ini *tebal* ya');
});

test('cleanAnswer never returns empty when model only emitted reasoning', () => {
  // closed think but no answer after -> fall back to reasoning text
  assert.equal(cleanAnswer('<think>cuma mikir doang</think>'), 'cuma mikir doang');
  // unclosed think (cut by num_predict) -> keep the reasoning rather than empty
  assert.equal(cleanAnswer('<think>kepotong di tengah mikir'), 'kepotong di tengah mikir');
  // text after </think> is preferred
  assert.equal(cleanAnswer('<think>mikir</think>\nNih jawabannya'), 'Nih jawabannya');
});

test('applyChatFlags on/off toggles enabled', () => {
  assert.equal(applyChatFlags(defaultConfig(), { off: true }).config.enabled, false);
  const off = applyChatFlags(defaultConfig(), { off: true }).config;
  assert.equal(applyChatFlags(off, { on: true }).config.enabled, true);
});

test('toWhatsappFormat converts **bold**, headings and bullets', () => {
  assert.equal(toWhatsappFormat('**halo** dan ***kuat***'), '*halo* dan *kuat*');
  assert.equal(toWhatsappFormat('## Judul\nisi'), '*Judul*\nisi');
  assert.equal(toWhatsappFormat('- satu\n* dua'), '• satu\n• dua');
  assert.equal(toWhatsappFormat('biasa *tebal* aja'), 'biasa *tebal* aja');
});

test('OllamaChat.ask serializes concurrent requests (gantian)', async () => {
  let active = 0;
  let maxActive = 0;
  const order = [];
  const chat = new OllamaChat({
    filePath: '/tmp/__ollama_test_state.json',
    fetchImpl: async (_url, { body }) => {
      active++; maxActive = Math.max(maxActive, active);
      const parsed = JSON.parse(body);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      order.push(parsed.messages.at(-1).content);
      return { ok: true, json: async () => ({ message: { content: `ans:${parsed.messages.at(-1).content}` } }) };
    }
  });
  const results = await Promise.all([chat.ask({ text: 'one' }), chat.ask({ text: 'two' }), chat.ask({ text: 'three' })]);
  assert.equal(maxActive, 1, 'only one request in flight at a time');
  assert.deepEqual(order, ['one', 'two', 'three']);
  assert.deepEqual(results, ['ans:one', 'ans:two', 'ans:three']);
});

test('OllamaChat.ask surfaces non-ok response and keeps queue alive', async () => {
  let call = 0;
  const chat = new OllamaChat({
    filePath: '/tmp/__ollama_test_state2.json',
    fetchImpl: async () => {
      call++;
      if (call === 1) return { ok: false, status: 500, text: async () => 'boom' };
      return { ok: true, json: async () => ({ message: { content: 'ok' } }) };
    }
  });
  await assert.rejects(() => chat.ask({ text: 'x' }), /500/);
  assert.equal(await chat.ask({ text: 'y' }), 'ok');
});
