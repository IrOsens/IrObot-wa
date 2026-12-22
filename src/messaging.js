import { generateMessageIDV2 } from 'baileys';
import { logger } from './logger.js';
import { mediaNode } from './media.js';
import { ownUserJid, state, webContext, workerScope } from './runtime.js';
import { stickerBufferSeconds } from './sticker.js';
import { sendSoundSticker, trimStickerAudio } from './soundSticker.js';
import { WEB_PROMPT_MEDIA_MAX_BYTES, looksLikeError, outgoingText, rewriteQuotedOption, webOutputPolicy } from './webCompose.js';

// Every message the bot sends goes through sendBotMessage: it adds the admin header in worker
// admin sessions, remembers the id so the echo isn't handled as a command, and in Web UI silent
// mode keeps bot chatter out of WhatsApp (see src/webCompose.js).

export async function sendText(jid, text) {
  return sendBotMessage(jid, { text });
}

export async function editText(jid, messageKey, text) {
  if (!messageKey) return sendText(jid, text);
  return sendBotMessage(jid, { text, edit: messageKey });
}

export function withAdminHeader(content) {
  const header = workerScope.getStore()?.adminHeader;
  if (!header || content.react || content.delete) return content;
  if (typeof content.text === 'string') return { ...content, text: `${header}\n${content.text}` };
  if (typeof content.caption === 'string' && content.caption) return { ...content, caption: `${header}\n${content.caption}` };
  if (content.image || content.video || content.document) return { ...content, caption: header };
  return content;
}

// webPrompt: media that is part of the bot's instructions (the stimpa canvas) rather than a result;
// from the Web UI it goes to the log there, not to the chat.
export async function sendBotMessage(jid, content, { plain = false, webPrompt = false, ...options } = {}) {
  const web = webContext.getStore();
  if (web) {
    if (webPrompt || webOutputPolicy(content, web) === 'hold') return holdWebOutput(web, jid, content);
    options = rewriteQuotedOption(options, web);
  }
  const messageId = options.messageId || generateMessageIDV2(ownUserJid());
  rememberOwnOutput({ key: { id: messageId } });
  const sent = await state.sock.sendMessage(jid, plain ? content : withAdminHeader(content), { ...options, messageId });
  rememberOwnOutput(sent);
  if (web && sent?.key?.id) web.sent.push(sent.key.id);
  return sent;
}

// Bot chatter during a Web UI command goes to the Web UI log instead of WhatsApp. The fake key
// lets handlers keep editing/reacting to "their" progress message without anything being sent.
export function holdWebOutput(web, jid, content) {
  const id = `WEBHELD${web.heldIds.size + 1}${Date.now().toString(36).toUpperCase()}`;
  web.heldIds.add(id);
  const text = outgoingText(content);
  if (text) {
    web.log.push(text);
    if (looksLikeError(text)) web.errors.push(text);
  }
  const image = content?.image;
  if (Buffer.isBuffer(image) && image.length <= WEB_PROMPT_MEDIA_MAX_BYTES && web.media) {
    web.media.push({ mimetype: content.mimetype || 'image/png', data: image.toString('base64'), caption: text || '' });
  }
  return { key: { remoteJid: jid, fromMe: true, id }, message: { conversation: text }, held: true };
}

// Sends a sticker; with audio it becomes a WhatsApp sound sticker. strict=false falls back to a silent sticker.
export async function sendStickerResult(jid, sticker, { isAnimated = false, audio = null, strict = false, quoted = undefined } = {}) {
  const silent = () => sendBotMessage(jid, { sticker, mimetype: 'image/webp', isAnimated: isAnimated || undefined }, quoted ? { quoted } : {});
  if (!audio?.path) return silent();
  // Sync the sound to the animation: trim the audio to the sticker's real frame length so it stops
  // on the last frame instead of playing on past a frozen (or looping) picture. A still sticker has
  // no frame length, so its audio plays in full.
  if (isAnimated) {
    const visualSeconds = await stickerBufferSeconds(sticker).catch(() => null);
    if (visualSeconds) await trimStickerAudio(state.tools, audio, visualSeconds).catch(async (error) => {
      await logger.warn('Sound sticker audio trim failed; sending untrimmed', { error: error?.message });
    });
  }
  const messageId = generateMessageIDV2(ownUserJid());
  rememberOwnOutput({ key: { id: messageId } });
  try {
    const sent = await sendSoundSticker(state.sock, jid, sticker, audio, { isAnimated, messageId, quoted });
    rememberSoundSticker(sent);
    if (sent?.key?.id) webContext.getStore()?.sent.push(sent.key.id);
    // relayMessage (unlike sendMessage) emits no upsert for our own message, so the Important log
    // never saw sound stickers. Emit it the way Baileys does for sendMessage; the id is already in
    // ignoredOwnMessageIds, so no handler treats it as a command.
    emitOwnUpsert(sent);
    return sent;
  } catch (error) {
    if (strict) throw error;
    await logger.warn('Sound sticker send failed; sending without audio', { jid, error: error?.message });
    return silent();
  }
}

export function emitOwnUpsert(message, sock = state.sock) {
  if (!message?.key?.id || typeof sock?.ev?.emit !== 'function') return;
  try {
    sock.ev.emit('messages.upsert', { type: 'append', messages: [message] });
  } catch (error) {
    logger.warn('Own upsert emit failed', { error: error?.message }).catch?.(() => {});
  }
}

export function rememberSoundSticker(message) {
  const found = mediaNode(message);
  if (found?.type === 'stickerMessage') state.soundStickerCache?.remember(message, found.node);
}

export function rememberOwnOutput(message) {
  const id = message?.key?.id;
  if (!id) return;
  state.ignoredOwnMessageIds.add(id);
  setTimeout(() => state.ignoredOwnMessageIds.delete(id), 5 * 60 * 1000).unref?.();
}

export function botSender() {
  return {
    sendMessage: (jid, content, options) => sendBotMessage(jid, content, options),
    sendSoundSticker: (jid, sticker, audio, options = {}) => sendStickerResult(jid, sticker, { ...options, audio })
  };
}

export function isIgnoredOwnOutput(message) {
  const id = message?.key?.id;
  if (!id || !state.ignoredOwnMessageIds.has(id)) return false;
  return true;
}
