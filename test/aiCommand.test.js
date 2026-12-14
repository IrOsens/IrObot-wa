import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAiCommand } from '../src/aiCommand.js';

test('plain text is a question', () => {
  assert.deepEqual(parseAiCommand('apa kabar dunia'), { afk: {}, chat: {}, text: 'apa kabar dunia', status: false, legacy: false });
});

test('legacy ,ai forms map to AFK settings', () => {
  assert.deepEqual(parseAiCommand('on').afk, { enabled: true });
  assert.deepEqual(parseAiCommand('off').afk, { enabled: false });
  assert.equal(parseAiCommand('status').status, true);
  assert.deepEqual(parseAiCommand('group on').afk, { group: true });
  assert.deepEqual(parseAiCommand('grup').afk, { group: null });
  assert.deepEqual(parseAiCommand('persona santai banget ya').afk, { persona: 'santai banget ya' });
  assert.deepEqual(parseAiCommand('persona set gaul').afk, { persona: 'gaul' });
  assert.deepEqual(parseAiCommand('persona clear').afk, { persona: '' });
  assert.deepEqual(parseAiCommand('persona').afk, { showPersona: true });
});

test('a question that starts with a legacy word is still a question', () => {
  assert.equal(parseAiCommand('on kah lampunya?').text, 'on kah lampunya?');
  assert.equal(parseAiCommand('group chat itu apa').text, 'group chat itu apa');
});

test('AFK flags', () => {
  const parsed = parseAiCommand('-afk on -dm off -sticker on -groupmode mention -persona "gaya santai"');
  assert.deepEqual(parsed.afk, { enabled: true, dm: false, sticker: true, groupMode: 'mention', persona: 'gaya santai' });
  assert.equal(parsed.text, '');
  assert.deepEqual(parseAiCommand('-persona clear').afk, { persona: '' });
  assert.throws(() => parseAiCommand('-afk maybe'), /on atau off/);
  assert.throws(() => parseAiCommand('-groupmode all'), /groupmode/);
});

test('model flags combine with a question', () => {
  const parsed = parseAiCommand('-model qwen -temp 0.5 -think kenapa langit biru');
  assert.deepEqual(parsed.chat, { model: 'qwen', temp: '0.5', think: true });
  assert.equal(parsed.text, 'kenapa langit biru');
  assert.deepEqual(parseAiCommand('-off').chat, { off: true });
  assert.equal(parseAiCommand('-status').status, true);
  assert.throws(() => parseAiCommand('-on -off'), /salah satu/);
});
