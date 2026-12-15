// Web UI composer: the admin types into the Web UI and it goes out from the chosen account
// (main account 'me' or a worker). Plain text/media is sent for real. A command is NOT sent:
// it runs as if typed on the phone, in "silent" mode, where only the command's result reaches
// WhatsApp and the bot's own chatter (progress, instructions, errors) stays in the Web UI log.

export const WEB_SYNTHETIC_PREFIX = 'WEBCMD';
export const WEB_UPLOAD_MAX_BYTES = 64 * 1024 * 1024;

// Commands whose result is the text itself (an answer), so their text replies are let through.
export const TEXT_RESULT_COMMANDS = new Set(['ai', 'chat', 'kbbi']);
// Sessions (activeSessionType names) whose next message is bot input, not chat content.
export const WEB_SESSION_INPUT = new Set(['stimpa', 'QR', 'video', 'PDF', 'restore']);
// Instruction media (e.g. the stimpa canvas) is shown in the Web UI log instead; past this it is dropped.
export const WEB_PROMPT_MEDIA_MAX_BYTES = 8 * 1024 * 1024;

const RESULT_KEYS = ['image', 'video', 'audio', 'sticker', 'document', 'location', 'contacts', 'poll', 'event', 'forward'];
const ERROR_LEAD = /^\s*(?:⚠️|❌|⛔|🚫)/u;

export function isWebSynthetic(message) {
  return Boolean(message?.webCompose) || String(message?.key?.id || '').startsWith(WEB_SYNTHETIC_PREFIX);
}

