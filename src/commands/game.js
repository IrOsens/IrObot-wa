import { jidNormalizedUser } from 'baileys';
import { readCommandFlags } from '../commandFlags.js';
import { COMMAND_PREFIX } from '../config.js';
import { sameActor } from '../chatDirectory.js';
import { UserInputError } from '../errors.js';
import { formatKbbi, kbbiLink, loadWords, lookupKbbi, parseKbbiQuery } from '../kbbi.js';
import { logger } from '../logger.js';
import { sendBotMessage, sendText } from '../messaging.js';
import { reactionIntent } from '../reactionActions.js';
import { cmd, userErrorText } from '../reply.js';
import { ownerState, ownUserJid, runAsOwner, state, workerScope } from '../runtime.js';
import { getMessageText, parseCommand } from '../text.js';
import { isWebSynthetic } from '../webCompose.js';
import { MAX_PLAYERS, MIN_PLAYERS, MODES, START_LIVES, WordGame, WordIndex, answerWord } from '../wordGame.js';

// ,game kata (sambung kata) and ,kbbi. One game per chat, in groups and DMs. The bot that opened the
// lobby is its host: only that account reads answers and reactions, every other bot stays silent.

export const GAME_TIMING = { lobbyMs: 10 * 60 * 1000, holdPollMs: 5000, holdMaxMs: 2 * 60 * 1000, secondMs: 1000 };
export const gameWords = { load: loadWords };

const sessions = new Set();
const claimed = new WeakMap(); // message -> promise of its handling, so the fast path and the queue don't both run it
const WRONG_REACTIONS = { prefix: '🔤', used: '🔁', unknown: '❌' };
const HOW_TO = [
  `▸ ${cmd(`${COMMAND_PREFIX}game kata -easy|-normal|-hard`)} buka lobi`,
  `▸ ${cmd(`${COMMAND_PREFIX}game join`)} ikut · ${cmd(`${COMMAND_PREFIX}game keluar`)} keluar`,
  `▸ ${cmd(`${COMMAND_PREFIX}game ready`)} mulai · ${cmd(`${COMMAND_PREFIX}game stop`)} hentikan`
].join('\n');

const currentHostId = () => workerScope.getStore()?.workerId ?? 'me';

function currentHost() {
  const scope = workerScope.getStore();
  const run = scope ? (fn) => workerScope.run(scope, fn) : runAsOwner;
  return { id: currentHostId(), run, connected: () => run(() => Boolean(state.connected && state.sock)) };
}

const normalized = (jids) => [...new Set(jids.filter(Boolean).map((jid) => jidNormalizedUser(jid)))];
const ownJids = () => normalized([ownUserJid(), state.sock?.user?.lid]);
const isGroup = (jid) => Boolean(jid?.endsWith('@g.us'));

// Every address WhatsApp gave for the sender: a chat may use the phone number, the LID, or both.
function keyJids(key) {
  if (key?.fromMe) return isGroup(key.remoteJid) ? normalized([key.participant, key.participantAlt, ...ownJids()]) : ownJids();
  return normalized(isGroup(key?.remoteJid) ? [key.participant, key.participantAlt] : [key?.remoteJid, key?.remoteJidAlt]);
}

const sharesJid = (left, right) => left.some((a) => right.some((b) => sameActor(a, b)));

// Where a message was sent. A group is the same jid for every bot; a DM is named after the other side,
// so it is identified by both ends. That way a DM between two bot accounts is one chat, while the DMs
// two accounts have with the same person stay apart.
function chatOf(key) {
  if (isGroup(key?.remoteJid)) return { group: key.remoteJid };
  return { ends: [ownJids(), normalized([key?.remoteJid, key?.remoteJidAlt])] };
}

function sameChat(a, b) {
  if (a.group || b.group) return a.group === b.group;
  const [[ownA, peerA], [ownB, peerB]] = [a.ends, b.ends];
  return (sharesJid(ownA, ownB) && sharesJid(peerA, peerB)) || (sharesJid(ownA, peerB) && sharesJid(peerA, ownB));
}

function findSession(key) {
  if (!sessions.size || !key?.remoteJid) return null;
  const chat = chatOf(key);
  return [...sessions].find((session) => sameChat(session.chat, chat)) || null;
}

export function hasGame(message) { return Boolean(findSession(message?.key)); }

const findPlayer = (session, jids) => session.game.players.find((player) => sharesJid(player.jids, jids));
const tag = (player) => player.name || `@${player.jids[0].split('@')[0]}`;
const hearts = (player) => '❤️'.repeat(Math.max(0, player.lives)) + '🖤'.repeat(START_LIVES - Math.max(0, player.lives));

