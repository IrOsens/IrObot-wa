import fs from 'node:fs/promises';
import sharp from 'sharp';
import { hasKeys, parseAiCommand } from '../aiCommand.js';
import { aiChatEnabled } from '../aiChat.js';
import { COMMAND_PREFIX } from '../config.js';
import { UserInputError } from '../errors.js';
import { logger } from '../logger.js';
import { downloadQuotedOrOwnMedia } from '../media.js';
import { sendBotMessage } from '../messaging.js';
import { formatConfig as formatOllamaConfig, splitMessage } from '../ollamaChat.js';
import { userErrorText } from '../reply.js';
import { aiChat, isSystemGroupJid, ollamaChat, state, workerScope } from '../runtime.js';

// ,ai (alias ,chat): ask the Ollama model, and the owner's Codex AFK auto-reply settings.

export function aiStatusText() {
  if (!aiChatEnabled()) {
    return userErrorText('Fitur AI belum diaktifkan di server (AI_CODEX_ENABLED belum di-set).');
  }
  const mode = aiChat.isEnabled() ? 'AKTIF — membalas DM otomatis saat kamu AFK' : 'nonaktif';
  const persona = aiChat.persona?.trim() ? 'tersimpan' : 'belum diatur';
  const lines = [
    `Mode AI: ${mode}.`,
    `Instruksi/persona: ${persona}.`
  ];
  if (aiChat.schedules?.length) {
    lines.push(`Jadwal otomatis: ${aiChat.schedules.map((s) => `${s.start}-${s.end}`).join(', ')} (jadwal yang menentukan on/off).`);
  } else {
    lines.push(`Ketik ${COMMAND_PREFIX}ai on / ${COMMAND_PREFIX}ai off untuk menyalakan/mematikan.`);
  }
  lines.push(`Persona: ${COMMAND_PREFIX}ai persona <teks>. Jadwal diatur di web UI.`);
  return lines.join('\n');
}

// Jaga indikator "mengetik…" tetap tampil selama menunggu jawaban model (bisa lama).
export async function withTypingIndicator(jid, fn) {
  let active = true;
  await state.sock.sendPresenceUpdate('composing', jid).catch(() => {});
  const keep = setInterval(() => {
    if (active) state.sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }, 8000);
  keep.unref?.();
  try {
    return await fn();
  } finally {
    active = false;
    clearInterval(keep);
    await state.sock.sendPresenceUpdate('paused', jid).catch(() => {});
  }
}

// Ambil gambar dari pesan ,chat atau pesan yang di-reply (gambar/stiker), untuk vision.
// Dinormalisasi jadi PNG base64 supaya model vision menerimanya.
export async function collectChatImages(message) {
  const media = await downloadQuotedOrOwnMedia(state.sock, message, 'ollama-chat').catch((error) => {
    logger.debug('chat image download failed', { error: error?.message });
    return null;
  });
  if (!media?.path) return [];
  const isImageLike = media.type === 'imageMessage' || media.type === 'stickerMessage'
    || /^image\//i.test(media.mimetype || '');
  if (!isImageLike) return [];
  try {
    const png = await sharp(media.path, { animated: false }).png().toBuffer();
    return [png.toString('base64')];
  } catch (error) {
    logger.debug('chat image convert failed', { error: error?.message });
    try {
      const raw = await fs.readFile(media.path);
      return [raw.toString('base64')];
    } catch {
      return [];
    }
  }
}

// ,ai (alias ,chat): one command for both AI features. Text (or a replied image) asks the Ollama
// model; flags change the owner's Codex AFK auto-reply or the Ollama settings. See src/aiCommand.js.
export async function handleAi(message, command, context) {
  const jid = message.key.remoteJid;
  const canConfigure = context.isOwner || context.isAdmin;
  const reply = (text) => sendBotMessage(jid, { text }, { quoted: message });
  const parsed = parseAiCommand(command.rawArgs);
  const images = parsed.legacy ? [] : await collectChatImages(message);
  const asking = Boolean(parsed.text || images.length);

  // -think / -nothink with a question only affect that one answer; alone they are a saved setting.
  const thinkOverride = parsed.chat.think ? true : parsed.chat.nothink ? false : undefined;
  const chatChanges = { ...parsed.chat };
  if (asking) { delete chatChanges.think; delete chatChanges.nothink; }

  const notes = [];
  if (hasKeys(parsed.afk)) {
    if (!canConfigure) throw new UserInputError('Hanya owner/admin yang bisa mengatur AI AFK.');
    if (workerScope.getStore()) throw new UserInputError('AI AFK hanya untuk akun utama.');
    if (!aiChatEnabled()) throw new UserInputError('AI AFK belum diaktifkan di server (AI_CODEX_ENABLED belum di-set).');
    notes.push(...await applyAfkChanges(jid, parsed.afk, context));
  }
  if (hasKeys(chatChanges)) {
    if (!canConfigure) throw new UserInputError('Hanya owner/admin yang bisa mengubah pengaturan model AI.');
    const changes = await ollamaChat.setConfig(chatChanges);
    notes.push(...(changes.length ? changes : ['(pengaturan model tidak berubah)']));
  }

  if (!asking) {
    if (notes.length) await reply(`✅ AI diperbarui:\n${notes.map((note) => `• ${note}`).join('\n')}`);
    else if (parsed.status) await reply(aiFullStatusText(canConfigure));
    else await reply(aiUsageText(canConfigure));
    return;
  }

  // While asking is switched off, owner/admin may still ask; everyone else is ignored silently.
  if (!ollamaChat.isEnabled() && !canConfigure) return;
  await askAiModel(message, { text: parsed.text, images, think: thinkOverride });
}

