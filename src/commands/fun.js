import { NSFW_GENRES, SFW_GENRES } from '../animeGenres.js';
import { randomAnime, resolveGenre } from '../animeMedia.js';
import { sameActor } from '../chatDirectory.js';
import { readCommandFlags } from '../commandFlags.js';
import { currentProgress } from '../commandProgress.js';
import { COMMAND_PREFIX } from '../config.js';
import { UserInputError } from '../errors.js';
import { randomJoke } from '../jokes.js';
import { cleanupFiles, saveBufferToTemp } from '../media.js';
import { sendBotMessage, sendText } from '../messaging.js';
import { gifToMp4 } from '../remoteMedia.js';
import { cmd } from '../reply.js';
import { ownerState, state, workerScope } from '../runtime.js';
import { isWebSynthetic } from '../webCompose.js';

// ,waifu (with a shortcut per genre: ,hug, ,pat, ...) and ,jokes.

// The owner and bot admins can always use NSFW; for everyone else it is off until one of them turns
// it on in a chat. A group is one chat for every bot; a DM belongs to the bot account it is with.
function nsfwKeys({ remoteJid, remoteJidAlt }) {
  if (remoteJid.endsWith('@g.us')) return [remoteJid];
  const account = workerScope.getStore()?.workerId ?? 'me';
  return [remoteJid, remoteJidAlt].filter(Boolean).map((jid) => `${account}|${jid}`);
}

// The Web UI is the owner's, whichever account it types from; a worker's own operator is not the owner.
function isNsfwAdmin(message, context) {
  if (isWebSynthetic(message) || (context.isOwner && !workerScope.getStore())) return true;
  const owner = [ownerState.sock?.user?.id, ownerState.sock?.user?.lid].filter(Boolean);
  return Boolean(ownerState.commandAccess?.isAdmin(context.actorJid)) || owner.some((jid) => sameActor(jid, context.actorJid));
}

// The one gate every NSFW path goes through.
function assertNsfwAllowed(message, context) {
  if (isNsfwAdmin(message, context) || ownerState.commandAccess?.isNsfwOpen(nsfwKeys(message.key))) return;
  throw new UserInputError('NSFW mati di chat ini. Owner atau admin bot bisa membukanya dengan ,waifu nsfw on.');
}

// A random picture/GIF as a downloaded file, the way ,s takes its source media. The caller removes it.
export async function downloadAnime(message, context, { genre, nsfw = false }) {
  if (nsfw) assertNsfwAllowed(message, context);
  const media = await randomAnime({ genre, nsfw, scope: message.key.remoteJid });
  return saveBufferToTemp(media.buffer, 'anime', media.mimetype === 'image/gif' ? '.gif' : '.png');
}

export async function handleWaifu(message, command, context) {
  const jid = message.key.remoteJid;
  const { flags, positional } = readCommandFlags(command.rawArgs, { values: ['genre'], switches: ['nsfw', 'list'], strict: true });
  const words = positional.map(({ value }) => value.toLowerCase());
  if (flags.list) {
    await sendText(jid, [
      '🌸 *Genre ,waifu*', '', [...SFW_GENRES].join(', '), '',
      `*NSFW* (${cmd(`${COMMAND_PREFIX}waifu -nsfw -genre <genre>`)})`, [...NSFW_GENRES].join(', ')
    ].join('\n'));
    return;
  }
  if (!command.genre && words[0] === 'nsfw') {
    if (!['on', 'off'].includes(words[1])) throw new UserInputError('Format: ,waifu nsfw on|off');
    if (!isNsfwAdmin(message, context)) throw new UserInputError('Hanya owner atau admin bot yang bisa mengatur NSFW.');
    await ownerState.commandAccess.setNsfw(nsfwKeys(message.key), words[1] === 'on');
    await sendText(jid, `🔞 NSFW di chat ini: ${words[1] === 'on' ? 'aktif untuk semua' : 'mati, kecuali untuk owner dan admin bot'}.`);
    return;
  }
  // ,hug @someone: text after a shortcut is for the people in the chat, not a genre.
  const genre = flags.genre ?? command.genre ?? words[0];
  const nsfw = Boolean(flags.nsfw);
  resolveGenre(genre, { nsfw });
  let media;
  try {
    media = await downloadAnime(message, context, { genre, nsfw });
    currentProgress().update(50);
    const content = media.mimetype === 'image/gif'
      ? { video: await gifToMp4(media.path, state.tools), mimetype: 'video/mp4', gifPlayback: true }
      : { image: { url: media.path }, mimetype: media.mimetype };
    await sendBotMessage(jid, content, { quoted: message });
  } finally {
    await cleanupFiles([media?.path]);
  }
}

export async function handleJokes(message, command) {
  const jid = message.key.remoteJid;
  const word = (command.args[0] || '').toLowerCase();
  if (word && !['today', 'hariini'].includes(word)) throw new UserInputError('Format: ,jokes atau ,jokes today');
  const joke = await randomJoke({ today: Boolean(word), scope: jid });
  await sendBotMessage(jid, { image: joke.buffer, mimetype: joke.mimetype }, { quoted: message });
}
