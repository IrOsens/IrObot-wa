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

// The real server only gets VPN addresses; tests hand it loopback as if it were one.
const TEST_HOST = async () => [{ ip: '127.0.0.1', kind: 'tailscale', name: 'minipc.test' }];
const HOOK = { id: 'a1', name: 'CI', token: 'good', enabled: true, sender: 'second', target: '1@g.us', targetName: 'grup tes' };

async function tempFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'webhook-'));
  return path.join(dir, 'webhook.json');
}

// Start a server bound to loopback on an OS-assigned port, and return its base URL.
async function startServer({ hooks = [HOOK], deliver } = {}) {
  const calls = [];
  const server = new WebhookServer({
    port: 0,
    resolveHost: TEST_HOST,
    findHook: (token) => hooks.find((hook) => tokensMatch(token, hook.token)) || null,
    deliver: deliver || (async (hook, payload) => { calls.push([hook.id, payload]); })
  });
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

test('parseWebhookPayload reads Discord embeds', () => {
  const body = { username: 'Grafana', embeds: [{ title: 'Alert', description: 'disk penuh', fields: [{ name: 'host', value: 'minipc' }] }] };
  assert.equal(parseWebhookPayload('application/json', Buffer.from(JSON.stringify(body))).content, '*Alert*\ndisk penuh\nhost: minipc');
});

test('WebhookConfigStore keeps several webhooks: add, edit, new link, switch off, delete', async () => {
  const file = await tempFile();
  const store = new WebhookConfigStore(file);
  await store.load();
  assert.equal(store.anyEnabled, false);

  const first = await store.create({ name: 'CI' });
  const second = await store.create({ name: 'Grafana', sender: '628111', target: '1@g.us', targetName: 'ops' });
  assert.deepEqual([first.sender, first.target, first.enabled], ['second', 'me', true], 'default: the second worker to the main account');
  assert.equal(store.findByToken(second.token).id, second.id);

  const renewed = await store.regenerate(first.id);
  assert.equal(store.findByToken(first.token), null, 'the old link is dead');
  assert.equal(store.findByToken(renewed.token).id, first.id);

  await store.update(second.id, { enabled: false, name: 'Monitor' });
  assert.equal(store.findByToken(second.token), null, 'switched off');

  const reloaded = new WebhookConfigStore(file);
  await reloaded.load();
  assert.deepEqual(reloaded.list(), store.list());
  await reloaded.remove(first.id);
  assert.deepEqual(reloaded.list().map((hook) => hook.name), ['Monitor']);
  assert.equal(reloaded.anyEnabled, false);
  assert.throws(() => reloaded.get(first.id), /tidak ditemukan/);
});

test('WebhookConfigStore: ,webhook on keeps one webhook of its own and moves it between chats', async () => {
  const store = new WebhookConfigStore(await tempFile());
  await store.load();
  const bound = await store.bindCommandHook({ target: '1@g.us', targetName: 'a' });
  const moved = await store.bindCommandHook({ target: '2@g.us', targetName: 'b' });
  assert.equal(moved.token, bound.token);
  assert.equal(store.list().length, 1);
  assert.deepEqual([store.commandHook.target, store.commandHook.sender], ['2@g.us', 'me']);
});

test('WebhookConfigStore migrates the older single-webhook file', async () => {
  const file = await tempFile();
  await fs.writeFile(file, JSON.stringify({ enabled: true, token: 't', groupJid: 'g@g.us', groupName: 'lama' }));
  const store = new WebhookConfigStore(file);
  await store.load();
  const hook = store.findByToken('t');
  assert.deepEqual([hook.target, hook.targetName, hook.sender, hook.command], ['g@g.us', 'lama', 'me', true]);
});

test('WebhookServer delivers a POST with the right token and rejects a wrong one', async () => {
  const { server, calls, base } = await startServer();
  try {
    const ok = await fetch(`${base}/hook/good`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'halo', username: 'svc' })
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(calls, [['a1', { content: 'halo', username: 'svc' }]]);

    const bad = await fetch(`${base}/hook/wrong`, { method: 'POST', body: 'x' });
    assert.equal(bad.status, 401);
    assert.equal(calls.length, 1);

    // GET returns the webhook identity without sending anything.
    const info = await fetch(`${base}/hook/good`);
    assert.equal(info.status, 200);
    assert.deepEqual(await info.json(), { ok: true, name: 'CI', target: 'grup tes' });
    assert.equal(calls.length, 1);
  } finally {
    await server.stop();
  }
});

test('WebhookServer surfaces a delivery failure as the thrown status', async () => {
  const { server, base } = await startServer({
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

test('WebhookServer rate-limits a flood of posts per webhook', async () => {
  const { server, base } = await startServer({ hooks: [HOOK, { ...HOOK, id: 'b2', token: 'other' }] });
  try {
    let limited = false;
    for (let i = 0; i < 25; i += 1) {
      const res = await fetch(`${base}/hook/good`, { method: 'POST', body: `m${i}` });
      if (res.status === 429) { limited = true; break; }
    }
    assert.equal(limited, true);
    assert.equal((await fetch(`${base}/hook/other`, { method: 'POST', body: 'x' })).status, 200, 'another webhook is unaffected');
  } finally {
    await server.stop();
  }
});

test('WebhookServer listens on the VPN addresses only and not at all without one', async () => {
  const server = new WebhookServer({ port: 0, resolveHost: async () => [], findHook: () => HOOK, deliver: async () => {} });
  await server.start();
  assert.equal(server.running, false);
  assert.deepEqual(server.urls('tok'), []);
  await server.stop();

  const { server: live } = await startServer();
  try {
    live.port = 8791;
    assert.deepEqual([...live.servers.keys()], ['127.0.0.1'], 'nothing besides the address it was given');
    assert.deepEqual(live.urls('tok'), [{ kind: 'tailscale', url: 'http://minipc.test:8791/hook/tok' }]);
  } finally {
    await live.stop();
  }
});