export async function applyAfkChanges(jid, afk, context) {
  const notes = [];
  if (afk.enabled !== undefined) {
    await aiChat.setEnabled(afk.enabled);
    await logger.info('AI mode toggled', { enabled: afk.enabled, actor: context.actorJid }).catch(() => {});
    notes.push(afk.enabled ? 'AFK: AKTIF — DM dibalas otomatis menggantikanmu.' : 'AFK: nonaktif.');
  }
  if (afk.dm !== undefined) { await aiChat.setDmEnabled(afk.dm); notes.push(`AFK balas DM: ${afk.dm ? 'on' : 'off'}.`); }
  if (afk.sticker !== undefined) { await aiChat.setStickerReplies(afk.sticker); notes.push(`AFK balas stiker: ${afk.sticker ? 'on' : 'off'}.`); }
  if (afk.groupMode !== undefined) { await aiChat.setGroupMode(afk.groupMode); notes.push(`AFK mode grup: ${afk.groupMode}.`); }
  if (afk.group !== undefined) notes.push(await applyAfkGroup(jid, afk.group));
  if (afk.persona !== undefined) {
    await aiChat.setPersona(afk.persona);
    notes.push(afk.persona ? `Persona disimpan (${Array.from(afk.persona).length} karakter).` : 'Persona dihapus, kembali ke gaya default.');
  }
  if (afk.showPersona) {
    const current = aiChat.persona?.trim() || '(belum diatur)';
    notes.push(`Persona saat ini:\n${current}\nUbah: ${COMMAND_PREFIX}ai -persona "<teks>" · hapus: ${COMMAND_PREFIX}ai -persona clear`);
  }
  return notes;
}

// on/off for this group; null only reports the current state.
export async function applyAfkGroup(jid, enabled) {
  if (!jid.endsWith('@g.us')) throw new UserInputError(`Jalankan ${COMMAND_PREFIX}ai -group on di dalam grup yang ingin diaktifkan.`);
  if (isSystemGroupJid(jid)) throw new UserInputError('Grup ini terkonfigurasi sebagai tujuan sistem, tidak bisa diikutkan AI.');
  const store = state.important?.store;
  if (enabled === null) {
    const on = Boolean((await store?.chat?.('me', jid))?.aiReply);
    return `AFK di grup ini: ${on ? 'AKTIF' : 'nonaktif'}. Ubah: ${COMMAND_PREFIX}ai -group on|off`;
  }
  await store?.updateChat?.('me', jid, { aiReply: enabled ? true : undefined, isGroup: true, lastTs: Date.now() });
  const extra = enabled && aiChat.groupMode === 'mention' ? ' (hanya saat di-tag)' : '';
  return enabled ? `AFK diaktifkan di grup ini${extra}. Aktif selama AFK nyala.` : 'AFK dimatikan di grup ini.';
}

export function aiUsageText(canConfigure) {
  const lines = [
    `🤖 *${COMMAND_PREFIX}ai <teks>* — tanya model AI (Ollama di PC utama). Alias: ${COMMAND_PREFIX}chat.`,
    `Reply gambar/stiker + ${COMMAND_PREFIX}ai untuk vision. Tiap pertanyaan berdiri sendiri.`,
    '-think / -nothink: nyalakan/matikan "mikir" untuk pertanyaan itu.'
  ];
  if (canConfigure) {
    lines.push(
      '',
      '*AFK (balas otomatis menggantikanmu, akun utama):*',
      '-afk on|off · -dm on|off · -sticker on|off · -groupmode off|mention|active',
      '-group on|off (di dalam grup) · -persona "<teks>" | clear',
      '',
      '*Model:* -on/-off (izin tanya publik) · -model · -ip · -role · -num · -temp · -think/-nothink · -opt "k=v;k=v" · -reset',
      `-status untuk lihat semua. Sintaks lama (${COMMAND_PREFIX}ai on, ${COMMAND_PREFIX}ai persona …) tetap jalan.`
    );
  }
  return lines.join('\n');
}

export function aiFullStatusText(canConfigure) {
  const parts = [];
  if (canConfigure) parts.push(aiStatusText());
  parts.push(formatOllamaConfig(ollamaChat.config));
  return parts.join('\n\n');
}

export async function askAiModel(message, { text, images, think }) {
  const jid = message.key.remoteJid;
  // Shares the AFK persona so both features answer in the same style.
  const persona = aiChat.persona?.trim() || '';
  const sendAnswer = async (answer) => {
    // Long answers are split into ordered parts so WhatsApp doesn't cut them off.
    const parts = splitMessage(answer);
    for (let i = 0; i < parts.length; i++) {
      await sendBotMessage(jid, { text: parts[i] }, i === 0 ? { quoted: message } : {});
    }
  };

  try {
    const answer = await withTypingIndicator(jid, () => ollamaChat.ask({ text, images, persona, think }));
    await sendAnswer(answer);
  } catch (error) {
    // The PC running Ollama is often off. If the Codex model is available and there is text,
    // answer with it instead so the question still gets a reply.
    if (aiChatEnabled() && text.trim()) {
      try {
        const prompt = images.length
          ? `${text}\n\n(Catatan: ada gambar/stiker dilampirkan, tapi model cadangan ini belum bisa melihat gambar — jawab dari teksnya saja.)`
          : text;
        const answer = await withTypingIndicator(jid, () => aiChat.ask(prompt, null, { persona }));
        await sendAnswer(answer);
        return;
      } catch (fallbackError) {
        await logger.warn('Chat fallback ke ChatGPT gagal', { error: fallbackError?.message }).catch(() => {});
      }
    }
    await sendBotMessage(jid, { text: `⚠️ ${error?.message || 'Gagal menghubungi model.'}` }, { quoted: message });
  }
}
