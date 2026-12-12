import test from 'node:test';
import assert from 'node:assert/strict';
import { isDirectChatJid, randRange, isBotMentioned, groupShouldReply } from '../src/aiReply.js';

test('isDirectChatJid: DM (incl @lid) true; group/broadcast/newsletter/status false', () => {
  assert.equal(isDirectChatJid('628@s.whatsapp.net'), true);
  assert.equal(isDirectChatJid('167@lid'), true);
  assert.equal(isDirectChatJid('12@g.us'), false);
  assert.equal(isDirectChatJid('x@broadcast'), false);
  assert.equal(isDirectChatJid('x@newsletter'), false);
  assert.equal(isDirectChatJid('status@broadcast'), false);
  assert.equal(isDirectChatJid(''), false);
});

test('randRange stays within [lo,hi] and clamps bad input', () => {
  for (let i = 0; i < 200; i++) {
    const v = randRange(5, 10);
    assert.ok(v >= 5 && v <= 10, `got ${v}`);
  }
  assert.equal(randRange(8, 3), 8);      // hi<lo -> hi=lo
  assert.ok(randRange(0, 0) >= 1);       // min clamp to 1
});

test('isBotMentioned detects owner jid in any node contextInfo', () => {
  const isOwner = (jid) => jid === '628owner@s.whatsapp.net';
  const tagged = { message: { extendedTextMessage: { contextInfo: { mentionedJid: ['x@s.whatsapp.net', '628owner@s.whatsapp.net'] } } } };
  const other = { message: { extendedTextMessage: { contextInfo: { mentionedJid: ['x@s.whatsapp.net'] } } } };
  const none = { message: { conversation: 'hi' } };
  assert.equal(isBotMentioned(tagged, isOwner), true);
  assert.equal(isBotMentioned(other, isOwner), false);
  assert.equal(isBotMentioned(none, isOwner), false);
});

test('groupShouldReply: tag always replies and resets; cadence fires at threshold', () => {
  const cadence = new Map();
  // Mention replies immediately regardless of mode.
  assert.equal(groupShouldReply(cadence, 'g@g.us', true, 5, 5, { mentionOnly: true }), true);
  // mentionOnly: non-mention never fires.
  assert.equal(groupShouldReply(cadence, 'g@g.us', false, 5, 5, { mentionOnly: true }), false);
  // Fixed threshold of 3: replies on the 3rd non-mention message, then resets.
  const c2 = new Map();
  const hits = [];
  for (let i = 0; i < 7; i++) hits.push(groupShouldReply(c2, 'h@g.us', false, 3, 3));
  assert.deepEqual(hits, [false, false, true, false, false, true, false]);
});
