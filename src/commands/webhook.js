// Discord-style webhooks: relay, status and the ,webhook command.
import { WebhookConfigStore, WebhookServer } from '../webhook.js';
import { applyBotRuntimeState, ownUserJid, ownerState, runAsOwner, secondRuntime, state, workerRuntimes, workerScope } from '../runtime.js';
import { WEBHOOK_PORT } from '../config.js';
import { inspectBackupFolders } from '../runtimeConfig.js';
import { logger } from '../logger.js';
import { vpnHosts } from '../importantWeb.js';
import { TAILSCALE_HOSTNAME } from '../services.js';
import { generateMessageIDV2 } from 'baileys';
import { sendBotMessage, sendText } from '../messaging.js';
import { UserInputError } from '../errors.js';
import { normalizePhoneNumber } from '../phone.js';

// Discord-style webhooks: another service POSTs text to a private link and the bot relays it to
// WhatsApp. Managed on the Web UI dashboard (sending account and target per webhook); ,webhook on
// makes one for the chat it is typed in. The server listens on the VPN addresses only, and only
// while at least one webhook is switched on.
export async function setupWebhook() {
  const config = new WebhookConfigStore();
  await config.load();
  state.webhookConfig = config;
  state.webhook = new WebhookServer({
    port: WEBHOOK_PORT,
    logger,
    resolveHost: async () => (await vpnHosts()).map((host) => (host.kind === 'tailscale' ? { ...host, name: TAILSCALE_HOSTNAME } : host)),
    findHook: (token) => config.findByToken(token),
    deliver: deliverWebhookMessage
  });
  await syncWebhookServer();
}

export async function syncWebhookServer() {
  const { webhook: server, webhookConfig: config } = ownerState;
  if (!config?.anyEnabled) await server?.stop();
  else if (!server.running) await server.start().catch((error) => logger.warn('Webhook start failed', { error: error.message }));
}

export const webhookError = (message) => Object.assign(new Error(message), { status: 503 });

// The account a webhook sends from: { run } executes inside it. Null when it is not connected.
export function webhookSender(sender) {
  if (sender === 'me') return ownerState.connected && ownerState.sock ? { run: (fn) => runAsOwner(fn) } : null;
  const worker = sender === 'second' ? null : ownerState.workerStore?.list().find((item) => item.phone === sender);
  const runtime = sender === 'second' ? secondRuntime() : worker && workerRuntimes.get(worker.id);
  const scope = runtime?.scope;
  return scope?.state?.connected && scope.state.sock ? { run: (fn) => workerScope.run(scope, fn) } : null;
}

// Relays one webhook payload. Throws with a .status so the HTTP side can answer.
export async function deliverWebhookMessage(hook, { content, username }) {
  const sender = webhookSender(hook.sender);
  if (!sender) throw webhookError(hook.sender === 'second' ? 'Belum ada worker second yang terhubung ke WhatsApp.' : 'Akun pengirim webhook sedang tidak terhubung ke WhatsApp.');
  const target = hook.target === 'me' ? runAsOwner(() => (ownerState.sock ? ownUserJid() : 'me')) : hook.target;
  if (target === 'me') throw webhookError('Akun utama belum terhubung, jadi nomornya belum diketahui.');
  // A zero-width space keeps ",command" text from a service from being run as a command by an
  // account that trusts the sender.
  const text = username ? `*${username}*\n${content}` : content.replace(/^\s*,/, '\u200b,');
  await sender.run(() => {
    // Known before sending: the main account must not notify about (or run) the bot's own message.
    const messageId = generateMessageIDV2(ownUserJid());
    return sendBotMessage(target, { text }, { messageId, plain: true });
  });
}

// ---------- Web UI webhook management ----------
export function listWebhooks() {
  const config = ownerState.webhookConfig;
  const online = (sender) => Boolean(webhookSender(sender));
  return {
    hooks: (config?.list() || []).map((hook) => ({ ...hook, urls: hook.enabled ? ownerState.webhook.urls(hook.token) : [] })),
    senders: [
      { id: 'second', name: 'Worker second', online: online('second') },
      { id: 'me', name: 'Akun utama', online: online('me') },
      ...(ownerState.workerStore?.list() || []).filter((worker) => worker.status !== 'logged_out').map((worker) => ({
        id: worker.phone, name: `${worker.name || `+${worker.phone}`} (#${worker.id})`, online: online(worker.phone)
      }))
    ]
  };
}