function isGlobalController(jids) {
  const owner = [ownerState.sock?.user?.id, ownerState.sock?.user?.lid].filter(Boolean).map((jid) => jidNormalizedUser(jid));
  return sharesJid(owner, jids) || jids.some((jid) => ownerState.commandAccess?.isAdmin(jid));
}

function isImportantOperator(jids) {
  return (ownerState.workerStore?.activeWorkers() || [])
    .some((worker) => worker.service === 'important' && sharesJid([worker.phoneJid, worker.lidJid].filter(Boolean), jids));
}

const canStop = (session, jids, fromHost) => fromHost || sharesJid(session.organizer, jids) || isGlobalController(jids);
const canStart = (session, jids, fromHost) => canStop(session, jids, fromHost) || isImportantOperator(jids);

// Output of one game goes out in order, from the host's account, whoever triggered it.
function enqueue(session, fn) {
  session.queue = session.queue.then(() => session.host.run(fn)).catch(async (error) => {
    if (error instanceof UserInputError) await session.host.run(() => sendText(session.jid, userErrorText(error.message))).catch(() => {});
    else await logger.error('Word game failed', { jid: session.jid, error: error.message });
  });
  return session.queue;
}

const mentionsOf = (players) => [...new Set(players.filter((player) => player && !player.name).map((player) => player.jids[0]))];

// Groups mention players. A DM does not render mentions, so players there are called by name.
function makePlayer(session, key, pushName = '') {
  const jids = keyJids(key);
  if (session.chat.group) return { jids };
  const phone = jids.find((jid) => jid.endsWith('@s.whatsapp.net'));
  const known = key.fromMe ? state.sock?.user?.name : pushName || jids.map((jid) => state.chatDirectory?.nameFor?.(jid)).find(Boolean);
  return { jids, name: dmName(known || (phone ? `+${phone.split('@')[0]}` : 'Pemain')), named: Boolean(known) };
}
const dmName = (name) => `*${String(name).replace(/[*\n]/g, ' ').trim() || 'Pemain'}*`;

// A reaction carries no name, so a DM player who joined with one may only be known by number until
// their first message.
function learnPlayerName(session, message) {
  if (session.chat.group || message.key.fromMe || !message.pushName) return;
  const player = findPlayer(session, keyJids(message.key));
  if (player && !player.named) Object.assign(player, { name: dmName(message.pushName), named: true });
}
const say = (session, text, players = []) => sendBotMessage(session.jid, { text, mentions: mentionsOf(players) });
const react = (session, key, emoji) => enqueue(session, () => sendBotMessage(session.jid, { react: { text: emoji, key } }));

function setClock(session, ms, fn) {
  clearTimeout(session.clock);
  session.clock = setTimeout(fn, ms);
  session.clock.unref?.();
}

function closeSession(session) {
  clearTimeout(session.clock);
  session.closed = true;
  sessions.delete(session);
}

// --- Lobby ---

function lobbyText(session) {
  const { game } = session;
  return [
    '=== *SAMBUNG KATA* ===',
    `Mode: *${MODES[game.mode].label}* · ${START_LIVES} nyawa`,
    '',
    `👥 *Pemain (${game.players.length}/${MAX_PLAYERS})*`,
    ...(game.players.length ? game.players.map((player, index) => `${index + 1}. ${tag(player)}`) : ['_Belum ada pemain_']),
    '',
    `Ikut: react ✅/👍/❤️ atau ${cmd(`${COMMAND_PREFIX}game join`)}`,
    `Keluar: react ❌/👎/❎ atau ${cmd(`${COMMAND_PREFIX}game keluar`)}`,
    `Mulai: ${cmd(`${COMMAND_PREFIX}game ready`)} · Batal: ${cmd(`${COMMAND_PREFIX}game stop`)}`
  ].join('\n');
}

// Several joins in a row become one edit.
function refreshLobby(session) {
  if (session.lobbyDirty) return session.queue;
  session.lobbyDirty = true;
  return enqueue(session, async () => {
    session.lobbyDirty = false;
    if (session.closed || session.game.phase !== 'lobby') return;
    await sendBotMessage(session.jid, { text: lobbyText(session), edit: session.lobbyKey, mentions: mentionsOf(session.game.players) });
  });
}

