// ,jadibot: link another WhatsApp number as a worker by QR or pairing code, with owner approval.
import { ownUserJid, ownerState, runAsOwner, state } from '../runtime.js';
import { jidNormalizedUser } from 'baileys';
import { sameActor } from '../chatDirectory.js';
import { sendBotMessage, sendText } from '../messaging.js';
import { logger } from '../logger.js';
import { readCommandFlags } from '../commandFlags.js';
import { UserInputError } from '../errors.js';
import { botText, cmd } from '../reply.js';
import { displayPhoneFromJid, normalizePhoneToJid as normalizePhoneToWhatsAppJid } from '../phone.js';
import { reactionIntent } from '../reactionActions.js';
import { extractQuotedMessage } from '../text.js';
import path from 'node:path';
import { WORKERS_PENDING_DIR } from '../config.js';
import { WorkerConnection } from '../workerConnection.js';
import QRCode from 'qrcode';
import fs from 'node:fs/promises';
import { waLink } from '../workers.js';

// Functions that still live in index.js (they need its worker plumbing); bound once at start-up.
const deps = {};
export function bindJadibot(next) {
  Object.assign(deps, next);
}

export const JADIBOT_REQUEST_TTL_MS = 10 * 60 * 1000;
export const JADIBOT_QR_TTL_MS = 60 * 1000;
export const JADIBOT_LOGIN_WAIT_LIMIT = 4;
export const JADIBOT_APPROVE_WORDS = ['accept', 'yes', 'ya'];
export const JADIBOT_REJECT_WORDS = ['no', 'tolak', 'reject', 'tidak'];

export const jadibotRequests = new Map();
export const jadibotApprovals = new Map();
export const jadibotCooldowns = new Map();
export const jadibotPairings = new Map();
export let nextJadibotRequestId = 1;
export let adminWorkerSession = null;
export function setAdminWorkerSession(value) {
  adminWorkerSession = value;
}

export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function ownerAccountJids() {
  const user = ownerState.sock?.user;
  return [user?.id, user?.lid].filter(Boolean).map((jid) => jidNormalizedUser(jid));
}

export function isOwnerAccountJid(jid) {
  if (!jid) return false;
  return ownerAccountJids().some((ownerJid) => sameActor(ownerJid, jid));
}

export async function notifyOwner(text) {
  // A message from the "second" worker rings the phone; one the main account sends itself does not.
  if (await deps.notifyViaSecond(text)) return;
  await runAsOwner(async () => {
    if (!state.connected) return;
    try {
      await sendText(ownUserJid(), text);
    } catch (error) {
      await logger.warn('Owner notification failed', { error: error.message });
    }
  });
}

export async function safeSendText(jid, text) {
  try {
    await sendText(jid, text);
  } catch (error) {
    await logger.warn('Send text failed', { jid, error: error.message });
  }
}

export async function handleJadibot(message, command, context) {
  const jid = message.key.remoteJid;
  const { flags, positional } = readCommandFlags(command.rawArgs, { switches: ['kode'], aliases: { '-code': 'kode' }, strict: true });
  if (flags.kode) {
    if (['code', 'kode'].includes(positional[0]?.value.toLowerCase())) throw new UserInputError('Opsi -kode hanya boleh ditulis satu kali.');
    command = { ...command, args: ['kode', ...positional.map(({ value }) => value)] };
  }
  const firstArg = (command.args[0] || '').toLowerCase();
  const mode = ['kode', 'code'].includes(firstArg) ? 'code' : 'qr';
  if (context.isOwner) {
    await handleAdminJadibot(message, command, mode);
    return;
  }
  const requesterJid = context.actorJid;
  const phoneJid = await resolveRequesterPhoneJid(message, requesterJid);

  if (phoneJid) {
    const existing = state.workerStore.findByPhone(phoneJid);
    if (existing && existing.status !== 'logged_out') {
      throw new UserInputError(`Nomor kamu sudah terhubung sebagai worker #${existing.id}. Untuk berhenti, logout perangkat tertaut di WhatsApp.`);
    }
  }
  if (mode === 'code' && !phoneJid) throw new UserInputError('Nomor kamu tidak terbaca untuk kode tautan. Pakai ,jadibot untuk QR.');
  await cleanupJadibotState();
  await replaceActivePairing(requesterJid, mode);

  const request = { requesterJid, phoneJid, chatJid: jid, messageKey: message.key, mode, name: message.pushName || '' };
  if ((jadibotApprovals.get(requesterJid) || 0) > Date.now()) {
    await startJadibotPairing(request);
    return;
  }
  if (findJadibotRequestByRequester(requesterJid)) throw new UserInputError('Permintaan jadibot kamu masih menunggu persetujuan admin.');
  if ((jadibotCooldowns.get(requesterJid) || 0) > Date.now()) throw new UserInputError('Permintaan jadibot kamu baru saja ditolak. Coba lagi nanti.');

  request.id = nextJadibotRequestId++;
  request.createdAt = Date.now();
  jadibotRequests.set(request.id, request);
  const ack = await sendText(jid, botText('Permintaan jadibot dikirim ke admin. Tunggu persetujuan, ya.'));
  request.ackKey = ack?.key || null;
  const notice = await sendText(ownUserJid(), formatJadibotNotice(request));
  request.noticeKey = notice?.key || null;
}

