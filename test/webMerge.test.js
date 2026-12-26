import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeLatest } from '../src/importantWeb/merge.js';

const msgs = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ ts: from + i, id: `m${from + i}` }));

test('mergeLatest keeps older pages when the newest page overlaps', () => {
  const result = mergeLatest(msgs(1, 100), msgs(61, 130), true, true);
  assert.equal(result.messages.length, 130);
  assert.equal(result.hasMore, true);
});

test('mergeLatest drops a disconnected older block so scrolling up fills the gap', () => {
  const result = mergeLatest(msgs(1, 100), msgs(201, 260), true, true);
  assert.deepEqual(result.messages, msgs(201, 260));
  assert.equal(result.hasMore, true);
});

test('mergeLatest keeps everything when the newest page reaches the start of history', () => {
  const result = mergeLatest(msgs(1, 5), msgs(10, 12), false, true);
  assert.equal(result.messages.length, 8);
});
