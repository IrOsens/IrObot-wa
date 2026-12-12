import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { watchOfflineBatches } from '../src/workerConnection.js';

const quietLog = { info: async () => {}, warn: async () => {} };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('offline backlog larger than one batch keeps requesting batches until the server says done', async () => {
  const ws = new EventEmitter();
  const ev = new EventEmitter();
  const sent = [];
  const sock = { ws, ev, sendNode: async (node) => { sent.push(node); } };
  const watch = watchOfflineBatches(sock, { idleMs: 20, log: quietLog });

  ws.emit('frame', { tag: 'ib', attrs: {}, content: [{ tag: 'offline_preview', attrs: { count: '160' } }] });
  ws.emit('frame', { tag: 'message', attrs: { offline: '0' } });
  await wait(50);
  assert.ok(sent.length >= 1, 'server went quiet mid-backlog: next batch requested');
  assert.deepEqual(sent[0].content[0], { tag: 'offline_batch', attrs: { count: '100' } });

  ws.emit('frame', { tag: 'ib', attrs: {}, content: [{ tag: 'offline', attrs: { count: '160' } }] });
  const after = sent.length;
  await wait(60);
  assert.equal(sent.length, after, 'no more requests once the backlog is done');
  assert.equal(watch.pending, false);
});

test('no backlog announced: nothing is requested', async () => {
  const ws = new EventEmitter();
  const sent = [];
  watchOfflineBatches({ ws, ev: new EventEmitter(), sendNode: async (node) => { sent.push(node); } }, { idleMs: 10, log: quietLog });
  ws.emit('frame', { tag: 'message', attrs: {} });
  await wait(40);
  assert.equal(sent.length, 0);
});