async function openLobby(message, command) {
  const jid = message.key.remoteJid;
  const { flags, rest } = readCommandFlags(command.rawArgs, { switches: Object.keys(MODES), strict: true });
  const modes = Object.keys(flags);
  if (modes.length > 1 || rest.toLowerCase() !== 'kata') throw new UserInputError('Format: ,game kata [-easy|-normal|-hard]. Pilih satu mode saja.');
  const game = new WordGame({ mode: modes[0] || 'normal' });
  const organizer = keyJids(message.key);
  const session = { jid, chat: chatOf(message.key), game, host: currentHost(), organizer, queue: Promise.resolve(), clock: null, lobbyKey: null, closed: false };
  game.join(makePlayer(session, message.key, message.pushName));
  sessions.add(session);
  // Downloaded once ever; started now so ,game ready does not have to wait for it.
  gameWords.load().catch(() => {});
  try {
    session.lobbyKey = (await say(session, lobbyText(session), game.players))?.key;
  } catch (error) {
    closeSession(session);
    throw error;
  }
  setClock(session, GAME_TIMING.lobbyMs, () => {
    closeSession(session);
    enqueue(session, () => sendText(jid, '⌛ Lobi sambung kata ditutup karena tidak dimulai.'));
  });
}

function joinGame(session, key, viaReaction, pushName) {
  const jids = keyJids(key);
  if (findPlayer(session, jids)) return viaReaction ? null : react(session, key, '✅');
  const result = session.game.join(makePlayer(session, key, pushName));
  if (result === 'ok') {
    if (!viaReaction) react(session, key, '✅');
    return refreshLobby(session);
  }
  // Reactions from a whole group must not turn into a message each.
  if (viaReaction) return null;
  return enqueue(session, () => { throw new UserInputError(result === 'full' ? `Pemain sudah penuh (maksimal ${MAX_PLAYERS}).` : 'Permainan sudah dimulai. Tunggu sesi berikutnya.'); });
}

function leaveGame(session, key, viaReaction) {
  const player = findPlayer(session, keyJids(key));
  if (!player || player.out) {
    return viaReaction ? null : enqueue(session, () => { throw new UserInputError('Kamu tidak sedang ikut permainan ini.'); });
  }
  const { game } = session;
  if (!viaReaction) react(session, key, '✅');
  const { turn } = game;
  game.leave(player);
  if (game.phase === 'lobby') return refreshLobby(session);
  const note = `🚪 ${tag(player)} keluar dari permainan.`;
  if (game.phase === 'over') return finishGame(session, note, player);
  if (game.turn !== turn) return announceTurn(session, note, player);
  return enqueue(session, () => say(session, note, [player]));
}

async function startGame(session, jids, fromHost) {
  const { game } = session;
  if (game.phase !== 'lobby' || session.starting) throw new UserInputError('Permainan sudah dimulai.');
  if (!canStart(session, jids, fromHost)) throw new UserInputError('Hanya penyelenggara, admin, atau worker important yang bisa memulai.');
  if (game.players.length < MIN_PLAYERS) throw new UserInputError(`Minimal ${MIN_PLAYERS} pemain untuk mulai.`);
  session.starting = true;
  let words;
  try {
    words = await gameWords.load();
  } catch (error) {
    await logger.warn('KBBI word list unavailable', { error: error.message });
    throw new UserInputError('Daftar kata KBBI gagal diunduh. Coba ,game ready lagi sebentar lagi.');
  } finally {
    session.starting = false;
  }
  if (session.closed) return;
  if (game.players.length < MIN_PLAYERS) throw new UserInputError(`Minimal ${MIN_PLAYERS} pemain untuk mulai.`);
  wordIndex = wordIndex?.source === words ? wordIndex : Object.assign(new WordIndex(words), { source: words });
  clearTimeout(session.clock);
  game.start(wordIndex);
  // Not awaited: this already runs inside the session queue, which announceTurn appends to.
  announceTurn(session, [
    '🎮 *SAMBUNG KATA DIMULAI!*',
    'Saat giliranmu, langsung ketik satu kata KBBI dengan awalan yang diminta (min. 3 huruf).',
    'Salah jawab boleh coba lagi sampai waktu habis. Waktu habis = −1 nyawa.',
    game.solo ? 'Main sendiri: kumpulkan kata sebanyak mungkin sampai nyawa habis.' : null,
    '🔤 awalan salah · 🔁 sudah dipakai · ❌ bukan kata KBBI'
  ].filter(Boolean).join('\n'));
}
let wordIndex = null;

// --- Turns ---