export async function replaceActivePairing(requesterJid, mode) {
  const activePairing = jadibotPairings.get(requesterJid);
  if (!activePairing) return;
  if (mode !== 'code' || activePairing.request.mode === 'code') throw new UserInputError('QR/kode masih aktif. Cek chat atau tunggu sampai kedaluwarsa.');
  await failJadibotPairing(activePairing, null);
}

// The admin starts the login for someone else: no approval is needed and the QR/code is meant for the prospective worker.
export async function handleAdminJadibot(message, command, mode) {
  const requesterJid = ownUserJid();
  let phoneJid = null;
  if (mode === 'code') {
    const phoneInput = command.args.slice(1).join(' ').trim();
    if (!phoneInput) throw new UserInputError(`Format: ${cmd(',jadibot -kode <nomor calon worker>')}`);
    phoneJid = normalizePhoneToWhatsAppJid(phoneInput);
    if (isOwnerAccountJid(phoneJid)) throw new UserInputError('Nomor admin utama tidak bisa menjadi worker.');
    const existing = state.workerStore.findByPhone(phoneJid);
    if (existing && existing.status !== 'logged_out') throw new UserInputError(`Nomor +${existing.phone} sudah terhubung sebagai worker #${existing.id}.`);
  }
  await cleanupJadibotState();
  await replaceActivePairing(requesterJid, mode);
  await startJadibotPairing({ requesterJid, phoneJid, chatJid: message.key.remoteJid, messageKey: message.key, mode, name: '', byAdmin: true });
}

export async function resolveRequesterPhoneJid(message, actorJid) {
  const candidates = [actorJid, message.key?.participantAlt, message.key?.remoteJidAlt];
  for (const candidate of candidates) {
    if (candidate && candidate.endsWith('@s.whatsapp.net')) return jidNormalizedUser(candidate);
  }
  if (actorJid?.endsWith('@lid')) {
    try {
      const phoneJid = await state.sock?.signalRepository?.lidMapping?.getPNForLID(actorJid);
      if (phoneJid) return jidNormalizedUser(phoneJid);
    } catch (error) {
      await logger.warn('LID lookup failed', { jid: actorJid, error: error.message });
    }
  }
  return null;
}

export function formatJadibotNotice(request) {
  const phone = request.phoneJid
    ? `+${displayPhoneFromJid(request.phoneJid)} (wa.me/${displayPhoneFromJid(request.phoneJid)})`
    : `nomor tidak terbaca (${request.requesterJid})`;
  const chat = request.chatJid.endsWith('@g.us')
    ? `grup ${state.chatDirectory.nameFor(request.chatJid) || request.chatJid}`
    : 'chat pribadi';
  return [
    `*Permintaan jadibot #${request.id}*`,
    `Dari: ${request.name || '-'} ${phone}`,
    `Chat: ${chat}`,
    `Mode: ${request.mode === 'code' ? 'kode tautan' : 'QR'}`,
    '',
    'Setujui: reply pesan ini dengan accept/yes/ya, atau react ✅/👍/❤️ di pesan ini atau di pesan ,jadibot user (balas ya/tolak di chat user juga bisa).',
    'Tolak: reply no/tolak, atau react ❌/👎/❎.',
    'Kedaluwarsa dalam 10 menit.'
  ].join('\n');
}

