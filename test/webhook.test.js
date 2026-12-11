import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  WebhookServer,
  WebhookConfigStore,
  generateWebhookToken,
  tokensMatch,
  parseWebhookPayload
} from '../src/webhook.js';

const LOOPBACK_ONLY = async () => [];

async function tempFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'webhook-'));
  return path.join(dir, 'webhook.json');
}

// Start a server bound to loopback on an OS-assigned port, and return its base URL.
async function startServer({ token = 'secret-token', deliver } = {}) {
  const calls = [];
  const server = new WebhookServer({
    port: 0,
    resolveHost: LOOPBACK_ONLY,
    deliver: deliver || (async (payload) => { calls.push(payload); }),
    targetName: () => 'grup tes'
  });
  server.setToken(token);
  await server.start();
  const port = server.servers.get('127.0.0.1').address().port;
  return { server, calls, base: `http://127.0.0.1:${port}` };
}

test('parseWebhookPayload reads JSON content, username, plain text and form bodies', () => {
  assert.deepEqual(
    parseWebhookPayload('application/json', Buffer.from('{"content":"hai","username":"svc"}')),
    { content: 'hai', username: 'svc' }
  );
  // text/message are accepted as aliases for content.
  assert.equal(parseWebhookPayload('application/json', Buffer.from('{"text":"lewat text"}')).content, 'lewat text');
  assert.equal(parseWebhookPayload('text/plain', Buffer.from('teks mentah')).content, 'teks mentah');
  const form = parseWebhookPayload('application/x-www-form-urlencoded', Buffer.from('content=hai&username=svc'));
  assert.deepEqual(form, { content: 'hai', username: 'svc' });
});

test('parseWebhookPayload rejects empty bodies and bad JSON, and trims overly long text', () => {
  assert.throws(() => parseWebhookPayload('text/plain', Buffer.from('   ')), /kosong/);
  assert.throws(() => parseWebhookPayload('application/json', Buffer.from('{not json')), /tidak valid/);
  const long = parseWebhookPayload('text/plain', Buffer.from('a'.repeat(5000)));
  assert.ok(long.content.length <= 4097 && long.content.endsWith('…'));
});

test('tokensMatch is a constant-time equality that is false for empty or mismatched input', () => {
  assert.equal(tokensMatch('abc', 'abc'), true);
  assert.equal(tokensMatch('abc', 'abd'), false);
  assert.equal(tokensMatch('abc', 'abcd'), false);
  assert.equal(tokensMatch('', ''), false);
  assert.equal(tokensMatch(null, undefined), false);
});

test('generateWebhookToken returns a long URL-safe random string each time', () => {
  const a = generateWebhookToken();
  const b = generateWebhookToken();
  assert.notEqual(a, b);
  assert.match(a, /^[A-Za-z0-9_-]{24,}$/);
});

test('WebhookConfigStore enables, resets, disables and persists across loads', async () => {
  const file = await tempFile();
  const store = new WebhookConfigStore(file);
  await store.load();
  assert.equal(store.enabled, false);

  await store.enable({ targetJid: '123@g.us', targetName: 'grup tes' });
  assert.equal(store.enabled, true);
  const first = store.snapshot().token;
  assert.ok(first);

  // enable() keeps the existing token but can move the target.
  await store.enable({ targetJid: '999@g.us', targetName: 'pindah' });
  assert.equal(store.snapshot().token, first);
  assert.equal(store.snapshot().targetJid, '999@g.us');

  await store.reset();
  assert.notEqual(store.snapshot().token, first);

  const reloaded = new WebhookConfigStore(file);
  await reloaded.load();
  assert.equal(reloaded.enabled, true);
  assert.equal(reloaded.snapshot().token, store.snapshot().token);
  assert.equal(reloaded.snapshot().targetName, 'pindah');

  await store.disable();
  assert.equal(store.enabled, false);
  assert.equal(store.snapshot().token, null);
});

test('WebhookConfigStore migrates the older groupJid/groupName fields', async () => {
  const file = await tempFile();
  await fs.writeFile(file, JSON.stringify({ enabled: true, token: 't', groupJid: 'g@g.us', groupName: 'lama' }));
  const store = new WebhookConfigStore(file);
  await store.load();
  assert.equal(store.snapshot().targetJid, 'g@g.us');
  assert.equal(store.snapshot().targetName, 'lama');
});

test('WebhookServer delivers a POST with the right token and rejects a wrong one', async () => {
  const { server, calls, base } = await startServer({ token: 'good' });
  try {
    const ok = await fetch(`${base}/hook/good`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'halo', username: 'svc' })
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(calls, [{ content: 'halo', username: 'svc' }]);

    const bad = await fetch(`${base}/hook/wrong`, { method: 'POST', body: 'x' });
    assert.equal(bad.status, 401);
    assert.equal(calls.length, 1);

    // GET returns the webhook identity without sending anything.
    const info = await fetch(`${base}/hook/good`);
    assert.equal(info.status, 200);
    assert.deepEqual(await info.json(), { ok: true, name: 'webhook', target: 'grup tes' });
    assert.equal(calls.length, 1);
  } finally {
    await server.stop();
  }
});

test('WebhookServer surfaces a delivery failure as the thrown status', async () => {
  const { server, base } = await startServer({
    token: 'good',
    deliver: async () => { throw Object.assign(new Error('WhatsApp disconnected'), { status: 503 }); }
  });
  try {
    const res = await fetch(`${base}/hook/good`, { method: 'POST', body: 'halo' });
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /disconnected/);
  } finally {
    await server.stop();
  }
});

test('WebhookServer rate-limits a flood of posts', async () => {
  const { server, base } = await startServer({ token: 'good' });
  try {
    let limited = false;
    for (let i = 0; i < 25; i += 1) {
      const res = await fetch(`${base}/hook/good`, { method: 'POST', body: `m${i}` });
      if (res.status === 429) { limited = true; break; }
    }
    assert.equal(limited, true);
  } finally {
    await server.stop();
  }
});

test('WebhookServer returns no URLs until a token is set', async () => {
  const server = new WebhookServer({ port: 8791, resolveHost: LOOPBACK_ONLY, deliver: async () => {} });
  await server.start();
  try {
    assert.deepEqual(server.urls(), []);
    server.setToken('tok');
    const urls = server.urls();
    assert.equal(urls.length, 1);
    assert.equal(urls[0].kind, 'local');
    assert.match(urls[0].url, /^http:\/\/127\.0\.0\.1:8791\/hook\/tok$/);
  } finally {
    await server.stop();
  }
});