// Groups an account is in, as webhook targets. Asked from WhatsApp, so kept for a few minutes.
export const webhookGroupCache = new Map();
export async function listWebhookGroups(sender) {
  const cached = webhookGroupCache.get(sender);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.groups;
  const account = webhookSender(sender);
  if (!account) throw new UserInputError('Akun pengirim sedang tidak terhubung ke WhatsApp.');
  const found = await account.run(() => state.sock.groupFetchAllParticipating());
  const groups = Object.values(found || {}).filter((group) => group?.id && group.subject && !group.isCommunity)
    .map((group) => ({ id: group.id, name: group.subject }))
    .sort((a, b) => a.name.localeCompare(b.name, 'id'));
  webhookGroupCache.set(sender, { at: Date.now(), groups });
  return groups;
}

export async function webhookFields({ name, sender, target, enabled } = {}, current = null) {
  const fields = {};
  if (name !== undefined) fields.name = String(name);
  if (enabled !== undefined) fields.enabled = Boolean(enabled);
  if (sender !== undefined) {
    const id = String(sender);
    if (!['second', 'me'].includes(id) && !ownerState.workerStore?.list().some((worker) => worker.phone === id)) throw new UserInputError('Akun pengirim tidak dikenal.');
    fields.sender = id;
  }
  if (target !== undefined) {
    const value = String(target).trim();
    if (value === 'me') Object.assign(fields, { target: 'me', targetName: '' });
    else if (value === current?.target && (!value.endsWith('@g.us') || (fields.sender ?? current.sender) === current.sender)) fields.target = value;
    else if (value.endsWith('@g.us')) {
      const group = (await listWebhookGroups(fields.sender ?? current?.sender ?? 'second')).find((item) => item.id === value);
      if (!group) throw new UserInputError('Akun pengirim tidak ada di grup itu.');
      Object.assign(fields, { target: group.id, targetName: group.name });
    } else {
      const phone = normalizePhoneNumber(value.split('@')[0]);
      Object.assign(fields, { target: `${phone}@s.whatsapp.net`, targetName: `+${phone}` });
    }
  }
  return fields;
}

export const webhookAdmin = {
  list: async () => listWebhooks(),
  groups: (sender) => listWebhookGroups(sender),
  create: async (body) => {
    await ownerState.webhookConfig.create(await webhookFields(body));
    await syncWebhookServer();
    return listWebhooks();
  },
  update: async (id, body) => {
    const current = ownerState.webhookConfig.get(id);
    // A group target belongs to its sender, so a new sender has to be in that group too.
    const input = body.sender !== undefined && body.target === undefined ? { ...body, target: current.target } : body;
    await ownerState.webhookConfig.update(id, await webhookFields(input, current));
    await syncWebhookServer();
    return listWebhooks();
  },
  regenerate: async (id) => {
    await ownerState.webhookConfig.regenerate(id);
    return listWebhooks();
  },
  remove: async (id) => {
    await ownerState.webhookConfig.remove(id);
    await syncWebhookServer();
    return listWebhooks();
  },
  test: async (id) => {
    const hook = ownerState.webhookConfig.get(id);
    await deliverWebhookMessage(hook, { username: hook.name, content: `Tes webhook (${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB).` });
  }
};

// ---------- Web UI backup settings ----------
export async function backupSettings() {
  const config = state.runtimeConfig;
  const target = config.storageTarget('backup');
  const group = config.destination('backup');
  const root = config.backupRoot();
  const root2 = config.backupRoot2();
  return {
    mode: target.mode,
    root,
    root2,
    // What saving would do: which of <root>/backup and <root>/auth-backup exist already.
    check: await inspectBackupFolders(root),
    check2: await inspectBackupFolders(root2),
    group: group && typeof group === 'object' ? group.savedName || group.jid : String(group || ''),
    // Old per-folder settings that do not follow the <root>/backup naming and are still in use.
    legacy: [config.data.backup?.authDir, config.data.backup?.dataDir2, config.data.backup?.authDir2].filter(Boolean)
  };
}