export function findJadibotRequestByRequester(requesterJid) {
  return [...jadibotRequests.values()].find((request) => sameActor(request.requesterJid, requesterJid)) || null;
}

export function findJadibotRequestByMessage(key) {
  if (!key?.id) return null;
  return [...jadibotRequests.values()].find((request) => [request.messageKey, request.noticeKey, request.ackKey].some((item) => item?.id === key.id)) || null;
}

export async function maybeHandleJadibotReaction(update) {
  if (!jadibotRequests.size || !update.reaction?.key?.fromMe) return false;
  const request = findJadibotRequestByMessage(update.key);
  const intent = reactionIntent(update.reaction.text);
  if (!request || !intent) {
    if (request || [...jadibotRequests.values()].some((item) => item.chatJid === update.key?.remoteJid)) {
      await logger.info('Jadibot reaction ignored', { jid: update.key?.remoteJid, id: update.key?.id, emoji: update.reaction.text, matched: Boolean(request) });
    }
    return false;
  }
  if (intent === 'confirm') await approveJadibotRequest(request);
  else await rejectJadibotRequest(request);
  return true;
}

export async function maybeHandleJadibotTextApproval(message, text) {
  if (!jadibotRequests.size) return false;
  const answer = String(text || '').trim().toLowerCase().replace(/[.!]+$/, '');
  const approve = JADIBOT_APPROVE_WORDS.includes(answer);
  const reject = JADIBOT_REJECT_WORDS.includes(answer);
  if (!approve && !reject) return false;

  const quoted = extractQuotedMessage(message);
  let request = quoted ? findJadibotRequestByMessage(quoted.key) : null;
  // Without a reply, a plain answer in the owner's own chat is accepted only when one request is waiting.
  if (!request && !quoted && isOwnerAccountJid(message.key.remoteJid) && jadibotRequests.size === 1) {
    request = [...jadibotRequests.values()][0];
  }
  // A plain answer typed by the admin in the chat the request came from, when only one is waiting there.
  if (!request && !quoted) {
    const here = [...jadibotRequests.values()].filter((item) => item.chatJid === message.key.remoteJid);
    if (here.length === 1) request = here[0];
  }
  if (!request) return false;
  if (approve) await approveJadibotRequest(request);
  else await rejectJadibotRequest(request);
  return true;
}

export async function approveJadibotRequest(request) {
  jadibotRequests.delete(request.id);
  jadibotApprovals.set(request.requesterJid, Date.now() + JADIBOT_REQUEST_TTL_MS);
  await sendText(ownUserJid(), `Permintaan jadibot #${request.id} disetujui.`);
  await startJadibotPairing(request);
}

export async function rejectJadibotRequest(request) {
  jadibotRequests.delete(request.id);
  jadibotCooldowns.set(request.requesterJid, Date.now() + JADIBOT_REQUEST_TTL_MS);
  await sendText(ownUserJid(), `Permintaan jadibot #${request.id} ditolak.`);
  await safeSendText(request.chatJid, 'Permintaan jadibot kamu ditolak admin.');
}

export async function cleanupJadibotState() {
  const now = Date.now();
  for (const request of [...jadibotRequests.values()]) {
    if (now - request.createdAt < JADIBOT_REQUEST_TTL_MS) continue;
    jadibotRequests.delete(request.id);
    await safeSendText(request.chatJid, 'Permintaan jadibot kedaluwarsa karena belum disetujui admin. Coba lagi nanti.');
  }
  for (const map of [jadibotApprovals, jadibotCooldowns]) {
    for (const [jid, until] of map) if (until <= now) map.delete(jid);
  }
}

