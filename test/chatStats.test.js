import test from 'node:test';
import assert from 'node:assert/strict';
import { computeChatStats } from '../src/chatStats.js';
import { createPeople } from '../src/chatAssistant.js';

const at = (iso, extra = {}) => ({ id: iso + JSON.stringify(extra), ts: Date.parse(iso), fromMe: false, sender: '6281@s.whatsapp.net', pushName: 'Budi', kind: 'text', text: 'x', ...extra });

test('chat stats count days and hours in WIB, fill quiet days and rank senders', () => {
  const messages = [
    at('2026-12-19T17:30:00Z'), // 00:30 WIB on the 20th
    at('2026-12-20T05:00:00Z', { fromMe: true, sender: 'me' }),
    at('2026-12-22T05:10:00Z', { kind: 'sticker' }),
    at('2026-12-22T05:20:00Z', { edited: true }),
    at('2026-12-22T05:30:00Z', { sender: '6282@s.whatsapp.net', pushName: 'Sari', deleted: true })
  ];
  const people = createPeople(messages, { meName: 'Iro' });
  const stats = computeChatStats(messages, { people });
  assert.equal(stats.total, 5);
  assert.equal(stats.fromMe, 1);
  assert.equal(stats.edited, 1);
  assert.equal(stats.deleted, 1);
  assert.deepEqual(stats.perDay, [{ day: '2026-12-20', count: 2 }, { day: '2026-12-21', count: 0 }, { day: '2026-12-22', count: 3 }]);
  assert.equal(stats.hours[0], 1, '00:30 WIB');
  assert.equal(stats.busiestHour, 12, '05:xx UTC is 12:xx WIB');
  assert.equal(stats.kinds.text, 4);
  assert.equal(stats.kinds.sticker, 1);
  assert.deepEqual(stats.topSenders.map((item) => [item.label, item.count]), [['Budi', 3], ['Iro (pemilik)', 1], ['Sari', 1]].sort((a, b) => b[1] - a[1] || 0));
});

test('chat stats of an empty chat are empty, and the day series is capped', () => {
  const empty = computeChatStats([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.busiestHour, null);
  assert.deepEqual(empty.perDay, []);
  const long = computeChatStats([at('2026-01-01T05:00:00Z'), at('2026-12-01T05:00:00Z')], { maxDays: 10 });
  assert.equal(long.perDay.length, 10);
  assert.equal(long.perDay.at(-1).day, '2026-12-01');
});