export function newSyntheticId() {
  return `${WEB_SYNTHETIC_PREFIX}${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

export function outgoingText(content) {
  return String(content?.text ?? content?.caption ?? '').trim();
}

// 'send' for a result, 'hold' for bot chatter. ctx: { syntheticId, heldIds:Set, textResults }.
export function webOutputPolicy(content, ctx = {}) {
  if (!content || typeof content !== 'object') return 'hold';
  const targetId = (content.react?.key || content.edit || content.delete)?.id;
  const ownTarget = targetId && (targetId === ctx.syntheticId || ctx.heldIds?.has(targetId));
  if (content.react) return 'hold';
  if (content.edit) return 'hold';
  if (content.delete) return ownTarget ? 'hold' : 'send';
  if (RESULT_KEYS.some((key) => content[key] !== undefined && content[key] !== null)) return 'send';
  if (typeof content.text === 'string') {
    return ctx.textResults && !ERROR_LEAD.test(content.text) ? 'send' : 'hold';
  }
  return 'hold';
}

export function looksLikeError(text) {
  return ERROR_LEAD.test(String(text || ''));
}

// A result must not quote the synthetic command (it never existed in WhatsApp): quote the message
// the admin replied to in the Web UI instead, or nothing.
export function rewriteQuotedOption(options = {}, ctx = {}) {
  const quotedId = options?.quoted?.key?.id;
  if (!quotedId || (quotedId !== ctx.syntheticId && !ctx.heldIds?.has(quotedId))) return options;
  const { quoted, ...rest } = options;
  return ctx.quotedTarget ? { ...rest, quoted: ctx.quotedTarget } : rest;
}

const KIND_TO_TYPE = {
  image: 'imageMessage',
  video: 'videoMessage',
  gif: 'videoMessage',
  audio: 'audioMessage',
  voice: 'audioMessage',
  sticker: 'stickerMessage',
  document: 'documentMessage'
};

// Message content for a stored Web UI event, close enough to the original for the bot's handlers:
// media nodes carry `webMediaRef` (bytes served from the archive) instead of WhatsApp keys.
export function protoFromEvent(event, { mediaRef = null, audioRef = null } = {}) {
  const type = KIND_TO_TYPE[event?.kind];
  const text = String(event?.text || '');
  if (!type || !event.media) return text ? { conversation: text } : { conversation: '' };
  const media = event.media;
  const node = { mimetype: media.mimetype || defaultMime(event.kind) };
  if (mediaRef) node.webMediaRef = mediaRef;
  if (media.fileName) node.fileName = media.fileName;
  if (media.seconds) node.seconds = media.seconds;
  if (media.width) node.width = media.width;
  if (media.height) node.height = media.height;
  if (event.kind === 'gif') node.gifPlayback = true;
  if (event.kind === 'voice') node.ptt = true;
  if (event.kind === 'sticker') {
    if (media.animated) node.isAnimated = true;
    if (audioRef) {
      // stickerAudioOf() only needs a key + path to treat the sticker as a sound sticker.
      node.soundAudio = {
        mimetype: 'audio/ogg; codecs=opus', webMediaRef: audioRef, mediaKey: Buffer.from('web'), directPath: 'web',
        seconds: media.soundSeconds || undefined
      };
    }
  }
  if (text && ['imageMessage', 'videoMessage', 'documentMessage'].includes(type)) node.caption = text;
  return { [type]: node };
}

function defaultMime(kind) {
  return {
    image: 'image/jpeg', video: 'video/mp4', gif: 'video/mp4', audio: 'audio/mpeg',
    voice: 'audio/ogg; codecs=opus', sticker: 'image/webp', document: 'application/octet-stream'
  }[kind] || 'application/octet-stream';
}

// WhatsApp key of a stored event, as Baileys wants it for `quoted`.
export function keyFromEvent(event, chatJid, ownJid = '') {
  const group = String(chatJid).endsWith('@g.us');
  const participant = group ? (event.fromMe ? ownJid || undefined : event.sender) : undefined;
  return { remoteJid: chatJid, id: event.id, fromMe: Boolean(event.fromMe), ...(participant ? { participant } : {}) };
}

// The command as if typed on the phone: text (or a captioned upload) with an optional reply.
export function buildSyntheticMessage({ chatJid, text, id = newSyntheticId(), quoted = null, upload = null, now = Date.now() }) {
  const contextInfo = quoted
    ? { stanzaId: quoted.key.id, participant: quoted.key.participant || (quoted.key.fromMe ? undefined : quoted.key.remoteJid), quotedMessage: quoted.message }
    : undefined;
  let message;
  if (upload) {
    const node = { ...upload.node, caption: text || undefined, contextInfo };
    message = { [upload.type]: node };
  } else {
    message = { extendedTextMessage: { text, contextInfo } };
  }
  return {
    key: { remoteJid: chatJid, fromMe: true, id },
    messageTimestamp: Math.floor(now / 1000),
    message,
    webCompose: true
  };
}

// Sendable content for a file uploaded from the Web UI.
export function contentForUpload({ buffer, mimetype = '', fileName = '', caption = '' }) {
  const mime = String(mimetype || '').toLowerCase();
  const withCaption = (value) => (caption ? { ...value, caption } : value);
  if (mime === 'image/webp') return { sticker: buffer, mimetype: 'image/webp' };
  if (mime.startsWith('image/') && mime !== 'image/svg+xml') return withCaption({ image: buffer, mimetype: mime });
  if (mime.startsWith('video/')) return withCaption({ video: buffer, mimetype: mime });
  if (mime.startsWith('audio/')) return { audio: buffer, mimetype: mime, ptt: /ogg|opus/.test(mime) };
  return withCaption({ document: buffer, mimetype: mime || 'application/octet-stream', fileName: fileName || 'file' });
}

// Same upload as a message node, for a captioned command (e.g. an image with caption ",s").
export function uploadNode({ mimetype = '', fileName = '' }, mediaRef) {
  const mime = String(mimetype || '').toLowerCase() || 'application/octet-stream';
  const node = { mimetype: mime, webMediaRef: mediaRef };
  if (mime === 'image/webp') return { type: 'stickerMessage', node };
  if (mime.startsWith('image/')) return { type: 'imageMessage', node };
  if (mime.startsWith('video/')) return { type: 'videoMessage', node };
  if (mime.startsWith('audio/')) return { type: 'audioMessage', node };
  return { type: 'documentMessage', node: { ...node, fileName: fileName || 'file' } };
}
