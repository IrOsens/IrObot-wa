import test from 'node:test';
import assert from 'node:assert/strict';
import { reactionIntent } from '../src/reactionActions.js';

test('reactionIntent accepts skin tones and missing variation selectors', () => {
  for (const emoji of ['👍', '👍🏻', '👍🏿', '❤️', '❤', '✅']) assert.equal(reactionIntent(emoji), 'confirm', emoji);
  for (const emoji of ['❌', '👎', '👎🏽', '❎']) assert.equal(reactionIntent(emoji), 'cancel', emoji);
  for (const emoji of ['', '😂', '🏻', null]) assert.equal(reactionIntent(emoji), null, String(emoji));
});