// Announces the current turn; its clock starts only once the message is out.
function announceTurn(session, lead, leadPlayer = null) {
  clearTimeout(session.clock);
  const { turn } = session.game;
  return enqueue(session, async () => {
    if (session.closed || session.game.turn !== turn) {
      // Answered before this went out: keep the news (who lost a life), skip the old turn.
      if (lead && !session.closed) await say(session, lead, [leadPlayer]);
      return;
    }
    const text = [
      lead,
      lead ? '' : null,
      `👉 ${tag(turn.player)} ${hearts(turn.player)}`,
      `Awalan: *${turn.prefix.toUpperCase()}_* · ⏱️ ${turn.seconds} detik`
    ].filter((line) => line != null).join('\n');
    try {
      if (!session.host.connected()) throw new Error('Host offline');
      await say(session, text, [leadPlayer, turn.player]);
      session.holdSince = null;
    } catch (error) {
      await logger.warn('Word game turn not sent', { jid: session.jid, reason: error.message });
      holdTurn(session, turn);
      return;
    }
    if (session.closed || session.game.turn !== turn) return;
    setClock(session, turn.seconds * GAME_TIMING.secondMs, () => onTimeout(session, turn));
  });
}

// The host lost its connection: nobody loses a life; the turn is announced again once it is back.
function holdTurn(session, turn) {
  if (session.closed || session.game.turn !== turn) return;
  session.holdSince ??= Date.now();
  if (Date.now() - session.holdSince >= GAME_TIMING.holdMaxMs) {
    closeSession(session);
    return;
  }
  setClock(session, GAME_TIMING.holdPollMs, () => {
    if (session.host.connected()) announceTurn(session, '🔌 Koneksi bot sempat putus, giliran diulang.');
    else holdTurn(session, turn);
  });
}

function onTimeout(session, turn) {
  if (session.closed || session.game.turn !== turn) return;
  if (!session.host.connected()) {
    holdTurn(session, turn);
    return;
  }
  const player = session.game.loseLife();
  const lead = player.out
    ? `⌛ Waktu habis! 💀 ${tag(player)} gugur.`
    : `⌛ Waktu habis! ${tag(player)} −1 nyawa ${hearts(player)}`;
  if (session.game.phase === 'over') finishGame(session, lead, player);
  else announceTurn(session, lead, player);
}

function handleAnswer(session, word, key) {
  const result = session.game.answer(word);
  if (result.status === 'ok') {
    react(session, key, '✅');
    return announceTurn(session, `✅ *${word.toUpperCase()}*${result.freshPrefix ? ' · akhirannya buntu, awalan diganti' : ''}`);
  }
  return react(session, key, WRONG_REACTIONS[result.status]);
}

function finishGame(session, lead, leadPlayer) {
  closeSession(session);
  const { game } = session;
  const ranking = game.ranking();
  if (game.solo) {
    const [player] = ranking;
    return enqueue(session, () => say(session, [
      lead,
      '',
      '=== *PERMAINAN SELESAI* ===',
      `⭐ Skor ${tag(player)}: *${player.words} kata* (mode ${MODES[game.mode].label})`,
      player.longest ? `📚 Terpanjang: *${player.longest.toUpperCase()}*` : null
    ].filter((line) => line != null).join('\n'), [player]));
  }
  const medals = ['🏆', '🥈', '🥉'];
  const best = ranking.reduce((a, b) => (b.longest.length > a.longest.length ? b : a));
  return enqueue(session, () => say(session, [
    lead,
    '',
    '=== *PERMAINAN SELESAI* ===',
    `🎉 Selamat ${tag(ranking[0])}, juara sambung kata!`,
    '',
    ...ranking.map((player, index) => `${medals[index] || '⭐'} ${index + 1}. ${tag(player)} · ${player.words} kata`),
    '',
    `📚 Total ${game.used.size} kata${best.longest ? ` · terpanjang: *${best.longest.toUpperCase()}* (${tag(best)})` : ''}`
  ].join('\n'), [...ranking, leadPlayer]));
}

// --- Entry points ---