export async function setBackupSettings({ mode, root, root2 } = {}) {
  const config = state.runtimeConfig;
  if (root2 !== undefined) await config.set('backup.root2', String(root2));
  if (mode === 'local') await config.setStorage('backup', 'local', String(root ?? config.backupRoot()).trim());
  else if (mode === 'group') {
    if (root !== undefined) await config.set('backup.root', String(root));
    if (config.storageTarget('backup').mode !== 'group') await config.setStorage('backup', 'group', config.destination('backup'));
  }
  else if (mode !== undefined) throw new UserInputError('Pilih tujuan backup: folder server atau grup WhatsApp.');
  state.setupNotices.delete('backup');
  applyBotRuntimeState();
  await logger.info('Backup settings changed from Web UI', { mode });
  return backupSettings();
}

export function webhookChatName(jid) {
  if (jid.endsWith('@g.us')) return state.groups.get(jid)?.subject || state.chatDirectory.nameFor(jid) || 'grup ini';
  return state.chatDirectory.nameFor(jid) || 'chat ini';
}

export function webhookUrlLines(hook) {
  const urls = hook ? state.webhook.urls(hook.token) : [];
  if (!urls.length) return ['(belum ada alamat aktif: Tailscale atau NetBird belum siap)'];
  const label = { tailscale: 'Tailscale', netbird: 'NetBird' };
  return urls.map(({ kind, url }) => `• ${label[kind] || kind}: ${url}`);
}

export const WEBHOOK_WEB_HINT = 'Webhook lain (pengirim dan tujuan bebas) diatur di Web UI → Dashboard → Webhook.';

export function webhookStatusText() {
  const hook = state.webhookConfig.commandHook;
  if (!hook?.enabled) {
    return `Webhook chat: nonaktif.\nKetik ,webhook on di chat yang mau jadi tujuan. Link-nya muncul di sini, lalu service lain bisa kirim pesan lewat link itu.\n${WEBHOOK_WEB_HINT}`;
  }
  return [
    `Webhook: aktif → ${hook.targetName || 'chat tujuan'}.`,
    '',
    ...webhookUrlLines(hook),
    '',
    'Kirim POST {"content":"pesan"} atau teks biasa ke link di atas. Rahasiakan link ini — siapa pun yang punya link bisa kirim ke chat tujuan.',
    'Ganti token: ,webhook reset · matikan: ,webhook off · uji: ,webhook test.',
    WEBHOOK_WEB_HINT
  ].join('\n');
}

export async function handleWebhookCommand(message, command) {
  const jid = message.key.remoteJid;
  const config = state.webhookConfig;
  if (!config || !state.webhook) { await sendText(jid, 'Webhook belum siap, coba lagi sebentar.'); return; }
  const current = config.commandHook;
  const action = (command.args[0] || '').toLowerCase();

  if (!action || action === 'status' || action === 'info') {
    await sendText(jid, webhookStatusText());
    return;
  }
  if (['on', 'create', 'enable'].includes(action)) {
    const name = webhookChatName(jid);
    const hook = await config.bindCommandHook({ target: jid, targetName: name });
    await syncWebhookServer();
    await sendText(jid, [
      `Webhook aktif → pesan dari link akan dikirim ke ${name}.`,
      '',
      ...webhookUrlLines(hook),
      '',
      'Pakai seperti webhook Discord: POST {"content":"pesan"} atau teks biasa. Rahasiakan link ini.',
      'Ganti token: ,webhook reset · matikan: ,webhook off · uji: ,webhook test.'
    ].join('\n'));
    return;
  }
  if (['reset', 'rotate'].includes(action)) {
    if (!current?.enabled) { await sendText(jid, 'Webhook belum aktif. Ketik ,webhook on dulu di chat tujuan.'); return; }
    const hook = await config.regenerate(current.id);
    await sendText(jid, `Token baru dibuat, link lama sudah mati.\n\n${webhookUrlLines(hook).join('\n')}`);
    return;
  }
  if (['off', 'delete', 'disable'].includes(action)) {
    if (current) await config.remove(current.id);
    await syncWebhookServer();
    await sendText(jid, 'Webhook chat dimatikan dan link-nya berhenti berfungsi.');
    return;
  }
  if (action === 'test') {
    if (!current?.enabled) { await sendText(jid, 'Webhook belum aktif. Ketik ,webhook on dulu di chat tujuan.'); return; }
    try {
      await webhookAdmin.test(current.id);
      await sendText(jid, `Pesan tes dikirim ke ${current.targetName || 'chat tujuan'}.`);
    } catch (error) {
      await sendText(jid, `Gagal kirim tes: ${error.message}`);
    }
    return;
  }
  await sendText(jid, 'Pakai: ,webhook (status) · ,webhook on · ,webhook reset · ,webhook off · ,webhook test.');
}