export async function startJadibotPairing(request) {
  // The QR/code is shown in the chat where ,jadibot was typed (group or private), for the admin and users alike.
  const dmJid = request.chatJid;
  const pairing = {
    request,
    dmJid,
    authDir: path.join(WORKERS_PENDING_DIR, `${Date.now()}-${displayPhoneFromJid(request.requesterJid)}`),
    qrKey: null,
    codeSent: false,
    finished: false,
    loginWaits: 0,
    timer: null,
    connection: null
  };
  pairing.connection = new WorkerConnection({
    authDir: pairing.authDir,
    logger,
    label: `pairing-${displayPhoneFromJid(request.requesterJid)}`,
    handlers: {
      onQr: (qr, sock) => sendPairingQr(pairing, qr, sock),
      onOpen: (sock) => finishJadibotPairing(pairing, sock),
      onLoggedOut: () => failJadibotPairing(pairing, 'Login dibatalkan dari WhatsApp. Ketik ,jadibot untuk mencoba lagi.')
    }
  });
  jadibotPairings.set(request.requesterJid, pairing);
  const target = request.mode === 'code' ? 'Kode tautan' : 'QR';
  if (request.byAdmin) {
    await sendText(request.chatJid, botText(`${target} untuk calon worker muncul di chat ini sebentar lagi. Berlaku 60 detik.`));
  } else {
    await sendText(request.chatJid, `Disetujui admin! ${target} muncul di chat ini sebentar lagi.`);
  }
  pairing.timer = setTimeout(() => expireJadibotPairing(pairing).catch((error) => deps.handleFailure(error)), JADIBOT_QR_TTL_MS);
  await runAsOwner(() => pairing.connection.start());
}

export async function sendPairingQr(pairing, qr, sock) {
  if (pairing.finished) return;
  try {
    if (pairing.request.mode === 'code') {
      if (pairing.codeSent) return;
      pairing.codeSent = true;
      await sendPairingCode(pairing, sock);
    } else {
      await sendPairingImage(pairing, qr);
    }
  } catch (error) {
    await logger.error('Pairing delivery failed', { requester: pairing.request.requesterJid, dmJid: pairing.dmJid, mode: pairing.request.mode, error: error.message });
    await failJadibotPairing(pairing, 'Gagal mengirim QR/kode ke chat ini. Ketik ,jadibot lagi sebentar lagi.', pairing.request.chatJid);
    return;
  }
  // The countdown starts when the QR/code reaches the user, not when the connection is opened.
  if (!pairing.deliveredAt) {
    pairing.deliveredAt = Date.now();
    clearTimeout(pairing.timer);
    pairing.timer = setTimeout(() => expireJadibotPairing(pairing).catch((error) => deps.handleFailure(error)), JADIBOT_QR_TTL_MS);
    await logger.info('Pairing QR/code delivered', { requester: pairing.request.requesterJid, dmJid: pairing.dmJid, mode: pairing.request.mode });
  }
}

export async function sendPairingCode(pairing, sock) {
  const code = await sock.requestPairingCode(displayPhoneFromJid(pairing.request.phoneJid));
  const formattedCode = code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
  await sendText(pairing.dmJid, [
    'Kode tautan worker ada di pesan berikutnya. Salin kodenya (tekan lama pesan, lalu Salin).',
    'Buka WhatsApp > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon, lalu tempel kodenya.',
    'Berlaku 60 detik.'
  ].join('\n'));
  await sendText(pairing.dmJid, formattedCode);
}

export async function sendPairingImage(pairing, qr) {
  const image = await QRCode.toBuffer(qr, { type: 'png', width: 1024, margin: 4 });
  const sent = await sendBotMessage(pairing.dmJid, {
    image,
    mimetype: 'image/png',
    caption: [
      'Scan QR ini untuk menjadi worker.',
      'WhatsApp > Perangkat tertaut > Tautkan perangkat.',
      'QR harus discan dari HP/perangkat lain. Berlaku 60 detik.'
    ].join('\n')
  });
  if (pairing.qrKey) await sendBotMessage(pairing.dmJid, { delete: pairing.qrKey }).catch(() => {});
  pairing.qrKey = sent?.key || null;
  if (!pairing.hintSent) {
    pairing.hintSent = true;
    await sendText(pairing.dmJid, pairing.request.byAdmin
      ? 'Calon worker tidak bisa scan QR? Ketik *,jadibot -kode <nomor calon worker>*, lalu kirim kodenya ke calon worker untuk dimasukkan di WhatsApp > Perangkat tertaut > Tautkan dengan nomor telepon.'
      : 'Tidak bisa scan QR (misalnya hanya punya satu HP)? Bisa login pakai kode: ketik *,jadibot -kode*, nanti kodenya dikirim dan tinggal disalin untuk login.');
  }
}