function runGameCommand(session, message, command) {
  const jids = keyJids(message.key);
  const fromHost = Boolean(message.key.fromMe);
  const { game } = session;
  switch ((command.args[0] || '').toLowerCase()) {
    case 'join':
    case 'ikut':
      return joinGame(session, message.key, false, message.pushName);
    case 'keluar':
    case 'leave':
      return leaveGame(session, message.key, false);
    case 'ready':
    case 'mulai':
      return enqueue(session, () => startGame(session, jids, fromHost));
    case 'stop':
      if (!canStop(session, jids, fromHost)) return enqueue(session, () => { throw new UserInputError('Hanya penyelenggara atau admin yang bisa menghentikan permainan.'); });
      closeSession(session);
      return enqueue(session, () => sendText(session.jid, '🛑 Sesi sambung kata dihentikan.'));
    case 'kata':
      return enqueue(session, () => { throw new UserInputError('Masih ada sesi sambung kata di chat ini. Hentikan dulu dengan ,game stop.'); });
    default:
      return enqueue(session, () => (game.phase === 'lobby'
        ? say(session, lobbyText(session), game.players)
        : say(session, [
          `🎮 *Sambung Kata* · ${MODES[game.mode].label} · ${game.used.size} kata`,
          ...game.players.map((player, index) => `${index + 1}. ${tag(player)} ${player.out ? '💀' : hearts(player)}`),
          `Giliran ${tag(game.turn.player)}: *${game.turn.prefix.toUpperCase()}_*`
        ].join('\n'), game.players)));
  }
}

// Takes a message that belongs to a running game: ,game commands, and one-word answers from the player
// whose turn it is. Returns a promise when the message is taken (the caller drops it), else null.
// The decision is made synchronously so an answer stops the clock the moment it arrives.
export function claimGameMessage(message, { type } = {}) {
  if (claimed.has(message)) return claimed.get(message);
  const session = findSession(message?.key);
  if (!session || !message.message || type === 'append' || isWebSynthetic(message)) return null;
  const text = getMessageText(message);
  const command = parseCommand(text);
  const isGameCommand = command?.name === 'game';
  let work = null;
  if (session.host.id !== currentHostId()) {
    if (isGameCommand) work = Promise.resolve();
  } else if (isGameCommand) {
    learnPlayerName(session, message);
    work = runGameCommand(session, message, command) || Promise.resolve();
  } else if (!command && session.game.phase === 'playing') {
    learnPlayerName(session, message);
    const word = answerWord(text);
    if (word && sharesJid(session.game.turn.player.jids, keyJids(message.key))) work = handleAnswer(session, word, message.key);
  }
  if (work) claimed.set(message, work);
  return work;
}

// Join/leave reactions on the lobby message, from anyone in the chat.
export function claimGameReaction(update) {
  const session = [...sessions].find((item) => item.lobbyKey?.id && item.lobbyKey.id === update?.key?.id);
  if (!session) return null;
  if (session.host.id !== currentHostId()) return Promise.resolve();
  const intent = reactionIntent(update.reaction?.text);
  const key = { remoteJid: session.jid, ...update.reaction?.key };
  if (!intent || !keyJids(key).length) return Promise.resolve();
  return (intent === 'confirm' ? joinGame : leaveGame)(session, key, true) || Promise.resolve();
}

// ,game when this chat has no game yet (a running one takes its commands in claimGameMessage).
export async function handleGame(message, command, { activeSession = null } = {}) {
  const jid = message.key.remoteJid;
  const action = (command.args.find((arg) => !arg.startsWith('-')) || '').toLowerCase();
  if (isWebSynthetic(message)) throw new UserInputError('Game hanya bisa dimainkan langsung dari WhatsApp.');
  if (!action) {
    await sendText(jid, `🎮 *Sambung Kata*\n\n${HOW_TO}`);
    return;
  }
  if (hasGame(message)) throw new UserInputError('Masih ada sesi sambung kata di chat ini.');
  if (action !== 'kata') throw new UserInputError('Belum ada sesi game di chat ini. Buka dengan ,game kata.');
  if (activeSession) throw new UserInputError(`Masih ada sesi ${activeSession} aktif. Selesaikan dengan ,end atau batalkan dengan ,cancel.`);
  await openLobby(message, command);
}

// ,pause: games hosted by this account end without a message or a winner.
export function stopHostedGames(hostId) {
  for (const session of [...sessions]) if (session.host.id === hostId) closeSession(session);
}

export async function handleKbbi(jid, command) {
  const query = parseKbbiQuery(command.rawArgs);
  let entry;
  try {
    entry = await lookupKbbi(query);
  } catch (error) {
    await logger.warn('KBBI lookup failed', { error: error.message });
    const known = await gameWords.load().then((words) => words.includes(query)).catch(() => false);
    await sendText(jid, [
      '⚠️ Layanan arti KBBI sedang tidak bisa dihubungi.',
      known ? `Kata *${query}* ada di daftar kata KBBI.` : null,
      `Cek langsung: ${kbbiLink(query)}`
    ].filter(Boolean).join('\n'));
    return;
  }
  await sendText(jid, entry ? formatKbbi(entry) : `🔎 *${query}* tidak ditemukan di KBBI.`);
}