export async function expireJadibotPairing(pairing) {
  if (pairing.finished) return;
  // The QR was scanned and WhatsApp is still finishing the login, so wait a little longer.
  if (pairing.connection.isRegistered() && pairing.loginWaits < JADIBOT_LOGIN_WAIT_LIMIT) {
    pairing.loginWaits += 1;
    pairing.timer = setTimeout(() => expireJadibotPairing(pairing).catch((error) => deps.handleFailure(error)), 15000);
    return;
  }
  await logger.warn('Pairing expired', { requester: pairing.request.requesterJid, mode: pairing.request.mode, delivered: Boolean(pairing.deliveredAt), registered: pairing.connection.isRegistered() });
  const byAdmin = Boolean(pairing.request.byAdmin);
  const hint = pairing.request.mode === 'qr' ? ` Jika QR tidak bisa discan, coba ,jadibot -kode${byAdmin ? ' <nomor>' : ''}.` : '';
  const approvalNote = byAdmin ? '' : ' (tanpa persetujuan ulang selama 10 menit)';
  await failJadibotPairing(pairing, `QR/kode kedaluwarsa. Ketik ,jadibot lagi untuk mendapatkan yang baru${approvalNote}.${hint}`, pairing.deliveredAt ? pairing.dmJid : pairing.request.chatJid);
}

export async function closePairing(pairing) {
  pairing.finished = true;
  clearTimeout(pairing.timer);
  jadibotPairings.delete(pairing.request.requesterJid);
  if (pairing.qrKey) await sendBotMessage(pairing.dmJid, { delete: pairing.qrKey }).catch(() => {});
}

export async function failJadibotPairing(pairing, text, noticeJid = pairing.dmJid) {
  if (pairing.finished) return;
  await closePairing(pairing);
  pairing.connection.stop();
  await fs.rm(pairing.authDir, { recursive: true, force: true });
  if (text) await safeSendText(noticeJid, text);
}

export async function rejectPairedAccount(pairing, text) {
  await pairing.connection.logout();
  await fs.rm(pairing.authDir, { recursive: true, force: true });
  await safeSendText(pairing.dmJid, text);
}

export async function finishJadibotPairing(pairing, sock) {
  if (pairing.finished) return;
  await closePairing(pairing);
  const phoneJid = jidNormalizedUser(sock.user.id);
  const lidJid = sock.user?.lid ? jidNormalizedUser(sock.user.lid) : null;
  const name = sock.user?.name || pairing.request.name || '';

  if (isOwnerAccountJid(phoneJid)) {
    await rejectPairedAccount(pairing, 'Nomor admin utama tidak bisa dipakai sebagai worker. Login dibatalkan.');
    return;
  }
  const existing = state.workerStore.findByPhone(phoneJid);
  if (existing && existing.status !== 'logged_out') {
    await rejectPairedAccount(pairing, `Nomor ini sudah terhubung sebagai worker #${existing.id}. Login baru dibatalkan.`);
    return;
  }

  pairing.connection.stop();
  // Give Baileys a moment to finish writing the login files before the folder is moved.
  await wait(1000);
  const requestedBy = pairing.request.phoneJid || pairing.request.requesterJid;
  const worker = existing
    ? await state.workerStore.restore(existing.id)
    : await state.workerStore.create({ phoneJid, lidJid, name, requestedBy });
  const authDir = state.workerStore.authDir(worker);
  await fs.rm(authDir, { recursive: true, force: true });
  await fs.mkdir(path.dirname(authDir), { recursive: true });
  await fs.rename(pairing.authDir, authDir);
  await state.workerStore.update(worker.id, { lidJid, name, requestedBy, approvedAt: new Date().toISOString() });
  await deps.startWorker(worker);

  const connectedText = `Worker #${worker.id} terhubung: ${name || '-'} (+${worker.phone}, ${waLink(worker)}).${existing ? ' Folder lama dipakai lagi.' : ''}`;
  if (pairing.request.byAdmin) {
    await safeSendText(pairing.dmJid, `${connectedText}\nUntuk berhenti, logout perangkat "My device" di WhatsApp worker > Perangkat tertaut.`);
    return;
  }
  await safeSendText(pairing.dmJid, [
    `Berhasil! Nomor kamu sekarang terhubung sebagai worker #${worker.id}.`,
    'Ketik ,help di chat "Pesan ke diri sendiri" untuk melihat command worker.',
    'Untuk berhenti, logout perangkat "My device" di WhatsApp > Perangkat tertaut.'
  ].join('\n'));
  await notifyOwner(connectedText);
}
