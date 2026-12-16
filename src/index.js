import { readCommandFlags } from './commandFlags.js';
import { mediaRangeLength, parseMediaRange, withTrimmedMedia } from './mediaRange.js';
import { presentStatus, statusCaption } from './statusViewer.js';
import { pathToFileURL } from 'node:url';
import { UserInputError, SetupRequiredError } from './errors.js';
import { STORAGE_FEATURES, destinationAlias, atomicJson, prepareLocalPath, pruneOldEntries } from './storage.js';
import { StatusInbox } from './statusInbox.js';
import { ErrorReporter } from './errorReporter.js';
import { reviveValue, sendRecordedEntries, visibleRecordedEntries } from './recordedMessages.js';
import { makeTextSticker, parseTextSticker } from './textSticker.js';
import { aiChatEnabled } from './aiChat.js';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import dns from 'node:dns/promises';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  DisconnectReason,
  getKeyAuthor,
  generateMessageIDV2,
  generateWAMessageFromContent,
  jidNormalizedUser,
  proto,
  S_WHATSAPP_NET,
  WAMessageStubType,
  useMultiFileAuthState
} from 'baileys';
import {
  APP_CONFIG,
  AUTH_DIR,
  ANTICALL_FILE,
  BOT_STATE_FILE,
  BOT_NAME,
  COMMAND_PREFIX,
  DEFAULT_STICKER_AUTHOR,
  DEFAULT_STICKER_TITLE,
  IMPORTANT_HOST,
  IMPORTANT_PORT,
  WEBHOOK_PORT,
  IMPORTANT_ROOT,
  LINKS_FILE,
  LOG_DIR,
  NOTES_FILE,
  PDF_DEFAULT_FILE_NAME,
  PRIMARY_TARGET_NAME,
  REMINDERS_FILE,
  ROOT_DIR,
  TASKS_FILE,
  TEMP_DIR,
  LINUX_SUDO_PASSWORD,
  UPDATE_BRANCH,
  UPDATE_REMOTE,
  UPDATE_RESTART_MODE,
  UPDATE_SYSTEMD_SERVICE,
  WOL_FILE,
  WORKERS_PENDING_DIR,
  cleanupStartupTemp,
  makeTempPath,
  SAVED_MESSAGES_DIR,
  ensureRuntimeDirs
} from './config.js';
import { cleanupOldLogs, logger, setErrorSink } from './logger.js';
import { detectTools, fileExists, formatBytes, formatDuration, getDiskInfo, getLoadAverageText, runTool, runToolWithInput } from './tools.js';
import { firstUrl, getMessageText, parseCommand, extractQuotedMessage, unwrapMessage } from './text.js';
import {
  cleanupFiles,
  downloadMessageMedia,
  downloadQuotedOrOwnMedia,
  downloadUrlMedia,
  extractQuotedViewOnceMessage,
  isPdfFile,
  isViewOnceMediaMessage,
  mediaNode,
  quotedMediaNode,
  registerPreloadedMedia,
  saveBufferToTemp
} from './media.js';
import { animatedStickerSeconds, applyStickerMetadata, crushStickerBuffer, detectBlackBars, isAnimatedMedia, makeSmemeSticker, makeSticker, parseSmemeArgs, parseStickerCommand, parseQualityValue, reverseSticker, stickerToAudioVideo, stickerToDownload } from './sticker.js';
import { stickerEffectSettings, probeStickerStream, STICKER_DURATION_SECONDS } from './stickerEffects.js';
import { searchSfx, fetchSfxBuffer, mp3ToOpus, nextSfxIndex } from './sfx.js';
import { lyricStart, songGuesses, splitLyricQuery } from './lyrics.js';
import { fetchMusic, parseMusicQuality, searchMusic } from './music.js';
import {
  audioFromMedia, downloadStickerAudio, isAudioSourceMedia, prepareStickerAudio, stickerAudioOf
} from './soundSticker.js';
import { QrSessions, downloadQrIcon, makeQrCode, parseQrArgs } from './qr.js';
import { TaskRecorder, TaskScheduler, createTask, formatTaskList, formatWib, listTasks, parseTaskRecordingArgs, taskCommandArgs, updateTaskState } from './tasks.js';
import { PdfSessions, parsePdfOrderText, parsePdfStartArgs } from './pdf.js';
import { ToVideoSessions, parseToVideoOptions, videoMediaKind } from './toVideo.js';
import { StimpaSessions } from './stimpa.js';
import { instagramPostUrl, isSocialUrl, parseStartTime, startTimeFromArgs, SOCIAL_DOWNLOAD_MAX_BYTES, withInstagramStickerMedia, withSocialAudio, withSocialClip, withSocialDownload } from './socialAudio.js';
import { canUseImportantMediaLink, ImportantStore, ImportantVault, parseImportantMediaLink } from './importantStore.js';
import { IMPORTANT_MAX_MEDIA_BYTES, ImportantRecorder, normalizeMessage } from './importantRecorder.js';
import { NotifyLimiter, normalizeNotifyMode, shouldNotify } from './notifications.js';
import { ImportantAuth } from './importantAuth.js';
import { ImportantWeb, vpnHosts } from './importantWeb.js';
import { WebhookServer, WebhookConfigStore } from './webhook.js';
import { makeSignalRepository } from './deviceSentSecret.js';
import { TAILSCALE_HOSTNAME } from './services.js';
import { ICON, botText, card, cmd, hint as replyHint, monoCommands, userErrorText } from './reply.js';
import { pdfToImages } from './pdfImages.js';
import {
  SaveRecorder,
  assertSavedTitleAvailable,
  deleteSaved,
  formatSavedList,
  getSaved,
  listSaved,
  parseSaveStart,
  parseSaveUpdate,
  prepareSavedUpdate,
  renameSaved,
  sendSaved,
  sendRecentSaved
} from './saved.js';
import { handleLinkCommand, handleNoteCommand, listLinks, listNotes } from './notes.js';
import { ReminderScheduler, parseDurationMs, createReminder, formatCountdown, listReminders } from './reminders.js';
import { handleWolCommand, listWol } from './wol.js';
import { DailyBackupScheduler, sendDataBackupToWhatsApp, createDataBackupFiles } from './backup.js';
import { AUTH_BACKUP_KEEP } from './authBackup.js';
import { SECOND_STICKER_LIMIT, StickerLibrary } from './stickerLibrary.js';
import { ChatDirectory, ViewOnceCache, normalizeLookupText, sameActor } from './chatDirectory.js';
import {
  aiChat, createSoundStickerCache, isBotEnabled, isSystemGroupJid, ollamaChat, ownUserJid, ownerState, runAsOwner, state,
  webContext, workerRuntimes, workerScope
} from './runtime.js';
import {
  botSender, editText, isIgnoredOwnOutput, rememberOwnOutput, rememberSoundSticker, sendBotMessage, sendStickerResult, sendText
} from './messaging.js';
import { handleAi } from './commands/ai.js';
import { GifSearch } from './gifSearch.js';
import { downloadAnime, handleJokes, handleWaifu } from './commands/fun.js';
import { claimGameMessage, claimGameReaction, handleGame, handleKbbi, hasGame, stopHostedGames } from './commands/game.js';
import { collectDashboardStatus, handleServerInfo, runAuthBackup } from './commands/system.js';
import {
  TEXT_RESULT_COMMANDS, WEB_SESSION_INPUT, WEB_UPLOAD_MAX_BYTES, buildSyntheticMessage, contentForUpload, isWebSynthetic, keyFromEvent,
  newSyntheticId, protoFromEvent, uploadNode
} from './webCompose.js';
import { RestoreSessions } from './restore.js';
import { PendingConfirmStore } from './confirm.js';
import { CommandAccessStore, PUBLIC_COMMANDS, parseAllowArgs } from './commandAccess.js';
import { BotStateStore } from './botState.js';
import { ReactionActionStore, reactionIntent } from './reactionActions.js';
import { currentProgress, runWithProgress } from './commandProgress.js';
import { RuntimeConfigStore, configKeyList, formatConfigValue } from './runtimeConfig.js';
import { AI_DM_QUOTE_CHANCE, isDirectChatJid, isBotMentioned, groupShouldReply } from './aiReply.js';
import {
  ChangedMessageStore,
  messageIndexKey,
  messageTypeName,
  summarizeMessage,
  timestampMs,
  truncateText
} from './changedMessages.js';
import { StatusSaveStore } from './statusSave.js';
import {
  displayPhoneFromJid,
  normalizePhoneNumber,
  normalizePhoneToJid as normalizePhoneToWhatsAppJid,
  sameJid
} from './phone.js';
import { AnticallStore, formatAnticallStatus } from './anticall.js';
import { formatServices, listOpenServices } from './services.js';
import { TypingController } from './typing.js';
import { WorkerStore, formatWorkerInfo, formatWorkerList, waLink } from './workers.js';
import { WorkerConnection, waWebVersion, watchOfflineBatches } from './workerConnection.js';
import { CintaRecorder, absoluteEntries, relativeEntries, removeStoredMedia } from './cintaRecorder.js';
import { cintaLogFor, formatCintaLog } from './cintaLog.js';
import {
  CINTA_DELAY_MS,
  CINTA_MAX_MESSAGE_AGE_MS,
  CINTA_REPLY_LIMIT,
  CINTA_REPLY_WINDOW_MS,
  DEFAULT_CINTA_CAPTION,
  ReplyLimiter,
  WORKER_COMMAND_DELAY_MS,
  WORKER_COMMAND_LIMIT,
  WORKER_COMMAND_WINDOW_MS,
  WORKER_REPLY_KEY,
  WORKER_REPLY_LIMIT,
  cintaConfig,
  findWorkerService,
  formatWorkerServiceList,
  matchCintaTrigger,
  matchReactionTrigger,
  parseCintaTriggers,
  parseReactionEmoji,
  parseReactionTriggers,
  randomDelayMs,
  workerCommandAllowed,
  workerPublicCommandAllowed,
  WORKER_SERVICES,
  recordsChats,
  collectsOnlyStickers,
  WORKER_PUBLIC_COMMANDS,
  WORKER_PUBLIC_CHAT_LIMIT
} from './workerServices.js';

// Tipe config yang aman diubah dari web UI (scalar). Tujuan/path diatur lewat ,setup.
const AI_WEB_EDITABLE_CONFIG = new Set(['boolean', 'time', 'positiveInteger', 'positiveNumber']);

function shouldReconnect(lastDisconnect) {
  const statusCode = lastDisconnect?.error?.output?.statusCode;
  return statusCode !== DisconnectReason.loggedOut;
}

function messageActorJid(message) {
  if (message?.key?.fromMe) return ownUserJid();
  const raw = getKeyAuthor(message?.key, ownUserJid());
  return raw ? jidNormalizedUser(raw) : '';
}

function reactionActorJid(update) {
  const raw = getKeyAuthor(update?.reaction?.key, ownUserJid());
  return raw ? jidNormalizedUser(raw) : '';
}

function commandContext(message) {
  const actorJid = messageActorJid(message);
  const isOwner = Boolean(message.key?.fromMe);
  const isAdmin = !isOwner && state.commandAccess?.isAdmin(actorJid);
  return {
    actorJid,
    isOwner,
    isAdmin,
    publicOpen: state.commandAccess?.isOpen(message.key.remoteJid) || false
  };
}

function applyBotRuntimeState() {
  if (!isBotEnabled()) {
    state.scheduler?.stop();
    state.reminderScheduler?.stop();
    state.backupScheduler?.stop();
    return;
  }
  if (state.sock) {
    state.scheduler?.start();
    state.reminderScheduler?.start();
  }
  state.backupScheduler?.start();
}

// A replied sticker's quote usually lacks the sound; restore it from the cached original.
function withCachedStickerAudio(media) {
  if (media?.type !== 'stickerMessage' || stickerAudioOf(media)) return media;
  state.soundStickerCache?.attach(media);
  return media;
}

async function sourceStickerAudio(media, { strict = false, quality = 100 } = {}) {
  withCachedStickerAudio(media);
  if (!stickerAudioOf(media)) return null;
  try {
    return await audioFromMedia(state.sock, state.tools, media, { quality });
  } catch (error) {
    await logger.warn('Sticker audio unavailable', { error: error?.message });
    if (strict) throw new UserInputError('Audio stiker sumber gagal diproses. Coba kirim ulang stiker sumber.');
    return null;
  }
}

const HELP_SECTIONS = [
  {
    title: 'Media',
    items: [
      { name: 'stext', text: ',stext Stiker teks' },
      { name: 's', text: ',s        Buat stiker (,s -a = stiker video beraudio, ,s -sb <kata> = pakai SFX, ,s -m <judul> = pakai lagu)' },
      { name: 'sb', text: ',sb       Kirim SFX (opus) dari myinstants (cari kata kunci)' },
      { name: 'm', text: ',m        Kirim lagu (MP3) dari YouTube Music/YouTube (cari judul)' },
      { name: 'smeme', text: ',smeme    Buat stiker meme dari gambar' },
      { name: 'resend', text: ',resend   Kirim ulang media/view-once' },
      { name: 'qr', text: ',qr       Buat QR dari pesan' },
      { name: 'topdf', text: ',topdf    Gabung gambar/dokumen jadi PDF' },
      { name: 'tovideo', text: ',tovideo  Ubah gambar/video jadi MP4 atau GIF' },
      { name: 'stimpa', text: ',stimpa   Timpa stiker dengan gambar edit atau audio baru' },
      { name: 'dl', text: ',dl       Download video/foto TikTok, IG, YouTube' },
      { name: 'toimg', text: ',toimg    Ubah PDF jadi gambar' }
    ]
  },
  {
    title: 'Catatan',
    items: [
      { name: 'note', text: ',note     Kelola note' },
      { name: 'link', text: ',link     Kelola link' },
      { name: 'save', text: ',save     Simpan pesan/media' },
      { name: 'load', text: ',load     Kirim ulang save' }
    ]
  },
  {
    title: 'AI',
    items: [
      { name: 'ai', text: ',ai      Tanya AI (bisa baca gambar/stiker) + atur AFK. Alias ,chat' }
    ]
  },
  {
    title: 'Game',
    items: [
      { name: 'game', text: ',game     Main sambung kata, sendiri atau ramai (,game kata)' },
      { name: 'kbbi', text: ',kbbi     Cari arti kata di KBBI' }
    ]
  },
  {
    title: 'Hiburan',
    items: [
      { name: 'waifu', text: ',waifu    Gambar/GIF anime acak per genre (,hug, ,pat, ,slap, ... ; ,waifu -list)' },
      { name: 'jokes', text: ',jokes    Jokes bapak-bapak' }
    ]
  },
  {
    title: 'Reminder',
    items: [
      { name: 'remindme', text: ',remindme Reminder cepat' },
      { name: 'task', text: ',task     Kelola task terjadwal' }
    ]
  },
  {
    title: 'Server',
    items: [
      { name: 'status', text: ',status   Status server' },
      { name: 'serverinfo', text: ',serverinfo Spesifikasi lengkap server' },
      { name: 'net', text: ',net      Cek koneksi' },
      { name: 'services', text: ',services Daftar port/service terbuka' },
      { name: 'log', text: ',log      Lihat log terbaru' },
      { name: 'wol', text: ',wol      Wake-on-LAN' },
      { name: 'health', text: ',health   Status teknis bot' },
      { name: 'info', text: ',info     Cek info WhatsApp' }
    ]
  },
  {
    title: 'Pengelolaan',
    items: [
      { name: 'pause', text: ',pause    Pause bot' },
      { name: 'resume', text: ',resume   Aktifkan lagi bot' },
      { name: 'worker', text: ',worker   Kelola worker' },
      { name: 'allow', text: ',allow    Atur akses chat' },
      { name: 'admin', text: ',admin    Atur admin' },
      { name: 'setup', text: ',setup Tujuan grup/server' },
      { name: 'config', text: ',config   Atur config' },
      { name: 'webhook', text: ',webhook  Link webhook ke grup' },
      { name: 'backup', text: ',backup   Backup data' },
      { name: 'restore', text: ',restore  Restore data' },
      { name: 'update', text: ',update   Update bot' },
      { name: 'pull', text: ',pull     Git pull branch aktif' },
      { name: 'restartbot', text: ',restartbot Restart bot' },
      { name: 'anticall', text: ',anticall Kelola anti-call' },
      { name: 'changedmsg', text: ',changedmsg Pantau pesan edit/hapus' },
      { name: 'statussave', text: ',statussave Simpan status WA' },
      { name: 'clear', text: ',clear    Bersihkan temp' },
      { name: 'button', text: ',button   Tes tombol command' },
      { name: 'typing', text: ',typing   Tampilkan typing terus-menerus' }
    ]
  },
  {
    title: 'Multiakun',
    items: [
      { name: 'jadibot', text: ',jadibot  Daftar jadi worker' },
      { name: 'cinta', text: ',cinta    Rekam pesan otomatis cinta' },
      { name: 'test', text: ',test     Worker membalas test (service audit)' }
    ]
  },
  {
    title: 'Session',
    items: [
      { name: 'end', text: ',end      Selesai sesi aktif' },
      { name: 'cancel', text: ',cancel   Batalkan sesi' },
      { name: 'confirm', text: ',confirm  Konfirmasi aksi' }
    ]
  }
];

const HELP_ALIASES = {
  rs: 'resend',
  yt: 'dl',
  ig: 'dl',
  tt: 'dl',
  won: 'wol',
  ltask: 'task'
};

const HELP_DETAILS = {
  ai: [
    'Format: ,ai <teks> (alias ,chat). Reply gambar/stiker untuk vision. -think/-nothink untuk pertanyaan itu saja.',
    'AFK (owner/admin, akun utama): ,ai -afk on|off, -dm on|off, -sticker on|off, -groupmode off|mention|active, -group on|off (di grup), -persona "<teks>"|clear.',
    'Model (owner/admin): -on/-off (izin tanya publik), -model, -ip, -role, -num, -temp, -think/-nothink, -opt "k=v;k=v", -reset. ,ai -status untuk lihat semua.',
    'Sintaks lama tetap jalan: ,ai on, ,ai off, ,ai group on, ,ai persona <teks>. Jadwal AFK diatur di web UI.'
  ],
  game: [
    'Format: ,game kata [-easy|-normal|-hard] (di grup atau DM, default normal, 1–6 pemain)',
    'Ikut: react ✅/👍/❤️ di pesan lobi atau ,game join. Keluar: react ❌/👎/❎ atau ,game keluar.',
    'Mulai: ,game ready (penyelenggara, admin, atau worker important). Hentikan: ,game stop (penyelenggara atau admin).',
    'Saat giliranmu, ketik langsung satu kata KBBI sesuai awalan tanpa command. Contoh: A_ dijawab AIR, pemain berikutnya dapat R_.',
    'Tiap pemain punya 3 nyawa. Salah jawab boleh coba lagi; nyawa hanya berkurang saat waktu habis. Main sendiri: kumpulkan kata sampai nyawa habis. Kata yang sudah dipakai siapa pun tidak bisa dipakai lagi.',
    'Waktu per giliran makin pendek: easy 30→15 detik, normal 25→10, hard 20→7. Akhiran 2–3 huruf juga makin sering muncul.',
    'Reaction jawaban: ✅ benar, 🔤 awalan salah, 🔁 sudah dipakai, ❌ bukan kata KBBI.'
  ],
  waifu: [
    'Format: ,waifu [genre] atau ,waifu -genre <genre>. Tanpa genre = waifu acak. Daftar genre: ,waifu -list.',
    'Tiap genre juga jadi command sendiri: ,hug, ,pat, ,kiss, ,slap, ,neko, dan seterusnya. Gambar/GIF selalu acak dan tidak langsung berulang di chat yang sama.',
    'Jadikan stiker: ,s -waifu <genre>. Bisa digabung dengan opsi ,s lain, mis. ,s -waifu hug -sb bonk atau ,s -waifu dance -m <judul lagu>.',
    'NSFW: ,waifu -nsfw [-genre <genre>] atau ,s -waifu <genre> -nsfw. Owner dan admin bot selalu bisa memakainya. Untuk yang lain mati secara default di setiap chat; owner atau admin bot membukanya dengan ,waifu nsfw on dan menutupnya dengan ,waifu nsfw off.',
    'Sumber: nekos.best dan purrbot.site.'
  ],
  jokes: ['Format: ,jokes', 'Mengirim gambar jokes bapak-bapak acak. ,jokes today untuk jokes hari ini.', 'Sumber: jokesbapak2.reinaldyrafli.com.'],
  kbbi: ['Format: ,kbbi <kata>', 'Menampilkan kelas kata, arti, dan contoh dari KBBI. Contoh: ,kbbi gembira'],
  setup: ['Format: ,setup [statussave|backup|logs|changedmsg|errors]', ',setup root <path-server>', ',setup <fitur> group <nama-grup|jid>', ',setup <fitur> local [path]', 'Satu tujuan aktif per fitur. Error teknis selalu memakai grup.'],
  stext: ['Format: ,stext [-align justify|left|right|center] [-q 1-99] <teks>', 'Default rata kiri dengan jarak huruf normal; alias: kiri, kanan, tengah, kiri-kanan.', 'Stiker 512×512, Arial hitam, panel putih membulat, low quality sedikit buram. Ukuran font otomatis menyesuaikan isi.', '-q 1-99 menurunkan bitrate stiker (99 bagus, 1 hancur).', 'Contoh: ,stext -align center Halo dunia'],
  help: ['Format: ,help <command>', 'Opsi memakai -nama nilai atau -nama untuk sakelar. Kutip nilai berspasi.', 'Contoh: ,help s, ,help dl.'],
  s: [
    'Kirim/reply gambar, video, atau stiker dengan ,s [-title "judul"] [-author "nama"] [-q 1-99] [-px 1-100] [-blur 1-100] [-crop]. Stiker beraudio membawa audio sumbernya.',
    '-crop memotong gambar/video/stiker jadi 1:1 pas di tengah. Contoh: ,s -crop.',
    '-q menurunkan bitrate, -px memperbesar kotak piksel, -blur mengaburkan. Semua relatif ke sumber: reply stiker lalu ulangi untuk makin rendah (mis. -px 1 berulang sampai 1 piksel).',
    'Pakai ,s -audio untuk suara video. Sambil reply media, ,s -audio <link audio> [-start 1:05] [-end 1:12] mengganti audionya.',
    'Pakai ,s -sb <kata kunci> untuk memasang SFX teratas dari myinstants sebagai audio stiker (reply gambar/video/stiker).',
    'Pakai ,s -m <judul lagu> untuk memasang lagu (seperti ,m) sebagai audio stiker; -start 1:05 memilih bagian lagunya. Contoh: ,s -m evaluasi hindia -start 0:42.',
    'Pakai ,s -waifu <genre> untuk stiker dari gambar/GIF anime acak (lihat ,help waifu), bisa digabung dengan -sb atau -m. Contoh: ,s -waifu hug -sb bonk.',
    'Progres terlihat dari reaction di pesan command: 🤔 menunggu, 1️⃣–🔟 berjalan, ✅ selesai, ❌ gagal.',
    'Pakai ,s <link> untuk media langsung atau sosmed. Postingan carousel Instagram mengirim satu stiker per item, hingga 10.',
    'Efek audio: -fx chipmunk, -fx deep, -fx earrape, atau -fx off. Level 2–5 membuat efek lebih kuat, misalnya -fx deep4. Contoh: ,s -audio -fx chipmunk -q 80.',
    '-speed 2 mempercepat animasi dan audionya, -slow 2 memperlambat. Faktor 1–4.',
    'Potong media dengan -start 1:05 dan/atau -end 1:12. Keduanya posisi pada sumber.',
    'Stiker beraudio otomatis berhenti pas di frame terakhir animasinya (audio disinkronkan).',
    'Link media arsip Important tersedia untuk owner di chat sendiri dan admin bot lewat DM.'
  ],
  sb: [
    'Format: ,sb <kata kunci>',
    'Mencari sound effect di myinstants.com dan mengirim hasil teratas (paling kiri atas) sebagai audio Opus yang bisa langsung diputar, dibalas ke pesanmu.',
    'Kirim kata kunci yang sama lagi untuk hasil berikutnya (ke-2, ke-3, dst). Ganti kata kunci = mulai lagi dari hasil teratas.',
    'File tidak disimpan di server — hanya diteruskan sekali.',
    'Pakai SFX sebagai audio stiker: ,s -sb <kata kunci> (reply gambar/video/stiker). Pada ,stimpa: tambahkan -sb <kata kunci>.',
    'Contoh: ,sb tung tung sahur'
  ],
  m: [
    'Format: ,m <judul lagu>',
    'Mencari di YouTube Music dan YouTube sekaligus, lalu mengirim hasil yang judulnya paling cocok sebagai audio MP3, dibalas ke pesanmu. Lagu YouTube Music diutamakan; video YouTube dipakai kalau judulnya jelas lebih persis (mis. mashup/remix yang tidak ada di YouTube Music). Maksimal 15 menit; hasil yang lebih panjang dilewati.',
    'Kirim judul yang sama lagi untuk hasil berikutnya (ke-2, ke-3, dst). Ganti judul = mulai lagi dari hasil teratas.',
    'Potong lagunya: ,m <judul> | <lirik> mulai dari baris lirik itu sampai lagu selesai (lirik bertimestamp dari lrclib.net; salah ketik sedikit tidak apa-apa). Atau pakai -start 1:05 dan/atau -end 2:10 seperti ,dl. -end juga bisa dipakai bersama | lirik.',
    'Pakai lagu sebagai audio stiker: ,s -m <judul lagu> (reply gambar/video/stiker).',
    'Kualitas otomatis: lagu ≤4 menit 192 kbps, ≤8 menit 128 kbps, lebih panjang 96 kbps. Atur sendiri dengan -q <kbps> (48–320), contoh ,m -q 320 evaluasi hindia.',
    'File tidak disimpan di server — hanya diteruskan sekali.',
    'Contoh: ,m hindia evaluasi · ,m hindia evaluasi | biarlah mengering sendiri · ,m hindia evaluasi -start 1:05'
  ],
  smeme: ['Format: ,smeme -up <teks atas> -bottom <teks bawah>', 'Bisa salah satu saja: ,smeme -up <teks> atau ,smeme -bottom <teks> (format lama up/down tetap jalan).', 'Kualitas: tambah -q 1-99 (atau angka di akhir) untuk menurunkan bitrate gambar dan audio; 99 bagus, 1 hancur.', 'Audio stiker beraudio tetap ikut.'],
  resend: ['Format: ,resend', 'Legacy: ,rs', 'Reply media/view-once. Sticker statis dikirim sebagai PNG, sticker bergerak sebagai GIF.', 'Sticker beraudio dikirim sebagai video MP4 dengan audionya.'],
  qr: ['Format langsung: ,qr [-style square|dot|rounded] [-bg warna|#RRGGBB] <pesan>', 'Format sesi: ,qr [-style square|dot|rounded] [-bg warna|#RRGGBB], lalu kirim pesan terpisah dan akhiri dengan ,end.', 'Background: white, black, red, blue, green, yellow, purple, orange. Default -style square dan -bg white.', 'Lampirkan gambar/GIF pada pesan untuk menjadikannya ikon tengah QR. Caption tetap menjadi isi QR.'],
  status: ['Format: ,status atau ,status bot', ',status menampilkan server ringkas. ,status bot menampilkan destination, scheduler, changedmsg, statussave, dan warning nama grup duplikat.'],
  serverinfo: ['Format: ,serverinfo', 'Menampilkan spesifikasi server lengkap: OS, CPU, RAM, disk, network, Node.js, dan proses bot.'],
  topdf: ['Format: ,topdf [-name "nama"] [-split] [-max-size 1MB | -target-size 2MB]', '-max-size: batas maksimum; -target-size: ukuran tepat, maksimal 100MB.', 'Target tepat dapat menambahkan padding tanpa meningkatkan kualitas. Kompresi PDF dapat mengubah teks menjadi gambar.', 'Nama berspasi wajib dikutip dalam mode flag. Jangan campur flag dengan format lama.', 'Legacy: ,topdf nama max 1MB, ,topdf split nama, dan ,topdf nama,1MB tetap didukung.', 'Kirim/reply media setelah sesi dimulai. Selesai pakai ,end. Batal pakai ,cancel.'],
  tovideo: ['Kirim/reply gambar, video, atau stiker: ,tovideo [-duration 3s] [-speed 0.25-4|-slow 1-4] [-format mp4|gif] [-q 1-100].', '-speed 2 mempercepat 2×; -slow 2 memperlambat 2× (video dan audio sumber). Tanpa duration, panjang hasil video menyesuaikan kecepatan; -duration ... tetap menentukan panjang hasil.', 'Potong template video dengan -start 5 dan/atau -end 12.', 'Jika mulai dari stiker, kirim gambar/video template yang sudah menampilkan stiker itu di dalam sesi.', 'Tanpa duration, gambar dibuat 5 detik dan video mengikuti durasi aslinya. Durasi dapat diubah selama sesi.', 'Audio stiker beraudio otomatis jadi musik jika belum ada audio lain.', 'Sesi menerima stiker WhatsApp, audio, atau teks: -duration 2m, -speed 2, -slow 2, -sync, -mute, -unmute, -vvol 50%, -mvol 50%, -q 80, -format gif.', 'Selesai: ,end atau ✅/👍/❤️ pada pesan sesi. Batal: ,cancel atau ❌/👎/❎.', 'Stiker harus terlihat pada sumber agar posisi, ukuran, dan rotasinya bisa dicocokkan. GIF WhatsApp tidak bersuara.'],
  stimpa: [
    'Reply stiker dengan ,stimpa. Edit gambar kanvas yang dikirim bot dan kirim kembali tanpa crop.',
    'Ganti audio dengan audio/VN/video/stiker beraudio, atau link mp3/sosmed. Potong audio link dengan ,stimpa <link> -start 1:05 -end 1:12.',
    'Di awal atau selama sesi, pakai -fx chipmunk, -fx deep, -fx earrape (level 2–5, misalnya -fx deep3), atau -fx off. -speed 2 dan -slow 2 mengubah tempo animasi dan audio.',
    'Pakai -q 1-99 saat membuka sesi untuk mengatur kualitas gambar dan audio.',
    'Selesaikan dengan ,end atau reaksi ✅/👍/❤️. Batalkan dengan ,cancel.'
  ],
  dl: ['Format: ,dl <link> [-mp3] [-start 1:05] [-end 1:12]', 'Pakai -mp3 untuk audio saja.', 'Potong dari lirik: ,dl <link> | <lirik> mulai dari baris lirik itu sampai selesai (atau sampai -end). Hanya untuk video/audio lagu yang liriknya ada di lrclib.net dan durasinya cocok dengan versi rilisnya.', 'Alias: ,yt, ,ig, ,tt. Bisa juga reply pesan yang berisi link.', 'Video maks 720p dan 64 MB. Carousel IG/TikTok foto dikirim semua (maks 10). File langsung dihapus dari server setelah terkirim.'],
  toimg: ['Format: ,toimg', 'Reply/kirim dokumen PDF, lalu bot mengirim tiap halaman sebagai gambar.'],
  note: ['Format: ,note list', 'Format: ,note add <judul> <teks>', 'Format: ,note get <id|judul>', 'Format: ,note del <id|judul>', 'Format: ,note rename <id|judul> <judul-baru>', 'Legacy: ,note <judul> <teks> dan ,note change tetap didukung.'],
  link: ['Format: ,link list', 'Format: ,link add <nama> <https://link>', 'Format: ,link get <id|nama>', 'Format: ,link del <id|nama>', 'Format: ,link rename <id|nama> <nama-baru>', 'Legacy: ,link <nama> <url> dan ,link change tetap didukung.'],
  save: ['Format: ,save <judul> [teks awal]', 'Format: ,save update <id|"judul lama"> ["judul baru"]', 'Saat update, bot menampilkan 2 isi terakhir dari save lama (jika tersedia). Kirim konten tambahan lalu ,end; isi lama tetap ada dan ID tidak berubah.'],
  load: ['Format: ,load', 'Format: ,load <id|judul>', 'Format: ,load del <id|judul>', 'Format: ,load rename <id|"judul lama"> <judul-baru>', 'Legacy: ,load change tetap didukung.'],
  remindme: [',remindme -duration <durasi> membuka listening teks/media/VN/lokasi.', 'Format: ,remindme <teks> -duration <durasi>', 'Unit: s = detik, m = menit, h = jam, d = hari.', 'Contoh: ,remindme cek server -duration 1h30m'],
  task: [',task record <target> -every <durasi> -count <jumlah>', ',task record <target> -every <durasi> -forever', 'Tambahkan -at <HH:MM> [-date DD/MM/YYYY] untuk waktu mulai WIB.', 'Pengiriman pertama setelah interval dari ,end; count adalah total kiriman.', 'Task gagal/hasil ambigu dipause; periksa sebelum ,task resume <id>. Resume melanjutkan item belum terkonfirmasi, yang mungkin sudah terkirim.', 'Format: ,task list', 'Format: ,task add <teks> -at <HH:MM>', 'Format: ,task add <teks> -at <HH:MM> -date DD/MM/YYYY', 'Format: ,task loop <teks> -at <HH:MM>', 'Format: ,task repeat <jumlah> <teks> -at <HH:MM>', 'Format: ,task record <target> -at <HH:MM> [-date DD/MM/YYYY] [-count <jumlah> | -forever]', 'Setelah record, kirim pesan bebas/media lalu ,end. ,cancel atau reaction ❌/👎/❎ membatalkan rekaman.', 'Format: ,task pause|stop <id>', 'Format: ,task resume <id>', 'Format: ,task del <id>', 'Legacy: ,ltask true|false|del <id> tetap didukung.'],
  wol: ['Format: ,wol list', 'Format: ,wol add <mac>', 'Format: ,wol wake <id|mac>', 'Format: ,wol del <id|mac>', 'Legacy: ,won, ,won save <mac>, ,won <id|mac>, dan ,won del <id|mac> tetap didukung.'],
  log: ['Format: ,log [-lines <baris>]', 'Default 30 baris, maksimal 80 baris.'],
  net: ['Format: ,net', 'Cek IP publik, DNS, HTTP latency, IP lokal, dan estimasi download kecil.'],
  services: ['Format: ,services', 'Menampilkan listener TCP/UDP yang terbuka, klasifikasi web/SSH/Samba/dll, IP lokal, IP NetBird, dan URL Tailscale.'],
  health: ['Format: ,health', 'Status teknis proses, tool, data count, scheduler, dan runtime file.'],
  info: ['Format: ,info <nomor>', 'Contoh: ,info 08123431212'],
  typing: ['Format: ,typing <nomor|nama-grup|jid>', 'Format: ,typing stop', 'Bisa aktif di beberapa target sekaligus. Status typing diperbarui terus dan dipulihkan setelah reconnect/restart sampai dihentikan manual.'],
  changedmsg: ['Format: ,changedmsg list|allow|del <id|nama-grup|jid>', 'DM dipantau default. Grup harus di-allow. Nama grup duplikat ditolak; pakai JID agar aman.'],
  config: ['Format: ,config, ,config get <key>, ,config set <key> <value>', 'Destination key menerima nama grup, JID, atau nomor. Grup disimpan sebagai JID + nama.'],
  statussave: ['Tambahkan nomor sekali: ,statussave add <nomor>. Status baru tersimpan otomatis ke tujuan aktif.',
    ',statussave — ringkasan auto-save dan tujuan', ',statussave list — daftar nomor dipantau',
    ',statussave list <nomor> atau ,statussave show <nomor> — tampilkan seluruh isi status aktif beserta caption asli di chat ini',
    ',statussave on / off — aktifkan/nonaktifkan auto-save', ',statussave del <nomor|id> — hapus nomor pemantauan',
    ',statussave setup — pilih tujuan grup atau server',
    'Lanjutan: ,statussave active [kontak] [-page <nomor>] untuk daftar metadata; ,statussave dump <id-status>|all <kontak> untuk arsip manual.',
    'Menampilkan status tidak mengubah tujuan arsip. Hanya status aktif yang diterima bot yang tersedia.'],
  backup: ['Format: ,backup', 'Backup data/ ke satu tujuan aktif. Pilih grup/server dengan ,setup backup.', ',backup auth: arsipkan sesi login WhatsApp (auth owner + semua worker) ke <storage.root>/auth-backup. Otomatis tiap hari bersama backup harian, simpan 14 terakhir.'],
  restore: ['Format: ,restore atau ,restore save', ',restore memulihkan seluruh data/. ,restore save hanya memulihkan koleksi save.', 'Kirim ZIP/semua part, lalu ,end. Pada restore save pilih semua atau beberapa save dengan angka; 0 kembali. Pilih timpa/gabung lalu ,confirm.'],
  anticall: ['Listening: ,anticall new, kirim teks/media/VN/lokasi, lalu ,end atau ✅/👍/❤️. Batal: ,cancel atau ❌/👎/❎.', 'Format: ,anticall', 'Format: ,anticall new|on|off', 'Format: ,anticall except list|add|del <nomor|id>'],
  allow: ['Format: ,allow here on|off', 'Format: ,allow all on|off', 'Legacy true|false tetap didukung.', 'Di worker hanya ,allow here on|off, maksimal 2 chat. Satu grup hanya bisa dibuka satu worker; allow here bot admin selalu didahulukan.'],
  admin: ['Format: ,admin list', 'Format: ,admin add <nomor>', 'Format: ,admin del <nomor|id>'],
  pause: ['Format: ,pause', 'Mem-pause command, session, scheduler, backup otomatis, changedmsg, statussave, dan anticall akun utama. Worker tetap berjalan.'],
  resume: ['Format: ,resume', 'Mengaktifkan lagi bot setelah ,pause.'],
  worker: [
    'Format: ,worker atau ,worker list',
    'Format: ,worker info <id|nomor>',
    'Format: ,worker session <id|nomor>, lalu ketik command di chat dengan nomor worker. Keluar: ,end atau ,worker exit',
    'Format: ,worker service list',
    'Format: ,worker service <id|nomor> <nama|off>',
    'Format: ,worker default <id|nomor> on|off (izinkan command default untuk worker yang memakai service)',
    'Format: ,worker key: key login Web UI service important (ditampilkan sekali)',
    'Format: ,worker key reset: buat key baru dan keluarkan semua login lama',
    'Format: ,worker delete <id|nomor>: hapus worker dari daftar (sesi & folder dihapus permanen)'
  ],
  jadibot: [
    'Format: ,jadibot atau ,jadibot -kode',
    'Permintaan dikirim ke admin. Setelah disetujui, QR (atau kode tautan) muncul di chat tempat kamu mengetik ,jadibot dan berlaku 60 detik.',
    'Satu nomor hanya bisa menjadi satu worker. Berhenti jadi worker: logout perangkat tertaut di WhatsApp.',
    'Admin: ,jadibot (QR) atau ,jadibot -kode <nomor calon worker> tanpa persetujuan. QR/kode langsung muncul di chat tempat command diketik.'
  ],
  test: [
    'Format: ,test (hanya admin lewat ,worker session pada worker dengan service audit)',
    'Worker membalas test dari nomornya sendiri di grup yang sama, atau di DM jika chat itu adalah DM dengan nomor worker.'
  ],
  cinta: [
    'Format: ,cinta (mulai sesi rekam pesan otomatis)',
    'Kirim teks, gambar, atau media lain lalu ,end atau ✅/👍/❤️ untuk simpan. Batal: ,cancel atau ❌/👎/❎.',
    'Format: ,cinta trigger <teks> (satu trigger per baris)',
    'Format: ,cinta emoji <emoji|-> (emoji reaksi bot pada pesan trigger)',
    'Format: ,cinta emojitrigger <emoji,emoji|-> (default 🥢): jika worker memberi reaksi emoji ini ke pesan mana pun di chat pribadi, pesan otomatis dikirim ke chat itu.',
    'Format: ,cinta log (jumlah pemakaian trigger dan siapa saja)',
    'Format: ,cinta info, ,cinta test, ,cinta reset'
  ],
  pull: ['Format: ,pull', 'Menjalankan git pull pada branch yang sedang aktif tanpa restart. Restart manual dengan ,restartbot agar perubahan dipakai.'],
  update: ['Format: ,update', 'Menjalankan git pull dan restart service dengan konfirmasi.'],
  restartbot: ['Format: ,restartbot', 'Keluar dari proses bot dengan konfirmasi agar supervisor bisa menyalakan ulang.'],
  clear: ['Format: ,clear', 'Membersihkan temp/ dengan konfirmasi.'],
  button: ['Format: ,button <pesan>', 'Tes tombol interaktif.'],
  end: ['Format: ,end', 'Selesaikan sesi aktif seperti save, PDF, QR, anticall, atau restore.'],
  cancel: ['Format: ,cancel', 'Batalkan sesi aktif atau konfirmasi pending.'],
  confirm: ['Format: ,confirm', 'Jalankan aksi yang sedang menunggu konfirmasi.']
};

const HELP_ICONS = {
  Game: '🎮',
  AI: '💬',
  Media: '🎨',
  Catatan: '📝',
  Reminder: '⏰',
  Server: '🖥️',
  Pengelolaan: '⚙️',
  Multiakun: '👥',
  Session: '🔄'
};

// ",note     Kelola note" -> "• `,note` — Kelola note"
function helpItemLine(text) {
  const [, name = '', rest = ''] = String(text).match(/^(\S+)\s+(.*)$/) || [];
  return name ? `• ${cmd(name)} — ${rest.trim()}` : `• ${text}`;
}

// Detail lines: "Format: ,x <y>" -> "▸ `,x <y>`"; anything else becomes a short bullet.
function helpDetailLine(text) {
  const format = String(text).match(/^Format(?: langsung| sesi)?:\s*(.+)$/i);
  if (format) return `▸ ${monoCommands(format[1])}`;
  const legacy = String(text).match(/^Legacy:\s*(.+)$/i);
  if (legacy) return replyHint(`Lama: ${legacy[1]}`.replace(/_/g, ''));
  return `• ${monoCommands(text)}`;
}

const WORKER_HELP_GIF_URL = 'https://media3.giphy.com/media/v1.Y2lkPTc5MGI3NjExOGp6amMwbWIxbzN5cmFndGxmZnRlcWUxbzh4ZWk4dG15b3RlMTVzNSZlcD12MV9pbnRlcm5hbF9naWZfYnlfaWQmY3Q9Zw/VW6Yu55U4tZtmwV0Nl/giphy.gif';
const WORKER_HELP_GIF_FILE = path.join(ROOT_DIR, 'data', 'worker-help.mp4');

// WhatsApp plays a "GIF" as a looping mp4, so the giphy clip is fetched as mp4
// (or converted from the gif with ffmpeg) once and cached on disk.
async function loadWorkerHelpGif() {
  if (state.workerHelpGif) return state.workerHelpGif;
  try {
    state.workerHelpGif = await fs.readFile(WORKER_HELP_GIF_FILE);
    return state.workerHelpGif;
  } catch { /* not cached yet */ }
  let buffer = null;
  const mp4 = await fetch(WORKER_HELP_GIF_URL.replace(/giphy\.gif$/, 'giphy.mp4'), { signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (mp4?.ok && /video\/mp4/.test(mp4.headers.get('content-type') || '')) buffer = Buffer.from(await mp4.arrayBuffer());
  if (!buffer && state.tools?.ffmpeg) {
    const gif = await fetch(WORKER_HELP_GIF_URL, { signal: AbortSignal.timeout(15000) });
    if (!gif.ok) throw new Error(`HTTP ${gif.status}`);
    const input = makeTempPath('help-gif', '.gif');
    const output = makeTempPath('help-gif', '.mp4');
    try {
      await fs.writeFile(input, Buffer.from(await gif.arrayBuffer()));
      await runTool(state.tools.ffmpeg, ['-y', '-i', input, '-movflags', 'faststart', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-an', output]);
      buffer = await fs.readFile(output);
    } finally {
      await cleanupFiles([input, output]);
    }
  }
  if (!buffer) throw new Error('Help GIF unavailable');
  await fs.writeFile(WORKER_HELP_GIF_FILE, buffer).catch(() => {});
  state.workerHelpGif = buffer;
  return buffer;
}

async function sendHelpGif(jid, caption) {
  try {
    await sendBotMessage(jid, { video: await loadWorkerHelpGif(), gifPlayback: true, mimetype: 'video/mp4', caption });
    return true;
  } catch (error) {
    await logger.warn('Worker help GIF failed', { error: error.message });
    return false;
  }
}

// Examples only use commands this chat can actually run (a worker has no ,task, for instance).
function helpExamples(jid, context) {
  const visible = HELP_SECTIONS
    .map((section) => ({ title: section.title, items: section.items.filter((item) => canShowHelpItem(item.name, jid, context)) }))
    .filter((section) => section.items.length);
  const names = visible.flatMap((section) => section.items.map((item) => item.name));
  const preferred = ['task', 'dl', 'stimpa', 's', 'tovideo'].find((name) => names.includes(name)) || names[0];
  const examples = preferred ? [`${COMMAND_PREFIX}help ${preferred}`] : [];
  if (visible[0]) examples.push(`${COMMAND_PREFIX}help ${visible[0].title.toLowerCase()}`);
  return examples.join(' · ');
}

async function handleHelp(jid, command, context) {
  let query = command?.rawArgs?.trim() || '';
  if (query.startsWith(COMMAND_PREFIX)) query = query.slice(COMMAND_PREFIX.length).trim();
  query = query.toLowerCase();
  if (query) {
    await handleHelpDetail(jid, query, context);
    return;
  }
  const lines = [`🤖 *${BOT_NAME}*`, replyHint('Pilih command di bawah. Detail: ,help <command>')];
  for (const section of HELP_SECTIONS) {
    const items = section.items.filter((item) => canShowHelpItem(item.name, jid, context));
    if (items.length) lines.push('', `${HELP_ICONS[section.title] || '•'} *${section.title}*`, items.map((item) => cmd(`${COMMAND_PREFIX}${item.name}`)).join('  '));
  }
  lines.push('', replyHint(`Contoh: ${helpExamples(jid, context)}`));
  const gif = await sendHelpGif(jid, lines.join('\n'));
  if (!gif) await sendText(jid, lines.join('\n'));
  await logger.info('Help sent', { jid, gif });
}

async function handleHelpDetail(jid, query, context) {
  const section = HELP_SECTIONS.find((item) => item.title.toLowerCase() === query);
  if (section) {
    const items = section.items.filter((item) => canShowHelpItem(item.name, jid, context));
    await sendText(jid, [
      `${HELP_ICONS[section.title] || '•'} *${section.title}*`,
      '',
      ...items.map((item) => helpItemLine(item.text)),
      '',
      replyHint(`Detail: ${COMMAND_PREFIX}help <command>`)
    ].join('\n'));
    return;
  }

  const allNames = [...new Set([
    ...HELP_SECTIONS.flatMap((section) => section.items.map((item) => item.name)),
    ...Object.keys(HELP_DETAILS),
    ...Object.keys(HELP_ALIASES)
  ])];
  const normalizedQuery = HELP_ALIASES[query] || query;
  const exact = allNames.map((name) => HELP_ALIASES[name] || name).find((name) => name === normalizedQuery);
  if (exact) {
    if (!canShowHelpItem(exact, jid, context)) {
      await sendText(jid, `🔒 ${cmd(`${COMMAND_PREFIX}${exact}`)} tidak tersedia untuk akses kamu.`);
      return;
    }
    const brief = HELP_SECTIONS.flatMap((section) => section.items).filter((item) => item.name === exact).map((item) => item.text);
    const detail = HELP_DETAILS[exact] || brief;
    const summary = brief.map((item) => item.replace(/^\S+\s+/, '')).join(' ');
    await sendText(jid, [
      `📖 *${COMMAND_PREFIX}${exact}*${summary ? ` — ${summary}` : ''}`,
      '',
      ...detail.map(helpDetailLine)
    ].join('\n'));
    return;
  }
  const matches = allNames
    .map((name) => HELP_ALIASES[name] || name)
    .filter((name) => name.startsWith(normalizedQuery) && canShowHelpItem(name, jid, context))
    .filter((name, index, names) => names.indexOf(name) === index)
    .sort();
  if (!matches.length) {
    await sendText(jid, `🔎 Tidak ada help untuk "${query}". Lihat semua: ${cmd(`${COMMAND_PREFIX}help`)}`);
    return;
  }
  await sendText(jid, [
    `🔎 *Mungkin maksudnya:*`,
    ...matches.map((name) => `• ${cmd(`${COMMAND_PREFIX}${name}`)}`)
  ].join('\n'));
}

function canShowHelpItem(commandName, jid, context) {
  if (context?.workerPublic) return workerPublicCommandAllowed(currentWorker(), commandName);
  if (['cinta', 'test'].includes(commandName) && !workerScope.getStore()) return false;
  return Boolean(state.commandAccess?.canUseAs(commandName, jid, context?.actorJid, { owner: context?.isOwner }));
}

async function handleStatus(jid) {
  const mem = process.memoryUsage();
  const disk = await getDiskInfo(ROOT_DIR);
  const diskText = disk
    ? `${formatBytes(disk.used)} used / ${formatBytes(disk.size)} (${formatBytes(disk.free)} free) on ${disk.source}`
    : 'unavailable';
  await sendText(jid, [
    'Status server:',
    `Bot: ${isBotEnabled() ? 'on' : 'off'}`,
    `Platform: ${process.platform} ${process.arch}`,
    `Hostname: ${os.hostname()}`,
    `Uptime OS: ${formatDuration(os.uptime())}`,
    `Uptime bot: ${formatDuration(process.uptime())}`,
    `Load: ${getLoadAverageText()}`,
    `RAM: ${formatBytes(os.totalmem() - os.freemem())} used / ${formatBytes(os.totalmem())}`,
    `Disk: ${diskText}`,
    `Node: ${process.version}`,
    `Process RAM: RSS ${formatBytes(mem.rss)}, heap ${formatBytes(mem.heapUsed)}/${formatBytes(mem.heapTotal)}`,
    `Time: ${new Date().toLocaleString()}`
  ].join('\n'));
}

async function handleStatusBot(jid) {
  const botState = state.botState?.snapshot() || { enabled: true };
  const access = state.commandAccess?.snapshot() || { all: false, chatCount: 0, adminCount: 0 };
  const changed = state.changedMessages?.snapshot() || { allowedCount: 0, indexCount: 0 };
  const statusSave = state.statusSave?.snapshot() || { count: 0 };
  const changedSettings = state.runtimeConfig?.changedmsgSettings?.() || { enabled: true };
  const statusSettings = state.runtimeConfig?.statussaveSettings?.() || { enabled: true };
  const warnings = await botStatusWarnings();
  await sendText(jid, [
    `${BOT_NAME} bot status:`,
    `Bot: ${botState.enabled ? 'on' : 'off'}`,
    `Public access: all=${Boolean(access.all)}, chats=${access.chatCount || 0}, admins=${access.adminCount || 0}`,
    `Schedulers: task=${state.scheduler?.isRunning?.() ? 'running' : 'stopped'}, remind=${state.reminderScheduler?.isRunning?.() ? 'running' : 'stopped'}, backup=${state.backupScheduler?.isRunning?.() ? 'running' : 'stopped'}`,
    `Dest logs: ${formatDestinationLine('logs')}`,
    `Dest changedmsg: ${formatDestinationLine('changedmsg')}`,
    `Dest saved: ${formatDestinationLine('saved')}`,
    `Dest backup: ${formatDestinationLine('backup')}`,
    `Dest errors: ${formatDestinationLine('errors')}`,
    `Changedmsg: ${changedSettings.enabled ? 'aktif' : 'nonaktif'}, group allowlist=${changed.allowedCount || 0}, index=${changed.indexCount || 0}`,
    `Statussave: ${statusSettings.enabled ? 'aktif' : 'nonaktif'}, nomor=${statusSave.count || 0}`,
    warnings.length ? '' : null,
    warnings.length ? 'Warning:' : null,
    ...warnings.map((warning) => `- ${warning}`)
  ].filter((line) => line != null).join('\n'));
}

async function botStatusWarnings() {
  const warnings = [];
  for (const duplicate of state.chatDirectory.groupDuplicates()) {
    warnings.push(`Nama grup "${duplicate.name}" duplikat: ${duplicate.jids.map(shortJid).join(', ')}`);
  }

  for (const name of ['logs', 'changedmsg', 'saved', 'backup']) {
    try {
      if (state.runtimeConfig.storageTarget(name === 'saved' ? 'statussave' : name).mode === 'local') continue;
      const destination = resolveConfiguredDestination(name);
      if (destination.jid.endsWith('@g.us') && !state.chatDirectory.hasJid(destination.jid)) {
        warnings.push(`Destination ${name} belum ada di cache grup: ${shortJid(destination.jid)}`);
      }
      const currentName = state.chatDirectory.nameFor(destination.jid);
      if (currentName && destination.savedName && currentName !== destination.savedName) {
        warnings.push(`Destination ${name} tersimpan sebagai "${destination.savedName}", nama sekarang "${currentName}".`);
      }
    } catch (error) {
      warnings.push(`Destination ${name} belum valid: ${error.message}`);
    }
  }

  const changedSettings = state.runtimeConfig?.changedmsgSettings?.() || { enabled: false };
  const statusSettings = state.runtimeConfig?.statussaveSettings?.() || { enabled: false };
  if (changedSettings.enabled) {
    for (const name of ['logs', 'changedmsg']) {
      try {
        storageTarget(name);
      } catch {
        warnings.push(`Changedmsg aktif tapi dest.${name} belum valid.`);
      }
    }
  }
  if (statusSettings.enabled) {
    try {
      storageTarget('statussave');
    } catch {
      warnings.push('Statussave aktif tapi dest.saved belum valid.');
    }
  }
  return [...new Set(warnings)];
}

function activeSessionType(jid) {
  if (state.saveRecorder?.has(jid)) return 'save';
  if (state.taskRecorder?.has(jid)) return 'rekam task';
  if (state.anticall?.has(jid)) return 'anticall';
  if (state.cintaRecorder?.has(jid)) return 'cinta';
  if (state.pdfSessions?.has(jid)) return 'PDF';
  if (state.toVideoSessions?.has(jid)) return 'video';
  if (state.stimpaSessions?.has(jid)) return 'stimpa';
  if (state.qrSessions?.has(jid)) return 'QR';
  if (state.restoreSessions?.has(jid)) return 'restore';
  return null;
}

function activeSessionActorMatches(jid, actorJid) {
  if (state.saveRecorder?.has(jid)) return state.saveRecorder.isActor(jid, actorJid);
  if (state.taskRecorder?.has(jid)) return state.taskRecorder.isActor(jid, actorJid);
  if (state.anticall?.has(jid)) return state.anticall.isActor(jid, actorJid);
  if (state.cintaRecorder?.has(jid)) return state.cintaRecorder.isActor(jid, actorJid);
  if (state.pdfSessions?.has(jid)) return state.pdfSessions.isActor(jid, actorJid);
  if (state.toVideoSessions?.has(jid)) return state.toVideoSessions.isActor(jid, actorJid);
  if (state.stimpaSessions?.has(jid)) return state.stimpaSessions.isActor(jid, actorJid);
  if (state.qrSessions?.has(jid)) return state.qrSessions.isActor(jid, actorJid);
  if (state.restoreSessions?.has(jid)) return state.restoreSessions.isActor(jid, actorJid);
  return true;
}

function activeSessionOwnerJid(jid) {
  const promptActor = state.sessionPrompts.get(jid)?.actorJid;
  if (promptActor) return promptActor;
  for (const session of [state.saveRecorder?.sessions?.get(jid), state.taskRecorder?.sessions?.get(jid),
    state.anticall?.sessions?.get(jid), state.cintaRecorder?.sessions?.get(jid), state.pdfSessions?.get(jid), state.toVideoSessions?.get(jid),
    state.stimpaSessions?.get(jid), state.qrSessions?.get(jid), state.restoreSessions?.sessions?.get(jid)]) {
    if (session?.actorJid) return session.actorJid;
  }
  return null;
}

function isSessionController(jid, actorJid, isOwner = false) {
  return Boolean(activeSessionType(jid) && (isOwner || state.commandAccess?.isAdmin(actorJid)));
}

function sessionControlActor(jid, actorJid, isOwner = false) {
  return isSessionController(jid, actorJid, isOwner) ? activeSessionOwnerJid(jid) || actorJid : actorJid;
}

function assertNoActiveSession(jid) {
  const active = activeSessionType(jid);
  if (active) throw new UserInputError(`Masih ada sesi ${active} aktif. Selesaikan dengan ,end atau batalkan dengan ,cancel.`);
}

function hasAnyTempSession() {
  return Boolean(
    state.saveRecorder?.sessions?.size
    || state.taskRecorder?.sessions?.size
    || state.anticall?.sessions?.size
    || state.cintaRecorder?.sessions?.size
    || state.pdfSessions?.count()
    || state.toVideoSessions?.count()
    || state.stimpaSessions?.count()
    || state.qrSessions?.count()
    || state.restoreSessions?.count()
  );
}

async function requestConfirmation(jid, actorOrAction, maybeAction = null) {
  const actorJid = maybeAction ? actorOrAction : jid;
  const action = maybeAction || actorOrAction;
  state.confirmStore.set(jid, actorJid, action);
  const sent = await sendText(jid, [
    `Konfirmasi diperlukan: ${action.title}`,
    action.description,
    '',
    'Ketik ,confirm untuk lanjut atau ,cancel untuk batal. Bisa juga reaction ✅/👍/❤️ untuk confirm atau ❌/👎/❎ untuk cancel.'
  ].filter(Boolean).join('\n'));
  registerConfirmationPrompt(sent.key, jid, actorJid);
}

let promptSaveQueue = Promise.resolve();
function rememberPromptKey(key) {
  if (!key?.remoteJid || !key?.id) return;
  const prompts = state.reactionActions.prompts;
  const promptKeysFile = state.promptKeysFile;
  prompts.add(`${key.remoteJid}:${key.id}`);
  promptSaveQueue = promptSaveQueue.then(() => atomicJson(promptKeysFile, [...prompts])).catch((error) => logger.error('Prompt persistence failed', { error: error.message }));
}

function registerConfirmationPrompt(messageKey, jid, actorJid) {
  rememberPromptKey(messageKey);
  state.reactionActions.register(messageKey, {
    actorJid,
    scope: `confirm:${jid}:${actorJid}`,
    onConfirm: async () => handleConfirm(jid, actorJid),
    onCancel: async () => {
      if (state.confirmStore.cancel(jid, actorJid)) await sendText(jid, botText('Konfirmasi dibatalkan.'));
    }
  });
}

async function handleConfirm(jid, actorJid = jid) {
  const action = state.confirmStore.take(jid, actorJid);
  if (!action) {
    await sendText(jid, botText('Tidak ada aksi yang menunggu konfirmasi, atau waktunya sudah habis.'));
    return;
  }
  // Keep one evolving message: the "Menjalankan: X" line is edited into the result by handlers
  // that accept the key, so a confirmed action no longer leaves two messages in the chat.
  const progress = await sendText(jid, botText(`Menjalankan: ${action.title}`));
  await action.execute(progress?.key);
}

function registerSessionPrompt(messageKey, jid, actorJid) {
  state.sessionPrompts.set(jid, { key: messageKey, actorJid, lastActivity: Date.now() });
  rememberPromptKey(messageKey);
  state.reactionActions.register(messageKey, {
    actorJid,
    scope: `session:${jid}:${actorJid}`,
    ttlMs: 30 * 60 * 1000,
    onConfirm: async () => (tracksProgress(jid, 'end')
      ? withReactionProgress(jid, messageKey, () => handleEndSession(jid, actorJid))
      : handleEndSession(jid, actorJid)),
    onCancel: async () => handleCancelByJid(jid, actorJid)
  });
}

async function listeningProgress(jid, recorded) {
  const prompt = state.sessionPrompts.get(jid);
  if (!prompt || !recorded) return;
  prompt.lastActivity = Date.now();
  const action = state.reactionActions.get(prompt.key, prompt.actorJid);
  if (action) action.expiresAt = Date.now() + 30 * 60 * 1000;
  await editText(jid, prompt.key, [`🎙️ *Merekam* · ${recorded.count} item`, `• Terakhir: ${recorded.type}`, '', SESSION_FOOTER].join('\n'));
}

async function expireListeningSessions() {
  for (const [jid, prompt] of state.sessionPrompts) {
    if (!activeSessionType(jid)) { state.sessionPrompts.delete(jid); continue; }
    if (Date.now() - prompt.lastActivity < 30 * 60 * 1000) continue;
    await cancelActiveSessionByJid(jid, prompt.actorJid);
    state.reactionActions.clearScope(`session:${jid}:${prompt.actorJid}`);
    state.sessionPrompts.delete(jid);
  }
}

function listScope(kind) {
  return `list:${kind}`;
}

function invalidateListKind(kind) {
  state.reactionActions.clearScope(listScope(kind));
}

async function sendReactionList(jid, actorJid, kind, items, options) {
  invalidateListKind(kind);
  if (!items.length) {
    await sendText(jid, options.emptyText);
    return;
  }
  for (const item of items) {
    const sent = await sendText(jid, `${options.formatItem(item)}\nReact ❌/👎/❎ untuk hapus.`);
    rememberPromptKey(sent.key);
    state.reactionActions.register(sent.key, {
      actorJid,
      scope: listScope(kind),
      onCancel: async () => requestConfirmation(jid, actorJid, {
        title: options.deleteTitle(item),
        description: options.deleteDescription || 'Item ini akan dihapus permanen.',
        execute: async () => {
          const text = await options.deleteItem(item);
          invalidateListKind(kind);
          await sendText(jid, text);
        }
      })
    });
  }
}

function resolveDestinationInput(input, actorJid = null, options = {}) {
  const result = state.chatDirectory.resolve(input);
  if (!result.ok) {
    if (result.reason === 'ambiguous') {
      throw new UserInputError([
        `Nama "${input}" cocok ke lebih dari satu chat. Pakai JID salah satu target:`,
        ...result.candidates.map((item) => `- ${item.currentName || item.savedName} (${item.jid})`)
      ].join('\n'));
    }
    throw new UserInputError(`Target "${input}" tidak ditemukan di cache chat bot. Kirim pesan di chat target dulu atau pakai JID/nomor.`);
  }
  if (options.requireGroup && !result.item.jid.endsWith('@g.us')) {
    throw new UserInputError('Target harus grup. Pakai nama grup atau JID grup.');
  }
  return {
    jid: result.item.jid,
    savedName: result.item.currentName || result.item.savedName || input,
    input: String(input || '').trim(),
    type: result.item.type,
    updatedAt: new Date().toISOString(),
    updatedBy: actorJid || null,
    addedBy: actorJid || null
  };
}

function resolveConfiguredDestination(name) {
  const value = state.runtimeConfig?.destination(name);
  if (name === 'errors' && typeof value !== 'object') throw new SetupRequiredError('errors');
  if (!value) throw new UserInputError(`Destination ${name} belum diset. Gunakan ,config set dest.${name} <group|nomor>.`);
  if (typeof value === 'object' && value.jid) return value;
  return resolveDestinationInput(String(value || name), null);
}

function destinationJid(name) {
  return resolveConfiguredDestination(name).jid;
}

function formatDestinationLine(name) {
  try {
    if (name !== 'errors') { const target = state.runtimeConfig.storageTarget(name === 'saved' ? 'statussave' : name); if (target.mode === 'local') return `${name}: local ${target.path}`; }
    const destination = resolveConfiguredDestination(name);
    const currentName = state.chatDirectory.nameFor(destination.jid);
    const renameWarning = currentName && destination.savedName && currentName !== destination.savedName
      ? `, sekarang "${currentName}"`
      : '';
    const knownText = destination.jid.endsWith('@g.us') && !state.chatDirectory.hasJid(destination.jid)
      ? ', warning: JID belum ada di cache'
      : '';
    return `${name}: ${destination.savedName || currentName || destination.jid} (${shortJid(destination.jid)}${renameWarning}${knownText})`;
  } catch (error) {
    return `${name}: belum valid (${error.message})`;
  }
}

function shortJid(jid) {
  const text = String(jid || '');
  if (text.length <= 24) return text;
  return `${text.slice(0, 13)}...${text.slice(-8)}`;
}

function formatStoredChatItem(item) {
  const currentName = state.chatDirectory.nameFor(item.jid);
  const warnings = [];
  if (currentName && item.savedName && currentName !== item.savedName) warnings.push(`nama sekarang "${currentName}"`);
  const duplicate = state.chatDirectory.groupDuplicates()
    .find((group) => group.jids.some((jid) => sameJid(jid, item.jid)));
  if (duplicate) warnings.push('nama grup duplikat');
  return `#${item.id} - ${item.savedName} (${shortJid(item.jid)})${warnings.length ? ` [warning: ${warnings.join(', ')}]` : ''}`;
}

async function hydrateConfiguredDestinations() {
  if (!state.runtimeConfig) return;
  for (const key of ['dest.logs', 'dest.changedmsg', 'dest.saved', 'dest.backup']) {
    const current = state.runtimeConfig.get(key);
    if (!current || typeof current !== 'string') continue;
    const result = state.chatDirectory.resolve(current);
    if (!result.ok) {
      await logger.warn('Destination hydration skipped', {
        key,
        value: current,
        reason: result.reason,
        candidates: result.candidates?.map((item) => item.jid)
      });
      continue;
    }
    await state.runtimeConfig.setDestination(key, {
      ...result.item,
      input: current,
      updatedBy: 'auto'
    });
  }
}

async function handleHealth(jid) {
  const mem = process.memoryUsage();
  const disk = await getDiskInfo(ROOT_DIR);
  const diskText = disk
    ? `${formatBytes(disk.used)} / ${formatBytes(disk.size)} used, ${formatBytes(disk.free)} free (${disk.source})`
    : 'unavailable';
  const [saved, notes, links, reminders, tasks, wolItems] = await Promise.all([
    listSaved(),
    listNotes(),
    listLinks(),
    listReminders(),
    listTasks(),
    listWol()
  ]);
  const targetJid = state.chatDirectory.findByName(PRIMARY_TARGET_NAME);
  const anticall = state.anticall?.snapshot() || { enabled: false, entryCount: 0, hasMessage: false };
  const botState = state.botState?.snapshot() || { enabled: true };
  const access = state.commandAccess?.snapshot() || { all: false, chatCount: 0, adminCount: 0 };
  await sendText(jid, [
    `${BOT_NAME} health`,
    `Bot: ${botState.enabled ? 'on' : 'off'}`,
    `PID: ${process.pid}`,
    `Platform: ${process.platform} ${process.arch}`,
    `Node: ${process.version}`,
    `Uptime bot: ${formatDuration(process.uptime())}`,
    `Uptime OS: ${formatDuration(os.uptime())}`,
    `Load: ${getLoadAverageText()}`,
    `Memory RSS: ${formatBytes(mem.rss)}`,
    `Memory heap: ${formatBytes(mem.heapUsed)} / ${formatBytes(mem.heapTotal)}`,
    `External: ${formatBytes(mem.external)}`,
    `Disk: ${diskText}`,
    `Tools: ffmpeg=${Boolean(state.tools.ffmpeg)}, ffprobe=${Boolean(state.tools.ffprobe)}, office=${Boolean(state.tools.office)}, pdftoppm=${Boolean(state.tools.pdftoppm)}, magick=${Boolean(state.tools.magick)}`,
    `Data counts: save=${saved.length}, note=${notes.length}, link=${links.length}, task=${tasks.length}, remind=${reminders.length}, wol=${wolItems.length}`,
    `Sessions: save=${state.saveRecorder?.sessions?.size || 0}, anticall=${state.anticall?.sessions?.size || 0}, pdf=${state.pdfSessions?.count() || 0}, video=${state.toVideoSessions?.count() || 0}, stimpa=${state.stimpaSessions?.count() || 0}, qr=${state.qrSessions?.count() || 0}, restore=${state.restoreSessions?.count() || 0}, confirm=${state.confirmStore.count()}`,
    `Anticall: ${anticall.enabled ? 'aktif' : 'nonaktif'}, pesan=${anticall.hasMessage ? `${anticall.entryCount} item` : 'belum ada'}, exception=${anticall.exceptionCount || 0}`,
    `Public command access: all=${Boolean(access.all)}, chats=${access.chatCount || 0}, admins=${access.adminCount || 0}`,
    `Schedulers: task=${state.scheduler?.isRunning?.() ? 'running' : 'stopped'}, remind=${state.reminderScheduler?.isRunning?.() ? 'running' : 'stopped'}, backup=${state.backupScheduler?.isRunning?.() ? 'running' : 'stopped'}`,
    `Target ${PRIMARY_TARGET_NAME}: ${targetJid || 'not found'}`,
    `Backup part size: ${formatBytes(state.runtimeConfig?.backupPartSizeBytes?.() || 0)}`,
    `Runtime files: ${[TASKS_FILE, NOTES_FILE, LINKS_FILE, REMINDERS_FILE, WOL_FILE, ANTICALL_FILE, BOT_STATE_FILE].map((file) => path.basename(file)).join(', ')}`,
    `Time: ${new Date().toLocaleString()}`
  ].join('\n'));
}

function importantStickerLink(url) {
  return parseImportantMediaLink(url, {
    port: IMPORTANT_PORT,
    hosts: [os.hostname(), IMPORTANT_HOST, TAILSCALE_HOSTNAME,
      ...(ownerState.important?.web?.hosts || []).flatMap(({ ip, name }) => [ip, name])]
  });
}

function isStickerAdmin(message, context) {
  const key = message.key;
  const alternate = key.remoteJid?.endsWith('@g.us') ? key.participantAlt : key.remoteJidAlt;
  return context.isAdmin || (!key.fromMe && Boolean(ownerState.commandAccess?.isAdmin(alternate)));
}

function canUseArchivedSticker(message, context) {
  const { remoteJid: jid, remoteJidAlt } = message.key;
  const self = ownerAccountJids();
  return canUseImportantMediaLink({
    jid, isOwner: context.isOwner, isAdmin: isStickerAdmin(message, context),
    isSelfChat: [jid, remoteJidAlt].some((address) => address && self.includes(jidNormalizedUser(address))),
    isWorker: Boolean(workerScope.getStore())
  });
}

async function readArchivedStickerMedia(link) {
  const buffer = isImportantWorker(link.workerId)
    ? await state.important?.store.readMedia(link.workerId, link.mediaId)
    : null;
  if (!buffer) throw new UserInputError('Media Important tidak ditemukan atau sudah dihapus.');
  if (buffer.length > IMPORTANT_MAX_MEDIA_BYTES) throw new UserInputError('File media Important terlalu besar.');
  return saveBufferToTemp(buffer, 'important-sticker');
}

async function handleSticker(message, command, context) {
  const jid = message.key.remoteJid;
  const { url, range, audio, sb, music, waifu, options } = parseStickerCommand(command.rawArgs, {
    defaultAuthor: DEFAULT_STICKER_AUTHOR, defaultTitle: null
  });
  const withAudio = audio || Boolean(options.effect);
  const archived = importantStickerLink(url);
  if (archived && !canUseArchivedSticker(message, context)) {
    throw new UserInputError('Link Important hanya bisa dipakai owner di chat sendiri atau admin bot lewat DM.');
  }

  let media = null;
  try {
    // ,s -waifu <genre>: the picture is a random one from ,waifu instead of the replied media.
    media = waifu ? await downloadAnime(message, context, waifu) : await downloadQuotedOrOwnMedia(state.sock, message, 'sticker-source');
    if (sb) {
      if (!media) throw new UserInputError('Reply gambar/video/stiker lalu pakai -sb <kata kunci>.');
      return await withStickerProgress(async () => {
        const { url: sbUrl } = await searchSfx(sb);
        currentProgress().update(20);
        return withStickerLinkAudio(sbUrl, { range, speed: options.speed }, (audioSource) =>
          makeStickerFromSource(jid, media, options, { audioSource }));
      });
    }
    // ,s -m <judul>: the sound is the song ,m would send (YouTube Music / YouTube), cut to the
    // sticker length; -start/-end pick the part of the song.
    if (music) {
      if (!media) throw new UserInputError('Reply gambar/video/stiker lalu pakai -m <judul lagu>.');
      return await withStickerProgress(async () => {
        const [song] = await searchMusic(state.tools, music);
        currentProgress().update(20);
        return withStickerLinkAudio(song.url, { range, speed: options.speed }, (audioSource) =>
          makeStickerFromSource(jid, media, options, { audioSource }));
      });
    }
    if (media && url && withAudio) {
      return await withStickerProgress(async () => {
        if (archived) {
          const audio = await readArchivedStickerMedia(archived);
          try {
            return await makeStickerFromSource(jid, media, options, { audioSource: { ...audio, ...range } });
          } finally {
            await cleanupFiles([audio.path]);
          }
        }
        return withStickerLinkAudio(url, { range, speed: options.speed }, (audioSource) =>
          makeStickerFromSource(jid, media, options, { audioSource }));
      });
    }
    const instagram = !media && instagramPostUrl(url);
    if (instagram) {
      await withStickerProgress(() =>
        withInstagramStickerMedia(state.tools, instagram, {}, async (files) => {
          let sent = 0;
          let hadVideo = false;
          const skipped = [];
          for (const [index, item] of files.entries()) {
            try {
              const source = { ...item, type: item.kind === 'video' ? 'videoMessage' : 'imageMessage' };
              if (item.kind === 'video') { hadVideo = true; source.crop = await detectBlackBars(state.tools, source.path); }
              // When the sticker should have sound, a video item must really carry audio;
              // photos never do, so they stay optional and just become silent stickers.
              await makeStickerFromSource(jid, source, options, {
                withAudio, range, optionalAudio: !(withAudio && item.kind === 'video')
              });
              sent++;
            } catch (error) {
              if (!(error instanceof UserInputError) || files.length === 1) throw error;
              skipped.push(`Item ${index + 1}: ${error.message}`);
            }
          }
          if (!sent) throw new UserInputError(skipped[0] || 'Media Instagram gagal dijadikan stiker.');
          const notes = [...skipped];
          // The user asked for sound but the post only yielded photos (no video, or a
          // Reel/video that needs login) — say so instead of quietly sending a mute sticker.
          if (withAudio && !hadVideo) {
            notes.push('Postingan Instagram ini tidak punya video beraudio yang bisa diambil (hanya foto, atau videonya butuh login). Isi INSTAGRAM_COOKIES_FILE di server untuk postingan yang butuh login.');
          }
          if (notes.length) await sendText(jid, userErrorText(notes.join('\n')));
          return sent;
        }));
      return;
    }
    if (!media && isSocialUrl(url)) {
      await withStickerProgress(async () => {
        const convert = async (clip, clipRange = null) => {
          clip.crop = await detectBlackBars(state.tools, clip.path);
          await makeStickerFromSource(jid, clip, options, { withAudio, range: clipRange });
        };
        return withSocialClip(state.tools, url, stickerSocialSection(range, options.speed), (clip) =>
          convert(clip, range ? { startSec: 0, endSec: range.endSec === undefined ? undefined : mediaRangeLength(range) } : null));
      });
      return;
    }
    if (!media && archived) media = await readArchivedStickerMedia(archived);
    if (!media && url) media = await downloadUrlMedia(url, 'sticker-url');
    if (!media) throw new UserInputError('Kirim/reply media, atau sertakan link media / TikTok / IG / YouTube.');
    await makeStickerFromSource(jid, media, options, { withAudio, range });
  } finally {
    await cleanupFiles([media?.path]);
  }
}

function stickerClipSeconds(speed = 1) {
  return Math.ceil(STICKER_DURATION_SECONDS * Math.max(1, speed)) + 2;
}

function stickerSocialSection(range, speed) {
  return {
    startSec: range?.startSec ?? 0,
    seconds: Math.min(stickerClipSeconds(speed), mediaRangeLength(range)),
    exact: Boolean(range)
  };
}

// Progress is the reaction on the command (see withReactionProgress); errors reach handleFailure.
async function withStickerProgress(action) {
  currentProgress().update(10);
  await action();
}

async function makeStickerFromSource(jid, media, options, {
  withAudio = false, audioSource = null, optionalAudio = false, range = null
} = {}) {
  if (!['stickerMessage', 'imageMessage', 'videoMessage'].includes(media.type) &&
      !/^(image|video)\//i.test(media.mimetype || '')) {
    throw new UserInputError('Pakai gambar, video, atau stiker sebagai sumber visual.');
  }
  const tools = state.tools;
  currentProgress().update(30);
  withCachedStickerAudio(media);
  const fromSticker = stickerAudioOf(media);
  const fromVideo = !audioSource && !fromSticker && withAudio && isVideoSourceMedia(media);
  if (withAudio && !audioSource && !fromSticker && !fromVideo && !optionalAudio) {
    throw new UserInputError('Pakai video atau stiker yang punya audio, atau sertakan link audio dengan ,s -audio <link>.');
  }

  let downloadedAudio = null;
  let audio = null;
  try {
    const animated = await isAnimatedMedia(media);
    const speed = options.speed ?? 1;
    let audioInput = audioSource || (fromVideo ? { ...media, ...range } : null);
    if (fromSticker && !audioInput && range) {
      downloadedAudio = await downloadStickerAudio(state.sock, media);
      if (!downloadedAudio) throw new UserInputError('Audio stiker tidak bisa diunduh.');
      audioInput = { ...downloadedAudio, ...range };
    }
    const audioStream = audioInput && tools.ffprobe
      ? await probeStickerStream(tools, audioInput.path, 'a:0')
      : null;
    if (audioInput && tools.ffprobe && !audioStream) {
      if (!optionalAudio) throw new UserInputError('Media tidak memiliki audio.');
      audioInput = null;
    }
    if (audioInput) mediaRangeLength(audioInput, audioStream?.seconds);
    if (range && !animated && !audioInput) throw new UserInputError('-start dan -end memerlukan media bergerak atau audio.');
    if (range && animated && range.startSec) {
      const seconds = await animatedStickerSeconds(media) ??
        (tools.ffprobe && (await probeStickerStream(tools, media.path, 'v:0'))?.seconds);
      mediaRangeLength(range, seconds);
    }
    currentProgress().update(50);
    const [stickerResult, audioResult] = await Promise.allSettled([
      makeSticker(media, { ...options, speed, ...range, animated, tools }),
      audioInput
        ? prepareStickerAudio(tools, audioInput.path, {
          ...options, speed, startSec: audioInput.startSec, endSec: audioInput.endSec
        })
        : fromSticker
          ? audioFromMedia(state.sock, tools, media, { ...options, speed })
          : null
    ]);
    if (audioResult.status === 'fulfilled') audio = audioResult.value;
    if (stickerResult.status === 'rejected') throw stickerResult.reason;
    if (audioResult.status === 'rejected') throw audioResult.reason;
    currentProgress().update(90);
    await sendStickerResult(jid, stickerResult.value, { isAnimated: animated, audio, strict: true });
  } finally {
    await cleanupFiles([audio?.path, downloadedAudio?.path]);
  }
}

function isVideoSourceMedia(media) {
  if (media?.type === 'videoMessage') return !media.node?.gifPlayback;
  return media?.type !== 'stickerMessage' && /^video\//i.test(media?.mimetype || '');
}

async function withStickerLinkAudio(url, { range, speed = 1 } = {}, use) {
  const useFull = (media) => use({ ...media, ...range });
  const instagram = instagramPostUrl(url);
  if (instagram) {
    return withInstagramStickerMedia(state.tools, instagram, {}, async (files) => {
      for (const media of files) {
        if (media.kind === 'video' && (await probeStickerStream(state.tools, media.path, 'a:0'))) return useFull(media);
      }
      throw new UserInputError('Media Instagram tidak memiliki audio.');
    });
  }
  if (isSocialUrl(url)) {
    return withSocialAudio(state.tools, url, stickerSocialSection(range, speed), (media) =>
      use({ ...media, startSec: 0, endSec: range?.endSec === undefined ? undefined : mediaRangeLength(range) }));
  }
  const media = await downloadUrlMedia(url, 'sticker-url-audio');
  try {
    if (!isAudioSourceMedia(media)) throw new UserInputError('Link harus berupa audio, video, atau postingan sosmed.');
    return await useFull(media);
  } finally {
    await cleanupFiles([media?.path]);
  }
}

async function handleQr(message, command, actorJid) {
  const jid = message.key.remoteJid;
  const options = parseQrArgs(command.rawArgs);
  if (!options.text) {
    assertNoActiveSession(jid);
    if (mediaNode(message)) {
      throw new UserInputError('Untuk memakai gambar/GIF sebagai ikon, sertakan isi pesan: ,qr <pesan>. Media pada pembuka sesi tidak menjadi ikon global.');
    }
    const session = state.qrSessions.start(jid, { ...options, actorJid });
    const sent = await sendText(jid, formatQrProgressMessage(session));
    session.progressKey = sent.key;
    registerSessionPrompt(sent.key, jid, actorJid);
    return;
  }

  let iconMedia = null;
  try {
    iconMedia = await downloadQrIcon(state.sock, message, 'qr-direct-icon');
    const image = await makeQrCode(options.text, {
      ...options,
      iconMedia,
      tools: state.tools
    });
    await sendBotMessage(jid, { image, mimetype: 'image/png' }, { quoted: message });
  } finally {
    await cleanupFiles([iconMedia?.path]);
  }
}

const SESSION_FOOTER = '✅ Selesai: `,end` atau ✅/👍/❤️\n✖️ Batal: `,cancel` atau ❌/👎/❎';

function formatQrProgressMessage(session) {
  return [
    `🔳 *Sesi QR* · ${session.items.length} pesan`,
    `• Style: ${session.style} · bg: ${session.background}`,
    replyHint('Kirim tiap isi QR sebagai pesan terpisah. Gambar/GIF jadi ikon tengah.'),
    '',
    SESSION_FOOTER
  ].join('\n');
}

async function maybeCollectQrItem(message, text) {
  const session = state.qrSessions.get(message.key.remoteJid);
  if (!session) return false;
  await state.qrSessions.add(state.sock, message, text);
  await editText(message.key.remoteJid, session.progressKey, formatQrProgressMessage(session));
  return true;
}

async function handleSmeme(message, command) {
  const jid = message.key.remoteJid;
  const smeme = parseSmemeArgs(command.rawArgs);
  let media = null;
  let audio = null;
  try {
    media = await downloadQuotedOrOwnMedia(state.sock, message, 'smeme-source');
    if (!media) throw new UserInputError('Reply image, GIF, video, atau sticker untuk memakai ,smeme.');
    const supportedDocument = media.type === 'documentMessage' && /^(image|video)\//i.test(media.mimetype || '');
    if (!['imageMessage', 'videoMessage', 'stickerMessage'].includes(media.type) && !supportedDocument) {
      throw new UserInputError('Smeme hanya mendukung image, GIF, video, atau sticker.');
    }
    const animated = await isAnimatedMedia(media);
    const sticker = await makeSmemeSticker(media, {
      author: DEFAULT_STICKER_AUTHOR,
      tools: state.tools,
      smeme
    });
    audio = await sourceStickerAudio(media, { quality: smeme.quality });
    await sendStickerResult(jid, sticker, { isAnimated: animated, audio });
  } finally {
    await cleanupFiles([media?.path, audio?.path]);
  }
}

async function handleReverseSticker(message, command) {
  const jid = message.key.remoteJid;
  let media = null;
  try {
    if (command.rawArgs.trim()) throw new UserInputError('Format: reply media/view-once lalu ketik ,resend tanpa parameter. Legacy ,rs tetap didukung.');
    media = await downloadQuotedOrOwnMedia(state.sock, message, 'reverse-source');
    if (!media) throw new UserInputError('Reply media/view-once untuk memakai ,resend. Legacy ,rs tetap didukung.');
    if (media.type === 'stickerMessage') {
      await sendReversedSticker(jid, media);
      return;
    }
    await sendDownloadedMedia(jid, media);
  } finally {
    await cleanupFiles([media?.path]);
  }
}

async function handleToImg(message) {
  const jid = message.key.remoteJid;
  let media = null;
  let images = [];
  try {
    media = await downloadQuotedOrOwnMedia(state.sock, message, 'toimg-source');
    if (!media) throw new UserInputError('Kirim/reply dokumen PDF untuk memakai ,toimg.');
    if (!isPdfFile(media.path, media.mimetype) && !isPdfFile(media.fileName, media.mimetype)) {
      throw new UserInputError('Untuk sekarang ,toimg hanya mendukung file PDF.');
    }
    await sendText(jid, botText('Mengubah PDF menjadi image...'));
    images = await pdfToImages(media.path, state.tools);
    if (!images.length) throw new Error('Tidak ada halaman PDF yang berhasil diubah menjadi image.');
    for (const image of images) {
      const buffer = await fs.readFile(image.path);
      await sendBotMessage(jid, {
        image: buffer,
        mimetype: image.mimetype,
        caption: `Halaman ${image.page}`
      });
    }
  } finally {
    const cleanup = new Set([media?.path, ...images.flatMap((image) => image.cleanupPaths || [image.path])].filter(Boolean));
    await cleanupFiles([...cleanup]);
  }
}

async function sendReversedSticker(jid, media) {
  const audio = state.tools?.ffmpeg ? await sourceStickerAudio(media) : null;
  if (audio) {
    try {
      const video = await stickerToAudioVideo(media, audio.path, state.tools);
      await sendBotMessage(jid, { video: video.buffer, mimetype: video.mimetype });
      return;
    } finally {
      await cleanupFiles([audio.path]);
    }
  }
  const converted = await reverseSticker(media, state.tools);
  if (converted.mimetype === 'image/png') {
    await sendBotMessage(jid, { image: converted.buffer, mimetype: converted.mimetype });
    return;
  }
  if (converted.gifPlayback) {
    await sendBotMessage(jid, {
      video: converted.buffer,
      mimetype: converted.mimetype,
      gifPlayback: true
    });
    return;
  }
  await sendBotMessage(jid, {
    document: converted.buffer,
    mimetype: converted.mimetype,
    fileName: converted.fileName
  });
}

export async function maybeForwardReactedViewOnce(update, { downloadMedia = downloadMessageMedia, sendMedia = sendDownloadedMedia } = {}) {
  if (!update?.reaction?.key?.fromMe || !String(update.reaction.text || '').trim()) return false;
  const entry = state.viewOnceCache.findEntry({ ...update.key, remoteJidAlt: update.key?.remoteJidAlt || update.reaction.key?.remoteJidAlt });
  if (!entry) return false;
  const key = `${update.key.remoteJid}:${update.key.id}`;
  if (state.forwardedViewOnceReactions.has(key)) return true;
  if (entry.placeholder) {
    // Only the placeholder reached the bot; a reaction carries no media, so explain instead of failing silently.
    state.forwardedViewOnceReactions.add(key);
    await logger.info('Reacted view-once has no media on the linked device', { jid: update.key.remoteJid, id: update.key.id });
    await notifyViewOnceUnavailable(update.key.remoteJid, 'react');
    return true;
  }
  const source = entry.message;
  const destinationJid = state.chatDirectory.findByName(PRIMARY_TARGET_NAME);
  if (!destinationJid) throw new Error(`Grup target "${PRIMARY_TARGET_NAME}" tidak ditemukan di cache chat bot.`);
  let media = null;
  try {
    media = await downloadMedia(state.sock, source, 'view-once-reaction');
    if (!media) throw new Error('View-once yang direaksi tidak bisa dibaca.');
    await sendMedia(destinationJid, media);
    state.forwardedViewOnceReactions.add(key);
    if (state.forwardedViewOnceReactions.size > 1000) state.forwardedViewOnceReactions.delete(state.forwardedViewOnceReactions.values().next().value);
    return true;
  } finally {
    await cleanupFiles([media?.path]);
  }
}

function viewOnceFieldSummary(message) {
  const found = mediaNode(message);
  const node = found?.node || {};
  return {
    envelope: Object.keys(message?.message || {}),
    type: found?.type || null,
    viewOnce: Boolean(node.viewOnce),
    url: Boolean(node.url),
    directPath: Boolean(node.directPath),
    mediaKey: Boolean(node.mediaKey?.length),
    mimetype: node.mimetype || null,
    fileLength: Number(node.fileLength || 0),
    jpegThumbnail: Boolean(node.jpegThumbnail?.length)
  };
}

function hasDownloadableMedia(message) {
  const node = mediaNode(message)?.node;
  return Boolean(node?.mediaKey?.length && (node.directPath || node.url));
}

async function notifyViewOnceUnavailable(chatJid, how) {
  const destinationJid = state.chatDirectory.findByName(PRIMARY_TARGET_NAME);
  if (!destinationJid) return;
  const chatName = state.chatDirectory.nameFor(chatJid) || (chatJid?.endsWith('@g.us') ? chatJid : displayPhoneFromJid(chatJid));
  const lines = [
    `👁️ View-once dari *${chatName}* tidak bisa diteruskan.`,
    'WhatsApp tidak mengirim media view-once ke perangkat tertaut (bot), hanya tanda "buka di HP".'
  ];
  lines.push(how === 'react'
    ? 'Coba *reply* view-once itu dari HP (teks apa saja): kutipan reply kadang membawa medianya.'
    : 'Kutipan reply dari HP juga tidak membawa kunci medianya, jadi tidak ada yang bisa diunduh.');
  await sendText(destinationJid, botText(lines.join('\n')));
}

async function maybeForwardRepliedViewOnce(message, text) {
  const quotedAny = extractQuotedMessage(message);
  if (!quotedAny?.key?.id) return false;
  quotedAny.key.remoteJidAlt = message.key?.remoteJidAlt;
  const entry = state.viewOnceCache.findEntry(quotedAny.key);
  // A quote counts as view-once when it looks like one, or when its id is a view-once the bot saw
  // (the phone does not always keep the view-once flag inside the quote).
  const quoted = extractQuotedViewOnceMessage(message) || (entry && mediaNode(quotedAny) ? quotedAny : null);
  if (!quoted && !entry) return false;
  const destinationJid = state.chatDirectory.findByName(PRIMARY_TARGET_NAME);
  if (!destinationJid) throw new Error(`Grup target "${PRIMARY_TARGET_NAME}" tidak ditemukan di cache chat bot.`);

  // The quoted copy inside contextInfo often carries a stale/invalid media path (HTTP 400),
  // so prefer the original view-once message the bot cached when it arrived.
  const original = entry && !entry.placeholder ? entry.message : null;
  const sources = [original, quoted].filter(Boolean);
  await logger.info('View-once reply detected', {
    cached: entry ? (entry.placeholder ? 'placeholder' : 'media') : 'none',
    quoted: quoted ? viewOnceFieldSummary(quoted) : null
  });
  if (!sources.length) {
    await notifyViewOnceUnavailable(message.key.remoteJid, 'reply');
    return true;
  }

  let media = null;
  try {
    let lastError = null;
    for (const source of sources) {
      try {
        media = await downloadMessageMedia(state.sock, source, 'view-once-reply');
        if (media) break;
      } catch (error) {
        lastError = error;
        await logger.warn('View-once reply download failed', {
          source: source === original ? 'cache' : 'quoted',
          cachedOriginal: Boolean(original),
          cause: error?.cause?.message || error?.message,
          fields: viewOnceFieldSummary(source)
        });
      }
    }
    if (!media && sources.every((source) => !hasDownloadableMedia(source))) {
      await notifyViewOnceUnavailable(message.key.remoteJid, 'reply');
      return true;
    }
    if (!media && lastError) throw lastError;
    if (!media) throw new Error('Reply mengarah ke view-once, tapi medianya tidak bisa dibaca.');
    const replyCaption = String(text || '').trim();
    await sendDownloadedMedia(destinationJid, media, {
      caption: replyCaption || media.node?.caption || undefined
    });
    return true;
  } finally {
    await cleanupFiles([media?.path]);
  }
}

async function sendDownloadedMedia(jid, media, options = {}) {
  const buffer = await fs.readFile(media.path);
  const caption = options.caption || media.node?.caption || undefined;
  if (media.type === 'imageMessage') {
    return sendBotMessage(jid, { image: buffer, mimetype: media.mimetype, caption });
  } else if (media.type === 'videoMessage') {
    return sendBotMessage(jid, { video: buffer, mimetype: media.mimetype, caption });
  } else if (media.type === 'audioMessage') {
    return sendBotMessage(jid, { audio: buffer, mimetype: media.mimetype, ptt: Boolean(media.node?.ptt) });
  } else if (media.type === 'stickerMessage') {
    return sendBotMessage(jid, { sticker: buffer, isAnimated: media.node?.isAnimated || undefined });
  } else {
    return sendBotMessage(jid, {
      document: buffer,
      mimetype: media.mimetype || 'application/octet-stream',
      fileName: media.fileName || `view-once-${Date.now()}`,
      caption
    });
  }
}

async function maybeMirrorChangedMessage(message) {
  if (!state.runtimeConfig?.changedmsgSettings?.().enabled) return false;
  if (message.key?.fromMe) return false;
  const jid = message.key?.remoteJid;
  if (!state.changedMessages?.shouldWatchChat(jid)) return false;
  if (isDestinationChat(jid)) return false;

  let target;
  try { target = storageTarget('logs'); } catch (error) { await handleFailure(error); return false; }
  const logsJid = target.jid;
  const summary = summarizeMessage(message);
  const actorJid = messageActorJid(message);
  const metaText = changedMessageMetaText('LOG', message, {
    actorJid,
    type: summary.type,
    text: summary.text
  });

  let logContentMessage = null;
  let logPath = null;
  let media = null;
  try {
    if (target.mode === 'local') {
      const node = mediaNode(message);
      const maxBytes = state.runtimeConfig.changedmsgSettings().maxMediaBytes;
      if (node && Number(node.node.fileLength || 0) <= maxBytes) {
        media = await downloadMessageMedia(state.sock, message, 'log-archive');
        if (media && (await fs.stat(media.path)).size > maxBytes) { await cleanupFiles([media.path]); media = null; }
      }
      const archived = await state.localArchive.write(target.path, { identity: jid, name: state.chatDirectory.nameFor(jid), timestamp: summary.timestamp, id: message.key.id, text: metaText, media, metadata: { sourceKey: message.key, type: summary.type } });
      logPath = archived.path;
    } else {
    await sendText(logsJid, metaText);
    if (isViewOnceMediaMessage(message)) {
      media = await downloadMessageMedia(state.sock, message, 'changed-viewonce');
      if (media) {
        const stat = await fs.stat(media.path).catch(() => null);
        const maxBytes = state.runtimeConfig.changedmsgSettings().maxMediaBytes;
        if (stat?.size && stat.size > maxBytes) {
          await sendText(logsJid, botText(`Media view-once dilewati karena ${formatBytes(stat.size)} melebihi batas ${formatBytes(maxBytes)}.`));
        } else {
          logContentMessage = await sendDownloadedMedia(logsJid, media, { caption: media.node?.caption });
        }
      }
    } else {
      logContentMessage = await sendBotMessage(logsJid, { forward: message, force: true });
    }
    }
  } catch (error) {
    await logger.warn('Changedmsg mirror failed', { jid, messageId: message.key?.id, error: error.message });
  } finally {
    await cleanupFiles([media?.path]);
  }

  await state.changedMessages.upsertIndex({
    key: messageIndexKey(message.key),
    messageKey: message.key,
    id: message.key?.id,
    remoteJid: jid,
    participant: message.key?.participant,
    actorJid,
    pushName: message.pushName || '',
    chatName: state.chatDirectory.nameFor(jid) || (jid?.endsWith('@g.us') ? jid : displayPhoneFromJid(jid)),
    type: summary.type,
    text: summary.text,
    latestText: summary.text,
    logJid: logsJid,
    logPath,
    logMessageId: logContentMessage?.key?.id || '',
    timestamp: summary.timestamp
  }, state.runtimeConfig.changedmsgSettings().indexMaxItems);
  return true;
}

async function handleChangedDelete(messageKey) {
  if (!state.runtimeConfig?.changedmsgSettings?.().enabled) return;
  const existing = state.changedMessages.findByKey(messageKey);
  if (!existing && !state.changedMessages.shouldWatchChat(messageKey?.remoteJid)) return;
  if (existing?.deletedAt) return;
  const item = existing;

  const lines = [
    'Pesan dihapus:',
    ...formatChangedIndexLines(item, messageKey),
    item?.logPath ? `Referensi lokal: ${item.logPath}` : item?.logMessageId ? `Referensi logs: ${shortJid(item.logJid)} / ${item.logMessageId}` : 'Referensi logs: tidak tersedia'
  ];
  await writeChangedReport(messageKey, lines.join('\n'), 'delete');
  if (existing) await state.changedMessages.markDeleted(messageKey);
}

async function handleChangedEdit(update) {
  if (!state.runtimeConfig?.changedmsgSettings?.().enabled) return;
  const edited = update?.update?.message?.editedMessage?.message;
  if (!edited) return;
  const fakeMessage = {
    key: update.key,
    message: edited,
    messageTimestamp: update.update?.messageTimestamp
  };
  const summary = summarizeMessage(fakeMessage);
  const old = state.changedMessages.findByKey(update.key);
  if (!old && !state.changedMessages.shouldWatchChat(update.key?.remoteJid)) return;
  const beforeText = old?.latestText || old?.text || '';
  const item = await state.changedMessages.markEdited(update.key, {
    latestText: summary.text,
    type: summary.type
  });

  const lines = [
    'Pesan diedit:',
    ...formatChangedIndexLines(item || old, update.key),
    '',
    'Sebelum:',
    beforeText || '(tidak tersedia)',
    '',
    'Sesudah:',
    summary.text || '(tidak tersedia)'
  ];
  await writeChangedReport(update.key, lines.join('\n'), 'edit');
}

function formatChangedIndexLines(item, messageKey) {
  if (!item) {
    return [
      `Chat: ${messageKey?.remoteJid || '-'}`,
      `Message ID: ${messageKey?.id || '-'}`,
      'Detail lama: tidak ada di index, kemungkinan pesan terjadi sebelum fitur aktif/restart/index terotasi.'
    ];
  }
  return [
    `Chat: ${item.chatName || item.remoteJid || '-'}`,
    `Chat JID: ${item.remoteJid || '-'}`,
    `Pengirim: ${item.pushName || displayPhoneFromJid(item.actorJid) || '-'}`,
    `Pengirim JID: ${item.actorJid || item.participant || '-'}`,
    `Waktu: ${new Date(item.timestamp || Date.now()).toLocaleString()}`,
    `Tipe: ${item.type || 'unknown'}`,
    `Message ID: ${item.id || '-'}`,
    ...(item.logPath ? [`Arsip lokal: ${item.logPath}`] : item.logMessageId ? [`Arsip grup: ${item.logJid} / ${item.logMessageId}`] : [])
  ];
}

function changedMessageMetaText(label, message, extra = {}) {
  const jid = message.key?.remoteJid || '';
  const actorJid = extra.actorJid || messageActorJid(message);
  const lines = [
    `[${label}] ${BOT_NAME}`,
    `Chat: ${state.chatDirectory.nameFor(jid) || jid}`,
    `Chat JID: ${jid}`,
    `Pengirim: ${message.pushName || displayPhoneFromJid(actorJid) || '-'}`,
    `Pengirim JID: ${actorJid}`,
    `Waktu: ${new Date(timestampMs(message)).toLocaleString()}`,
    `Tipe: ${extra.type || messageTypeName(message)}`,
    `Message ID: ${message.key?.id || '-'}`
  ];
  if (extra.text) lines.push('', truncateText(extra.text, 700));
  return lines.join('\n');
}

function storageTarget(feature) {
  const target = state.runtimeConfig.storageTarget(feature);
  if (target.mode === 'local') {
    if (!target.path) throw new SetupRequiredError(feature);
    return { ...target, key: `local:${target.path}` };
  }
  try {
    const destination = resolveConfiguredDestination(destinationAlias(feature));
    return { mode: 'group', jid: destination.jid, key: `group:${destination.jid}` };
  } catch { throw new SetupRequiredError(feature); }
}

async function setupMenu(jid, feature = '') {
  if (!feature) {
    const lines = ['*Setup tujuan*', `Root lokal: ${state.runtimeConfig.get('storage.root') || 'belum diset (opsional)'}`, ',setup root <path-server>'];
    for (const name of [...STORAGE_FEATURES, 'errors']) {
      let label = 'belum siap';
      try { const target = name === 'errors' ? { mode: 'group', jid: destinationJid('errors') } : storageTarget(name); label = `${target.mode}: ${target.path || state.chatDirectory.nameFor(target.jid) || target.jid}`; } catch { /* not set up yet: keep the default label */ }
      lines.push(`\n*${name}*: ${label}`, `,setup ${name}`);
    }
    return sendText(jid, lines.join('\n'));
  }
  if (![...STORAGE_FEATURES, 'errors'].includes(feature)) throw new UserInputError('Fitur setup: statussave, backup, logs, changedmsg, errors.');
  return sendText(jid, [`*Setup ${feature}*`, 'Pilih satu tujuan aktif:', `• Grup: ,setup ${feature} group <nama-grup|jid>`, feature !== 'errors' ? `• Server: ,setup ${feature} local [path-absolut]\nTanpa path memakai root lokal/${feature}.` : 'Tujuan error: grup errormsg dalam community dev.', 'Tujuan lama tetap aktif sampai pilihan baru berhasil disimpan.'].filter(Boolean).join('\n'));
}

async function handleSetup(message, command, context) {
  if (!context.isOwner) throw new UserInputError('Setup hanya untuk owner.');
  const [feature, mode, ...rest] = command.args;
  const jid = message.key.remoteJid;
  if (!feature || !mode) return setupMenu(jid, feature);
  if (feature === 'root') {
    await state.runtimeConfig.set('storage.root', command.args.slice(1).join(' '));
    return sendText(jid, botText('Root penyimpanan lokal disimpan. Tujuan aktif tiap fitur tidak berubah.'));
  }
  const input = rest.join(' ');
  if (feature === 'errors') {
    if (mode !== 'group') throw new UserInputError('Error teknis memakai tujuan grup.');
    await state.runtimeConfig.setDestination('dest.errors', resolveDestinationInput(input, context.actorJid, { requireGroup: true }));
  } else if (mode === 'group') {
    await state.runtimeConfig.setStorage(feature, mode, resolveDestinationInput(input, context.actorJid, { requireGroup: true }));
  } else if (mode === 'local') await state.runtimeConfig.setStorage(feature, mode, input);
  else throw new UserInputError('Mode tujuan: group atau local.');
  state.setupNotices.delete(feature);
  applyBotRuntimeState();
  await sendText(jid, botText(`Tujuan ${feature} disimpan. Hanya ${mode} yang aktif.`));
}

async function notifyMissingSetup(feature) {
  if (!state.connected || state.setupNotices.has(feature)) return;
  state.setupNotices.add(feature);
  try { await setupMenu(ownUserJid(), feature); } catch { state.setupNotices.delete(feature); }
}

async function handleFailure(error, { jid, text, messageId } = {}) {
  const web = webContext.getStore();
  if (web) {
    // Web UI command: report back to the browser; nothing is sent to the chat.
    web.errors.push(error?.message || String(error));
    if (!(error instanceof UserInputError) && !(error instanceof SetupRequiredError)) {
      await logger.error('Web command failed', { jid, command: parseCommand(text || '')?.name, error: error?.message, stack: error?.stack });
    }
    return;
  }
  if (error instanceof SetupRequiredError) {
    if (jid) await setupMenu(jid, error.feature);
    else await notifyMissingSetup(error.feature);
    return;
  }
  if (error instanceof UserInputError && jid) {
    await sendText(jid, userErrorText(error.message));
    return;
  }
  await logger.error('Operation failed', { jid, messageId, command: parseCommand(text || '')?.name, error: error.message, stack: error.stack });
}

async function archiveStatus(item, reply = null) {
  const target = storageTarget('statussave');
  const options = {
    sock: state.sock, targetKey: target.key,
    maxMediaBytes: state.runtimeConfig.statussaveSettings().maxMediaBytes,
    write: async (entry, message, media) => {
      const name = state.contactNames.get(entry.author) || '';
      const text = statusCaption(message);
      const caption = ['Status WhatsApp', `Kontak: ${name || displayPhoneFromJid(entry.author)}`, `Nomor: ${displayPhoneFromJid(entry.author)}`, `${entry.timestampSource === 'reply-received' ? 'Waktu diterima (waktu publikasi tidak tersedia)' : 'Waktu'}: ${formatWib(new Date(entry.timestamp).toISOString())}`, text].filter(Boolean).join('\n');
      if (target.mode === 'local') {
        return await state.localArchive.write(target.path, { identity: entry.author, name, timestamp: entry.timestamp, id: message.key.id, text,
          media, metadata: { type: messageTypeName(message), caption, sourceKey: message.key, timestampSource: entry.timestampSource || 'published' } });
      } else if (media) {
        if (media.type === 'audioMessage' || media.type === 'stickerMessage') await sendText(target.jid, caption);
        await sendDownloadedMedia(target.jid, media, { caption });
      } else await sendText(target.jid, caption);
    }
  };
  return reply ? state.statusInbox.archiveReply(reply, options) : state.statusInbox.archive(item.id, options);
}

async function maybeSaveStatusMessage(message) {
  try {
    const item = await state.statusInbox.receive(message, state.sock);
    if (item && state.runtimeConfig.statussaveSettings().enabled && state.statusSave.isWatched(item.author)) await archiveStatus(item);
  } catch (error) { await handleFailure(error); }
  return true;
}

async function resumeStatusAutoSave(author = null) {
  if (!isBotEnabled() || !state.runtimeConfig.statussaveSettings().enabled) return;
  for (const item of state.statusInbox.list(author)) {
    if (!state.statusSave.isWatched(item.author)) continue;
    try { await archiveStatus(item); } catch (error) { await handleFailure(error); }
  }
}

async function showStatusContact(jid, input) {
  if (!input) throw new UserInputError('Format: ,statussave list <nomor> atau ,statussave show <nomor>.');
  const author = resolveStatusContact(input);
  const items = state.statusInbox.list(author).sort((a, b) => a.timestamp - b.timestamp);
  if (!items.length) return sendText(jid, botText('Belum ada status aktif nomor ini yang diterima bot.'));
  const name = state.contactNames.get(author) || displayPhoneFromJid(author);
  await sendText(jid, botText(`*Status ${name}*\n${items.length} status aktif, dari paling lama ke terbaru.`));
  const target = state.runtimeConfig.storageTarget('statussave');
  const counts = { success: 0, expired: 0, failed: 0 };
  for (const item of items) {
    try {
      const current = state.statusInbox.list(author).find((candidate) => candidate.id === item.id);
      const result = await presentStatus(current, {
        sock: state.sock, localRoot: target.mode === 'local' ? target.path : undefined,
        maxMediaBytes: state.runtimeConfig.statussaveSettings().maxMediaBytes,
        sendText: (text) => sendText(jid, text),
        sendMedia: (media, caption) => sendDownloadedMedia(jid, media, { caption })
      });
      counts[result]++;
    } catch (error) { counts.failed++; await handleFailure(error); }
  }
  await sendText(jid, botText(`Status ditampilkan: ${counts.success} berhasil, ${counts.expired} kedaluwarsa/terhapus, ${counts.failed} gagal.`));
}

function resolveStatusContact(input) {
  const watched = state.statusSave.list().find((item) => String(item.id) === String(input));
  if (watched) return watched.jid;
  return resolveDestinationInput(input).jid;
}

async function handleStatusBrowse(message, command) {
  const jid = message.key.remoteJid;
  let [action, ...args] = command.args;
  if (action === 'active') {
    const { flags, positional } = readCommandFlags(command.rawArgs, {
      values: ['page'], legacyEquals: ['page'], strict: true
    });
    if (flags.page !== undefined && !/^\d+$/.test(flags.page)) throw new UserInputError('Gunakan -page dengan nomor halaman.');
    let page = Math.max(1, Number(flags.page ?? 1));
    args = positional.slice(1).map(({ value }) => value);
    const author = args.length ? resolveStatusContact(args.join(' ')) : null;
    const items = state.statusInbox.list(author).sort((a, b) => a.author.localeCompare(b.author) || a.timestamp - b.timestamp);
    let target; try { target = storageTarget('statussave'); } catch { /* not set up yet */ }
    const pages = Math.max(1, Math.ceil(items.length / 10));
    page = Math.min(page, pages);
    const lines = [`*Status aktif • ${page}/${pages}*`];
    for (const item of items.slice((page - 1) * 10, page * 10)) {
      const msg = reviveValue(item.message);
      lines.push(`\n#${item.id} • ${state.contactNames.get(item.author) || displayPhoneFromJid(item.author)}`, `${messageTypeName(msg)} • ${formatWib(new Date(item.timestamp).toISOString())}`, target && item.saved.includes(target.key) ? 'Sudah tersimpan' : 'Belum tersimpan');
    }
    if (!items.length) lines.push('Belum ada status aktif yang diterima bot.');
    lines.push('\n,statussave dump <id-status>', ',statussave dump all <nomor|nama-kontak>', ',statussave active [kontak] -page 2');
    return sendText(jid, lines.join('\n'));
  }
  storageTarget('statussave');
  let items;
  if (!args.length) {
    const quoted = extractQuotedMessage(message);
    if (!quoted?.message) throw new UserInputError('Reply status atau gunakan ,statussave dump <id-status>|all <kontak>.');
    quoted.key.remoteJid = 'status@broadcast';
    const existing = state.statusInbox.list().find((item) => reviveValue(item.message).key.id === quoted.key.id && (!quoted.key.participant || reviveValue(item.message).key.participant === quoted.key.participant));
    // A reply without publication time is archived separately, never advertised as an active status.
    if (!existing) {
      const content = unwrapMessage(message.message);
      const context = Object.values(content || {}).find((node) => node?.contextInfo?.quotedMessage)?.contextInfo;
      if (context?.remoteJid !== 'status@broadcast') throw new UserInputError('Reply ini tidak dikenali sebagai status. Gunakan ,statussave active dan pilih ID status.');
      const result = await archiveStatus(null, quoted);
      return sendText(jid, result === 'saved' ? 'Status reply sudah tersimpan.' : 'Status dari reply tersimpan. Waktu publikasi/kedaluwarsa tidak tersedia dari reply.');
    }
    items = [existing];
  } else if (args[0] === 'all') {
    if (args.length < 2) throw new UserInputError('Format: ,statussave dump all <nomor|nama-kontak>.');
    items = state.statusInbox.list(resolveStatusContact(args.slice(1).join(' ')));
  } else {
    const item = state.statusInbox.list().find((entry) => entry.id === Number(args[0]));
    items = item ? [item] : [];
  }
  if (!items.length) return sendText(jid, botText('Status aktif tidak tersedia atau sudah kedaluwarsa. Bot hanya dapat dump status yang diterimanya.'));
  const counts = { success: 0, saved: 0, expired: 0, failed: 0 };
  for (const item of items) {
    try { counts[await archiveStatus(item)]++; }
    catch (error) { counts.failed++; await handleFailure(error); }
  }
  await sendText(jid, botText(`Dump selesai: ${counts.success} berhasil, ${counts.saved} sudah tersimpan, ${counts.expired} kedaluwarsa, ${counts.failed} gagal.`));
}

async function runConfiguredBackup() {
  const files = await runConfiguredBackupFiles();
  ownerState.lastDataBackup = { at: Date.now(), files };
  return files;
}

async function runConfiguredBackupFiles() {
  const target = storageTarget('backup');
  if (target.mode === 'group') return sendDataBackupToWhatsApp(botSender(), target.jid, { partSizeBytes: state.runtimeConfig.backupPartSizeBytes() });
  const files = await createDataBackupFiles(state.runtimeConfig.backupPartSizeBytes());
  await fs.mkdir(target.path, { recursive: true });
  for (const file of files) {
    const dest = path.join(target.path, file.fileName);
    await fs.writeFile(`${dest}.tmp`, file.buffer);
    await fs.rename(`${dest}.tmp`, dest);
  }
  return files.map((file) => file.fileName);
}

async function writeChangedReport(messageKey, text, kind) {
  const target = storageTarget('changedmsg');
  if (target.mode === 'group') return sendText(target.jid, text);
  const jid = messageKey.remoteJid;
  return state.localArchive.write(target.path, { identity: jid, name: state.chatDirectory.nameFor(jid), timestamp: Date.now(), id: `${messageKey.id}-${kind}-${Date.now()}`, text, metadata: { sourceKey: messageKey, kind } });
}

let contactQueue = Promise.resolve();
function rememberContacts(contacts) {
  const task = contactQueue.then(() => rememberContactsUnlocked(contacts));
  contactQueue = task.catch(() => {});
  return task;
}
async function rememberContactsUnlocked(contacts) {
  for (const contact of contacts || []) {
    const raw = contact.id;
    if (!raw) continue;
    const name = contact.name || contact.verifiedName;
    const pn = contact.phoneNumber || (raw.endsWith('@s.whatsapp.net') ? raw : await state.sock?.signalRepository?.lidMapping?.getPNForLID(raw));
    for (const jid of [raw, pn].filter(Boolean)) {
      state.chatDirectory.remember(jid, name || contact.notify);
      if (name) state.contactNames.set(jidNormalizedUser(jid), name);
    }
  }
  await atomicJson(path.join(ROOT_DIR, 'data', 'contact-names.json'), Object.fromEntries(state.contactNames));
}

async function resolveErrorGroup() {
  const configured = state.runtimeConfig.destination('errors');
  if (configured && typeof configured === 'object' && configured.jid) return;
  const candidates = [...state.groups.values()].filter((group) => normalizeLookupText(group.subject) === 'errormsg' && normalizeLookupText(state.groups.get(group.linkedParent)?.subject) === 'dev');
  if (candidates.length === 1) await state.runtimeConfig.setDestination('dest.errors', { jid: candidates[0].id, savedName: candidates[0].subject, updatedBy: 'community-dev' });
  else await notifyMissingSetup('errors');
}

function isDestinationChat(jid) {
  for (const feature of STORAGE_FEATURES) {
    try { const target = storageTarget(feature); if (target.mode === 'group' && sameJid(jid, target.jid)) return true; } catch { /* feature not set up */ }
  }
  try { return sameJid(jid, destinationJid('errors')); } catch { return false; }
}

function normalizePhoneToJid(input) {
  try {
    return normalizePhoneToWhatsAppJid(input);
  } catch {
    throw new UserInputError('Format: ,info <nomor telepon>');
  }
}

async function handleInfo(message, command) {
  const jid = message.key.remoteJid;
  const target = normalizePhoneToJid(command.rawArgs);
  const [exists] = await state.sock.onWhatsApp(target).catch(() => []);
  const status = await state.sock.fetchStatus(target).catch(() => null);
  const pictureUrl = await state.sock.profilePictureUrl(target, 'image').catch(() => null);
  const caption = [
    'Info WhatsApp:',
    `Nomor: +${target.split('@')[0]}`,
    `JID: ${target}`,
    `Terdaftar: ${exists?.exists ? 'ya' : 'tidak / tidak terdeteksi'}`,
    `Status: ${status?.status || '-'}`,
    `Status set: ${status?.setAt ? new Date(status.setAt).toLocaleString() : '-'}`,
    `Foto profil: ${pictureUrl ? 'ada' : 'tidak tersedia'}`
  ].join('\n');

  if (pictureUrl) {
    await sendBotMessage(jid, { image: { url: pictureUrl }, caption });
  } else {
    await sendText(jid, caption);
  }
}

async function handleTyping(message, command, context) {
  if (!context.isOwner) throw new UserInputError('Command ,typing hanya bisa dipakai nomor yang terhubung ke session bot.');
  const replyJid = message.key.remoteJid;
  const input = command.rawArgs.trim();
  if (!input) {
    const targets = state.typing.snapshot();
    await sendText(replyJid, targets.length
      ? ['Typing aktif:', ...targets.map((target) => `- ${target.name} (${target.jid})`), '', 'Matikan semua: ,typing stop'].join('\n')
      : 'Typing tidak aktif.\nFormat: ,typing <nomor|nama-grup|jid>');
    return;
  }
  if (input.toLowerCase() === 'stop') {
    const stopped = await state.typing.stopAll();
    await sendText(replyJid, stopped.length
      ? `Semua typing dihentikan (${stopped.length} target).`
      : 'Tidak ada typing yang sedang aktif.');
    return;
  }

  const destination = resolveDestinationInput(input, context.actorJid);
  const name = destination.savedName || state.chatDirectory.nameFor(destination.jid) || destination.jid;
  const result = await state.typing.add({
    jid: destination.jid,
    name,
    type: destination.type,
    addedAt: new Date().toISOString()
  });
  await sendText(replyJid, [
    `Typing ${result.added ? 'diaktifkan' : 'tetap aktif'} untuk ${name}.`,
    `Target: ${destination.jid}`,
    `Total target aktif: ${state.typing.snapshot().length}.`,
    'Typing akan terus diperbarui sampai ,typing stop.'
  ].join('\n'));
}

async function handleTask(message, command, actorJid = messageActorJid(message)) {
  const jid = message.key.remoteJid;
  const args = taskCommandArgs(command.rawArgs, command.args);
  const action = (args[0] || 'list').toLowerCase();
  if (!args.length || action === 'list') {
    await sendTaskList(jid, actorJid);
    return;
  }
  if (isTaskStateAction(action)) {
    await handleTaskStateChange(jid, actorJid, action, args[1], ',task pause|resume|del <id>');
    return;
  }
  if (action === 'record') {
    assertNoActiveSession(jid);
    const schedule = parseTaskRecordingArgs(args);
    const target = resolveDestinationInput(schedule.targetInput, actorJid);
    const session = state.taskRecorder.start(jid, schedule, actorJid, target);
    const sent = await sendText(jid, botText(`Mulai rekam task ke ${session.schedule.targetName}. Kirim teks, gambar, video, dokumen, audio, sticker, lokasi, kontak, poll, atau event. Selesai: ,end atau reaction ✅/👍/❤️. Batal: ,cancel atau reaction ❌/👎/❎.`));
    registerSessionPrompt(sent.key, jid, actorJid);
    return;
  }
  const task = await createTask(state.sock, message, args);
  await sendText(jid, botText(`Task #${task.id} dibuat.\nBerikutnya: ${formatWib(task.nextRunAt)}`));
}

async function handleListTask(jid, command, actorJid) {
  if (!command.args.length) {
    await sendTaskList(jid, actorJid);
    return;
  }
  const [action, idRaw] = command.args;
  await handleTaskStateChange(jid, actorJid, action, idRaw, ',task pause|resume|del <id>. Legacy: ,ltask true|false|del <id>');
}

function isTaskStateAction(action) {
  return ['pause', 'stop', 'resume', 'del', 'true', 'false'].includes(String(action || '').toLowerCase());
}

function normalizeTaskStateAction(action) {
  const text = String(action || '').toLowerCase();
  if (text === 'pause' || text === 'stop' || text === 'false') return 'pause';
  if (text === 'resume' || text === 'true') return 'resume';
  if (text === 'del') return 'del';
  return null;
}

async function handleTaskStateChange(jid, actorJid, actionRaw, idRaw, formatHint) {
  const action = normalizeTaskStateAction(actionRaw);
  const id = Number(idRaw);
  if (!action || !Number.isInteger(id)) throw new UserInputError(`Format: ${formatHint}`);
  if (action === 'del') {
    await requestConfirmation(jid, actorJid, {
      title: `Hapus task #${id}`,
      description: `Task #${id} akan dihapus permanen.`,
      execute: async () => {
        const result = await updateTaskState('del', id);
        invalidateListKind('tasks');
        await sendText(jid, botText(`Task #${id} dihapus.`));
        return result;
      }
    });
    return;
  }
  const result = await updateTaskState(action, id);
  await sendText(jid, result.deleted ? `Task #${id} dihapus.` : `Task #${id} ${result.task.paused ? 'dipause' : 'aktif'}.`);
}

async function sendTaskList(jid, actorJid) {
  const tasks = await listTasks();
  await sendReactionList(jid, actorJid, 'tasks', tasks, {
    emptyText: 'Belum ada task.',
    formatItem: (task) => formatTaskList([task]),
    deleteTitle: (task) => `Hapus task #${task.id}`,
    deleteDescription: 'Task ini akan dihapus permanen.',
    deleteItem: async (task) => {
      await updateTaskState('del', task.id);
      return `Task #${task.id} dihapus.`;
    }
  });
}

async function handleTopdf(message, command, actorJid) {
  const jid = message.key.remoteJid;
  assertNoActiveSession(jid);
  const pdfArgs = parsePdfStartArgs(command.rawArgs);
  const session = state.pdfSessions.start(jid, { ...pdfArgs, actorJid });
  const hasInitialMedia = mediaNode(message) || quotedMediaNode(message);
  if (hasInitialMedia) {
    const item = await state.pdfSessions.addAny(state.sock, message, null);
    const sent = await updatePdfProgressMessage(jid, session, item);
    registerSessionPrompt(sent.key, jid, actorJid);
    return;
  }
  const sent = await updatePdfProgressMessage(jid, session, null);
  registerSessionPrompt(sent.key, jid, actorJid);
}

// ,sb <keyword>: fetch the top myinstants SFX and reply with it as Ogg/Opus audio. Repeating the
// same keyword (same user, same chat) steps to the 2nd, 3rd, ... result; any other keyword resets
// it. The file only lives in memory (a Buffer) and is never written to disk.
async function handleSfx(message, command) {
  const jid = message.key.remoteJid;
  const keyword = String(command.rawArgs || '').trim();
  if (!keyword) throw new UserInputError(`Kasih kata kunci: ${cmd(`${COMMAND_PREFIX}sb <teks>`)}.`);
  // No progress/confirmation message: progress is the reaction on the command and the audio
  // reply itself is the result. Only errors get a message.
  const progress = currentProgress();
  const index = nextSfxIndex(`${jid}|${messageActorJid(message)}`, keyword);
  const { url, title } = await searchSfx(keyword, { index });
  progress.update(30);
  const mp3 = await fetchSfxBuffer(url);
  progress.update(60);
  // Send as Ogg/Opus (WhatsApp voice codec), converted in memory with no file on the server.
  const { buffer, mimetype, ext } = await mp3ToOpus(mp3, state.tools?.ffmpeg);
  progress.update(90);
  await sendBotMessage(jid, {
    audio: buffer, mimetype, ptt: false, fileName: `${(title || keyword).slice(0, 80)}.${ext}`
  }, { quoted: message });
}

// ,m [-q kbps] <judul lagu>: the song from YouTube Music as an MP3 audio reply. Like ,sb, the
// same title again (same user, same chat) sends the next result; another title starts over.
// Without -q the quality follows the length (short songs 192 kbps, long ones lower); max 15 min.
// -start/-end (positions in the song) or "| lirik" (start at that line, up to the end or -end).
function musicCut(flags, lyric) {
  if (lyric && flags.start !== undefined) throw new UserInputError('Pilih salah satu: | lirik atau -start, jangan keduanya.');
  if (lyric) {
    const end = parseMediaRange({ end: flags.end });
    return { lyric, endSec: end?.endSec };
  }
  return parseMediaRange(flags);
}

async function handleMusic(message, command) {
  const jid = message.key.remoteJid;
  const { flags, rest } = readCommandFlags(command.rawArgs, { values: ['q', 'start', 'end'] });
  const { text: query, lyric } = splitLyricQuery(rest);
  if (!query) throw new UserInputError(`Kasih judul lagu: ${cmd(`${COMMAND_PREFIX}m <judul lagu>`)}.`);
  const quality = parseMusicQuality(flags.q);
  const cut = musicCut(flags, lyric);
  const index = nextSfxIndex(`m|${jid}|${messageActorJid(message)}`, query);
  state.sock?.sendPresenceUpdate?.('recording', jid).catch(() => {});
  try {
    const progress = currentProgress();
    const song = await fetchMusic(state.tools, query, { index, quality, cut, onProgress: (percent) => progress.update(percent) });
    progress.update(90);
    await sendBotMessage(jid, { audio: song.buffer, mimetype: 'audio/mpeg', ptt: false, fileName: song.fileName }, { quoted: message });
  } finally {
    state.sock?.sendPresenceUpdate?.('paused', jid).catch(() => {});
  }
}

// ,dl <link> | <lirik>: the cut starts where the lyric is sung (timed lyrics from lrclib.net, matched
// to the video's song and length) and runs to the end, or to -end.
async function socialLyricRange(files, meta, lyric, range) {
  const media = files.find((file) => file.kind === 'video' || file.kind === 'audio');
  if (!media) throw new UserInputError('Potong dari lirik memerlukan video atau audio.');
  if (!state.tools?.ffprobe) throw new UserInputError('FFprobe diperlukan untuk memotong media.');
  const { stdout } = await runTool(state.tools.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', media.path]);
  const duration = Number(String(stdout).trim()) || 0;
  const { startSec } = await lyricStart(songGuesses({ ...meta, duration }), lyric);
  if (range?.endSec !== undefined && range.endSec <= startSec) throw new UserInputError('-end harus lebih besar dari waktu mulai lirik.');
  return { startSec, endSec: range?.endSec };
}

// ,dl [-mp3] <link>: TikTok / Instagram / YouTube / ... -> video or photos (or audio) in the chat.
// The download folder is removed right after sending.
async function handleSocialDownload(message, command) {
  const jid = message.key.remoteJid;
  const quoted = extractQuotedMessage(message);
  const { flags, rest } = readCommandFlags(command.rawArgs, {
    values: ['start', 'end'], switches: ['mp3'], aliases: { mp3: 'mp3', audio: 'mp3', '-audio': 'mp3', '-a': 'mp3' }, strict: true
  });
  const { text, lyric } = splitLyricQuery(rest);
  if (lyric && flags.start !== undefined) throw new UserInputError('Pilih salah satu: | lirik atau -start, jangan keduanya.');
  let range = parseMediaRange(flags);
  const url = firstUrl(text) || firstUrl(quoted ? getMessageText(quoted) : '');
  if (!url) throw new UserInputError(`Kirim link-nya: ${cmd(`${COMMAND_PREFIX}${command.name} <link>`)} atau ${cmd(`${COMMAND_PREFIX}${command.name} -mp3 <link>`)} untuk audio saja. Bisa juga reply pesan yang berisi link.`);
  const audioOnly = Boolean(flags.mp3);
  const progress = currentProgress();
  progress.update(10);
  await withSocialDownload(state.tools, url, { audioOnly }, async ({ title, uploader, track, artist, files }) => {
    progress.update(50);
    if (lyric) range = await socialLyricRange(files, { title, uploader, track, artist }, lyric, range);
    const caption = [title ? `*${title.slice(0, 200)}*` : '', uploader ? replyHint(uploader) : ''].filter(Boolean).join('\n');
    let sent = 0;
    let skipped = 0;
    const errors = [];
    for (const [position, file] of files.entries()) {
      progress.update(50 + Math.floor((position / files.length) * 40));
      if (range && file.kind === 'image') { skipped++; continue; }
      const text = sent === 0 ? caption : '';
      try {
        await withTrimmedMedia(state.tools, file, range, async (output) => {
          if (range && (await fs.stat(output.path)).size > SOCIAL_DOWNLOAD_MAX_BYTES) {
            throw new UserInputError('Hasil potong terlalu besar untuk dikirim (maks 64 MB).');
          }
          if (output.kind === 'video') await sendBotMessage(jid, { video: { url: output.path }, mimetype: 'video/mp4', caption: text });
          else if (output.kind === 'image') await sendBotMessage(jid, { image: { url: output.path }, caption: text });
          else await sendBotMessage(jid, { audio: { url: output.path }, mimetype: output.mimetype === 'audio/mpeg' ? 'audio/mpeg' : 'audio/mp4' });
        });
        sent++;
      } catch (error) {
        if (!(error instanceof UserInputError) || files.length === 1) throw error;
        errors.push(error.message);
      }
    }
    if (!sent) throw new UserInputError(errors[0] || 'Pemotongan memerlukan video atau audio.');
    const notes = [...new Set(errors)];
    if (skipped) notes.unshift(`${skipped} foto dilewati karena pemotongan memerlukan media berdurasi.`);
    if (notes.length) await sendText(jid, userErrorText(notes.join('\n')));
  });
}

async function stageStimpaAudio(media) {
  const startSec = media.startSec || 0;
  const stream = await probeStickerStream(state.tools, media.path, 'a:0');
  if (!stream) throw new UserInputError('Media tidak memiliki audio.');
  const duration = mediaRangeLength({ ...media, startSec }, stream.seconds);
  const file = makeTempPath('stimpa-audio', path.extname(media.path));
  try {
    await fs.copyFile(media.path, file);
    return { path: file, startSec, endSec: media.endSec, seconds: Number.isFinite(duration) ? duration : null };
  } catch (error) {
    await cleanupFiles([file]);
    throw error;
  }
}

async function stageStimpaStickerAudio(media) {
  withCachedStickerAudio(media);
  if (!stickerAudioOf(media)) return null;
  const source = await downloadStickerAudio(state.sock, media);
  if (!source) throw new UserInputError('Audio stiker tidak bisa diunduh.');
  try {
    return await stageStimpaAudio(source);
  } finally {
    await cleanupFiles([source.path]);
  }
}

function parseStimpaOptions(text, { initial = false } = {}) {
  const values = ['fx', 'speed', 'slow'];
  const { flags, rest, positional } = readCommandFlags(text, {
    values: [...values, 'start', 'end', 'sb', ...(initial ? ['q'] : [])],
    legacyEquals: [...values, ...(initial ? ['q'] : [])]
  });
  const url = firstUrl(rest);
  const sb = typeof flags.sb === 'string' ? flags.sb.trim() : undefined;
  const legacyStart = url && positional.some((token) => !token.quoted && token.value !== url && parseStartTime(token.value) > 0)
    ? startTimeFromArgs(positional.filter((token) => !token.quoted).map(({ value }) => value).join(' '), url)
    : undefined;
  const range = parseMediaRange(flags, legacyStart);
  if (range && !url && !sb) throw new UserInputError('-start dan -end di ,stimpa memerlukan link audio atau -sb.');
  return {
    settings: stickerEffectSettings(flags), rest, url, range, sb: sb || undefined,
    quality: flags.q === undefined ? 100 : parseQualityValue(flags.q)
  };
}

function stageStimpaLinkAudio(url, range) {
  // Download enough audio for a later speed adjustment.
  return withStickerLinkAudio(url, { range, speed: 4 }, stageStimpaAudio);
}

async function handleStimpa(message, command, actorJid) {
  const jid = message.key.remoteJid;
  assertNoActiveSession(jid);
  const { quality, settings, url, range, sb } = parseStimpaOptions(command?.rawArgs, { initial: true });
  const media = await downloadQuotedOrOwnMedia(state.sock, message, 'stimpa-source');
  if (!media) throw new UserInputError('Reply stiker dengan ,stimpa.');
  const audioUrl = sb ? (await searchSfx(sb)).url : url;
  try {
    const { session, preview } = await state.stimpaSessions.start(jid, actorJid, media);
    session.quality = quality;
    state.stimpaSessions.setEffects(jid, settings);
    if (audioUrl) await sendText(jid, `⏳ Ambil audio dari ${sb ? `SFX · ${sb}` : `link${isSocialUrl(audioUrl) ? ' sosmed' : ''}`}…`);
    const audio = audioUrl
      ? await stageStimpaLinkAudio(audioUrl, range)
      : await stageStimpaStickerAudio(media).catch(async (error) => {
        await logger.warn('Sticker audio unavailable', { error: error.message });
        return null;
      });
    if (audio) await state.stimpaSessions.setAudio(jid, audio, { replaced: Boolean(audioUrl) });
    session.sourceAudio = Boolean(audio && !audioUrl);
    await sendBotMessage(jid, { image: preview, mimetype: 'image/png', caption: '🖌️ *Kanvas stimpa*\nEdit gambar ini di WhatsApp, lalu kirim hasilnya _tanpa crop_.' }, { webPrompt: true });
    const sent = await sendText(jid, formatStimpaSession(session));
    registerSessionPrompt(sent.key, jid, actorJid);
  } catch (error) {
    if (state.stimpaSessions.has(jid)) await state.stimpaSessions.cancel(jid, actorJid);
    else await cleanupFiles([media.path]);
    throw error;
  }
}

async function collectStimpaItem(message) {
  const jid = message.key.remoteJid;
  const found = mediaNode(message);
  let updated = null;
  let source = null;
  try {
    const text = getMessageText(message);
    const { settings, rest, url: audioUrl, range, sb } = parseStimpaOptions(text);
    const hasSettings = Object.keys(settings).length > 0;
    if (!found && hasSettings && !rest && !sb) {
      updated = state.stimpaSessions.setEffects(jid, settings);
    } else {
      const quoted = found ? null : quotedMediaNode(message);
      const sticker = found?.type === 'stickerMessage' ? found : quoted?.type === 'stickerMessage' ? quoted : null;
      const url = found ? null : (sb ? (await searchSfx(sb)).url : audioUrl);
      let audio = null;
      if (url) {
        await sendText(jid, `⏳ Ambil audio dari ${sb ? `SFX · ${sb}` : `link${isSocialUrl(url) ? ' sosmed' : ''}`}…`);
        audio = await stageStimpaLinkAudio(url, range);
      } else if (sticker) {
        const media = { type: 'stickerMessage', node: { ...sticker.node }, sourceMessage: sticker.message };
        audio = await stageStimpaStickerAudio(media);
        if (!audio && found) throw new UserInputError('Stiker ini tidak punya audio.');
      } else if (found && isAudioSourceMedia({ type: found.type, mimetype: found.node?.mimetype })) {
        source = await downloadMessageMedia(state.sock, message, 'stimpa-source-audio');
        if (source) audio = await stageStimpaAudio(source);
      } else {
        updated = await state.stimpaSessions.add(state.sock, message);
        if (updated?.ignored) {
          if (found) await sendText(jid, botText(`Gambar dilewati: ${updated.reason}`));
          return;
        }
      }
      if (audio) updated = await state.stimpaSessions.setAudio(jid, audio);
      if (updated && hasSettings) updated = state.stimpaSessions.setEffects(jid, settings);
    }
    const prompt = state.sessionPrompts.get(jid);
    if (updated && prompt?.key) await editText(jid, prompt.key, formatStimpaSession(updated));
  } catch (error) {
    if (!(error instanceof UserInputError)) throw error;
    await sendText(jid, userErrorText(error.message));
  } finally {
    await cleanupFiles([source?.path]);
  }
}

function formatStimpaSession(session) {
  const { effect, speed = 1 } = session.effects;
  const audio = session.audio
    ? `🔊 ${session.audio.seconds ? Math.min(10, Math.round(session.audio.seconds / speed * 10) / 10) : '?'} detik${session.sourceAudio && !session.audioReplaced ? ' (dari stiker)' : ''}`
    : '🔇 belum ada';
  return [
    `🖌️ *Sesi stimpa*${session.edits.length ? ` · ${session.edits.length} edit` : ''}`,
    `• Gambar: ${session.edits.length ? `${session.edits.length} diterima` : 'kirim hasil edit kanvas (tanpa crop)'}`,
    `• Audio: ${audio}`,
    ...(effect && effect !== 'off' ? [`• Efek audio: ${effect}`] : []),
    ...(speed !== 1 ? [`• Kecepatan: ${speed < 1 ? `-slow ${1 / speed}` : `-speed ${speed}`}`] : []),
    replyHint('Ganti audio: kirim audio/VN/video, stiker beraudio, link mp3, atau link TikTok/IG/YouTube (mis. -start 1:05 -end 1:12). Boleh audio saja tanpa edit gambar.'),
    replyHint('Ketik -fx chipmunk, -fx deep, -fx earrape (level 2–5, misalnya -fx deep3), -fx off, -speed 2, atau -slow 2.'),
    '',
    `✅ Buat ${session.animated ? 'stiker bergerak' : 'stiker'}: ${cmd(',end')} atau ✅/👍/❤️`,
    `✖️ Batal: ${cmd(',cancel')} atau ❌/👎/❎`
  ].join('\n');
}

async function finishStimpaByJid(jid, actorJid) {
  const session = state.stimpaSessions?.get(jid);
  if (!session || !state.stimpaSessions.isActor(jid, actorJid)) return false;
  if (session.busy) return true;
  const { effect, speed = 1 } = session.effects;
  if (effect && effect !== 'off' && !session.audio) {
    await sendText(jid, userErrorText('Tambahkan audio untuk memakai efek, atau ketik -fx off.'));
    return true;
  }
  if (!state.stimpaSessions.hasChanges(session)) {
    await sendText(jid, `⚠️ Ubah gambar, audio, atau kecepatan sebelum ${cmd(',end')}. Sesi masih jalan.`);
    return true;
  }
  const progress = currentProgress();
  try {
    await state.stimpaSessions.finish(jid, actorJid, async (percent) => {
      progress.update(percent);
    }, async (sticker, audio, { isAnimated = true } = {}) => {
      const quality = session.quality ?? 100;
      const finalAudio = audio ? await prepareStickerAudio(state.tools, audio.path, {
        quality, effect: effect === 'off' ? undefined : effect, speed, startSec: audio.startSec, endSec: audio.endSec
      }) : null;
      try {
        await sendStickerResult(jid, await crushStickerBuffer(sticker, quality, { speed }), { isAnimated, audio: finalAudio, strict: true });
      } finally {
        await cleanupFiles([finalAudio?.path]);
      }
    });
  } catch (error) {
    await progress.fail();
    await sendText(jid, [`❌ *Stiker gagal dibuat*`, error.message, '', replyHint('Sesi masih jalan. Kirim gambar edit baru, lalu ,end lagi.')].join('\n'));
    if (error instanceof UserInputError) return true;
    throw error;
  }
  return true;
}

async function handleToVideo(message, command, actorJid) {
  const jid = message.key.remoteJid;
  assertNoActiveSession(jid);
  const options = parseToVideoOptions(command.rawArgs);
  if (!state.tools?.ffmpeg || !state.tools?.ffprobe) throw new UserInputError('FFmpeg dan FFprobe diperlukan untuk ,tovideo.');
  const media = mediaNode(message)
    ? await downloadMessageMedia(state.sock, message, 'tovideo-source')
    : await downloadQuotedOrOwnMedia(state.sock, message, 'tovideo-source');
  if (!media) throw new UserInputError('Lampirkan gambar/video atau reply stiker dengan ,tovideo.');
  if (!['image', 'video', 'sticker'].includes(videoMediaKind(media))) {
    await cleanupFiles([media.path]);
    throw new UserInputError('Media awal ,tovideo harus gambar, video, atau stiker WhatsApp.');
  }
  const session = state.toVideoSessions.start(jid, actorJid, media, options);
  await adoptStickerMusic(session);
  const sent = await sendText(jid, formatToVideoSession(session));
  registerSessionPrompt(sent.key, jid, actorJid);
}

// A sound sticker brings its audio as the video music until the user sends other audio.
async function adoptStickerMusic(session) {
  if (session.music) return;
  const sticker = session.stickers.find((item) => stickerAudioOf(item));
  if (!sticker) return;
  const audio = await downloadStickerAudio(state.sock, sticker, 'tovideo-sticker-audio').catch(() => null);
  if (!audio) return;
  session.music = audio;
  session.musicFromSticker = true;
  session.files.push(audio.path);
}

function formatToVideoSession(session) {
  const options = session.options;
  const duration = options.durationMode === 'sync' ? 'mengikuti musik (sync)'
    : options.durationMode === 'explicit' ? `${options.durationMs / 1000}s`
      : videoMediaKind(session.source) === 'video' ? 'mengikuti video' : '5s';
  return [
    `🎬 *Sesi video* · ${options.format.toUpperCase()}`,
    `• Sumber: ${videoMediaKind(session.source) || 'kirim gambar/video template'}`,
    `• Durasi: ${duration} · speed ${options.speed || 1}× · kualitas ${options.quality}`,
    `• Stiker: ${session.stickers.length} · Musik: ${session.music ? (session.musicFromSticker ? 'dari stiker' : 'ada') : 'belum ada'}`,
    !session.source ? replyHint('Template harus sudah menampilkan stiker di posisi tujuan.') : null,
    options.format === 'gif' && session.music ? replyHint('GIF WhatsApp tidak bersuara, musik diabaikan.') : null,
    replyHint('Opsi: -start 5, -end 12, -duration 2m, -speed 2, -slow 2, -sync, -mute, -unmute, -vvol 50%, -mvol 50%, -q 80, -format gif'),
    '',
    SESSION_FOOTER
  ].filter(Boolean).join('\n');
}

async function collectToVideoItem(message, text) {
  const jid = message.key.remoteJid;
  const session = state.toVideoSessions.get(jid);
  if (!session) return;
  await state.toVideoSessions.add(state.sock, message, text);
  await adoptStickerMusic(session);
  const prompt = state.sessionPrompts.get(jid);
  if (prompt?.key) await editText(jid, prompt.key, formatToVideoSession(session));
}

async function finishToVideoByJid(jid, actorJid) {
  const session = state.toVideoSessions.get(jid);
  if (!session || !state.toVideoSessions.isActor(jid, actorJid)) return false;
  if (session.busy) return true;
  if (!session.source) {
    await sendText(jid, `⚠️ Kirim dulu gambar/video template, baru ${cmd(',end')}. Sesi masih jalan.`);
    return true;
  }
  const progress = currentProgress();
  const update = async (percent) => { progress.update(percent); };
  try {
    await state.toVideoSessions.finish(jid, actorJid, update, async (output, format) => {
      await sendBotMessage(jid, {
        video: { url: output },
        mimetype: 'video/mp4',
        ...(format === 'gif' ? { gifPlayback: true } : {})
      });
    });
  } catch (error) {
    await progress.fail();
    await sendText(jid, [`❌ *Video gagal dibuat*`, error.message, '', replyHint('Sesi masih jalan. Perbaiki sumber/opsi, lalu ,end lagi.')].join('\n'));
    if (error instanceof UserInputError) return true;
    throw error;
  }
  return true;
}

async function updatePdfProgressMessage(jid, session, latestItem = null) {
  if (!session) return sendText(jid, botText('Sesi PDF tidak ditemukan.'));
  if (latestItem?.skipped) {
    session.skippedItems = [...(session.skippedItems || []), latestItem].slice(-10);
  }
  session.latestItem = latestItem || session.latestItem || null;
  const text = formatPdfProgressMessage(session);
  if (session.progressKey) {
    await editText(jid, session.progressKey, text);
    return { key: session.progressKey };
  }
  const sent = await sendText(jid, text);
  session.progressKey = sent.key;
  return sent;
}

function formatPdfProgressMessage(session) {
  const lines = [
    `📄 *Sesi PDF* · ${session.fileName}${session.split ? ' (split)' : ''} · ${session.files.length} file`
  ];
  if (session.targetSizeBytes) lines.push(`• Target ukuran: ${formatBytes(session.targetSizeBytes)} (${session.targetSizeBytes} byte)`);
  if (session.maxSizeBytes) lines.push(`• Maks ukuran: ${formatBytes(session.maxSizeBytes)}`);
  if (session.split) lines.push('• Mode split: tiap media jadi PDF sendiri');
  if (session.maxSizeBytes || session.targetSizeBytes) lines.push(replyHint('Kalau perlu dikompres, halaman jadi gambar dan teks tidak bisa diseleksi.'));
  if (session.latestItem) {
    lines.push(
      session.latestItem.skipped
        ? `⚠️ Dilewati: ${session.latestItem.fileName} (${session.latestItem.reason})`
        : `➕ Masuk: ${session.latestItem.fileName} (#${session.latestItem.order})`
    );
  }
  if (session.files.length) {
    lines.push('', '*File:*');
    for (const item of [...session.files].sort((a, b) => a.order - b.order || a.addedAt - b.addedAt)) {
      lines.push(`${item.order}. ${item.fileName}`);
    }
  }
  if (session.skippedItems?.length) {
    lines.push('', '*Dilewati:*');
    for (const item of session.skippedItems) lines.push(`• ${item.fileName}: ${item.reason}`);
  }
  lines.push('', replyHint('Kirim/reply media atau dokumen. Caption angka = urutan halaman.'));
  lines.push('', SESSION_FOOTER);
  return lines.join('\n');
}

async function handleEndPdfByJid(jid, actorJid) {
  const session = state.pdfSessions.end(jid, actorJid);
  if (!session) {
    await sendText(jid, botText('Tidak ada sesi PDF aktif.'));
    return false;
  }
  try {
    if (session.split) {
      const pdfs = await state.pdfSessions.buildSplit(session);
      for (const file of pdfs) {
        await sendBotMessage(jid, {
          document: file.buffer,
          ...(file.rasterized ? { caption: 'PDF dikompres menjadi gambar; teks tidak lagi bisa diseleksi.' } : {}),
          mimetype: 'application/pdf',
          fileName: file.fileName
        });
      }
    } else {
      const pdf = await state.pdfSessions.build(session);
      await sendBotMessage(jid, {
        document: pdf,
        ...(session.rasterized ? { caption: 'PDF dikompres menjadi gambar; teks tidak lagi bisa diseleksi.' } : {}),
        mimetype: 'application/pdf',
        fileName: session.fileName || `${PDF_DEFAULT_FILE_NAME}-${Date.now()}.pdf`
      });
    }
  } finally {
    await state.pdfSessions.cleanup(session);
  }
  return true;
}

async function handleSave(message, command, actorJid) {
  const update = parseSaveUpdate(command);
  if (update) {
    const jid = message.key.remoteJid;
    assertNoActiveSession(jid);
    const { item, title } = await prepareSavedUpdate(update.query, update.newTitle);
    const previewCount = Math.min(2, visibleRecordedEntries(item.entries || []).length);
    if (previewCount) {
      await sendText(jid, botText(`Isi terakhir save #${item.id} "${item.title}" (${previewCount} item):`));
      await sendRecentSaved(botSender(), jid, item);
    }
    state.saveRecorder.startUpdate(jid, item, title, actorJid);
    const sent = await sendText(jid, botText(`Mulai tambah isi save #${item.id} "${item.title}"${title !== item.title ? ` menjadi "${title}"` : ''}. Kirim konten tambahan lalu ,end untuk simpan atau ,cancel untuk batal. Isi lama tetap ada dan ID tidak berubah.`));
    registerSessionPrompt(sent.key, jid, actorJid);
    return;
  }
  const { title, firstText } = parseSaveStart(command);
  assertNoActiveSession(message.key.remoteJid);
  await assertSavedTitleAvailable(title);
  const session = state.saveRecorder.start(message.key.remoteJid, title, firstText, actorJid);
  const sent = await sendText(message.key.remoteJid, botText(`Mulai rekam save "${session.title}". Kirim teks, media, lokasi, kontak, poll, atau event lalu ,end untuk simpan atau ,cancel untuk batal.`));
  registerSessionPrompt(sent.key, message.key.remoteJid, actorJid);
}

async function handleAnticall(message, command, actorJid) {
  const jid = message.key.remoteJid;
  const action = (command.args[0] || '').toLowerCase();
  if (!action) {
    await sendText(jid, formatAnticallStatus(state.anticall.snapshot()));
    return;
  }

  if (action === 'new') {
    assertNoActiveSession(jid);
    if (state.anticall.hasMessage()) {
      await requestConfirmation(jid, actorJid, {
        title: 'Ganti pesan anticall',
        description: 'Pesan anticall lama tetap dipakai sampai rekaman baru selesai disimpan dengan ,end.',
        execute: async () => startAnticallRecording(jid, actorJid)
      });
      return;
    }
    await startAnticallRecording(jid, actorJid);
    return;
  }

  if (action === 'except') {
    await handleAnticallException(jid, command, actorJid);
    return;
  }

  if (action === 'on' || action === 'off') {
    const snapshot = await state.anticall.setEnabled(action === 'on');
    await sendText(jid, botText(`Anticall ${snapshot.enabled ? 'aktif' : 'nonaktif'}. Pesan: ${snapshot.hasMessage ? `${snapshot.entryCount} item` : 'belum ada'}.`));
    return;
  }

  throw new UserInputError('Format: ,anticall [new|on|off|except]');
}

async function startAnticallRecording(jid, actorJid) {
  assertNoActiveSession(jid);
  await state.anticall.start(jid, actorJid);
  const sent = await sendText(jid, botText('Mulai rekam pesan anticall. Kirim teks, media, lokasi, kontak, poll, atau event lalu ,end untuk simpan atau ,cancel untuk batal.'));
  registerSessionPrompt(sent.key, jid, actorJid);
}

async function handleAnticallException(jid, command, actorJid) {
  const subaction = (command.args[1] || 'list').toLowerCase();
  if (subaction === 'list') {
    await sendAnticallExceptionList(jid, actorJid);
    return;
  }
  if (subaction === 'add') {
    const input = command.args.slice(2).join(' ').trim();
    if (!input) throw new UserInputError('Format: ,anticall except add <nomor>');
    const item = await state.anticall.addException(input);
    invalidateListKind('anticall-exceptions');
    await sendText(jid, botText(`Exception anticall #${item.id} ${item.title} ditambahkan.`));
    return;
  }
  if (subaction === 'del') {
    const query = command.args.slice(2).join(' ').trim();
    if (!query) throw new UserInputError('Format: ,anticall except del <nomor|id>');
    const item = await state.anticall.deleteException(query);
    invalidateListKind('anticall-exceptions');
    await sendText(jid, botText(`Exception anticall #${item.id} ${item.title} dihapus.`));
    return;
  }
  throw new UserInputError('Format: ,anticall except list|add|del <nomor|id>');
}

async function sendAnticallExceptionList(jid, actorJid) {
  await sendReactionList(jid, actorJid, 'anticall-exceptions', state.anticall.listExceptions(), {
    emptyText: 'Belum ada exception anticall.',
    formatItem: (item) => `#${item.id} - ${item.title}`,
    deleteTitle: (item) => `Hapus exception anticall #${item.id}`,
    deleteDescription: 'Nomor ini akan kembali ditolak saat anticall aktif.',
    deleteItem: async (item) => {
      const deleted = await state.anticall.deleteException(item.id);
      return `Exception anticall #${deleted.id} ${deleted.title} dihapus.`;
    }
  });
}

async function handleLoad(message, command, actorJid) {
  const jid = message.key.remoteJid;
  if (!command.args.length) {
    await sendSavedList(jid, actorJid);
    return;
  }
  if (['change', 'rename'].includes(command.args[0].toLowerCase())) {
    const query = command.args[1];
    const newTitle = command.args.slice(2).join(' ').trim();
    if (!query || !newTitle) throw new UserInputError('Format: ,load rename <id|"judul-lama"> <judul-baru>');
    const item = await renameSaved(query, newTitle);
    invalidateListKind('saved');
    await sendText(jid, botText(`Save #${item.id} diganti judul menjadi "${item.title}".`));
    return;
  }
  if (command.args[0].toLowerCase() === 'del') {
    const query = command.args.slice(1).join(' ').trim();
    if (!query) throw new UserInputError('Format: ,load del <id|judul>');
    await requestConfirmation(jid, actorJid, {
      title: `Hapus save "${query}"`,
      description: 'Save ini akan dihapus permanen.',
      execute: async () => {
        const item = await deleteSaved(query);
        invalidateListKind('saved');
        await sendText(jid, botText(`Save #${item.id} "${item.title}" dihapus.`));
      }
    });
    return;
  }
  const query = command.rawArgs.trim();
  const item = await getSaved(query);
  if (!item) throw new UserInputError(`Save "${query}" tidak ditemukan.`);
  await sendSaved(botSender(), jid, item);
}

async function sendSavedList(jid, actorJid) {
  await sendReactionList(jid, actorJid, 'saved', await listSaved(), {
    emptyText: 'Belum ada pesan tersimpan.',
    formatItem: (item) => formatSavedList([item]),
    deleteTitle: (item) => `Hapus save #${item.id}`,
    deleteDescription: 'Save ini akan dihapus permanen.',
    deleteItem: async (item) => {
      const deleted = await deleteSaved(item.id);
      return `Save #${deleted.id} "${deleted.title}" dihapus.`;
    }
  });
}

async function sendNoteList(jid, actorJid) {
  const notesFile = state.notesFile;
  await sendReactionList(jid, actorJid, 'notes', await listNotes(notesFile), {
    emptyText: 'Belum ada note.',
    formatItem: (item) => `#${item.id} - ${item.title}`,
    deleteTitle: (item) => `Hapus note #${item.id}`,
    deleteDescription: 'Note ini akan dihapus permanen.',
    deleteItem: async (item) => handleNoteCommand({ args: ['del', String(item.id)], rawArgs: `del ${item.id}` }, notesFile)
  });
}

async function sendLinkList(jid, actorJid) {
  const linksFile = state.linksFile;
  await sendReactionList(jid, actorJid, 'links', await listLinks(linksFile), {
    emptyText: 'Belum ada link.',
    formatItem: (item) => `#${item.id} - ${item.title}`,
    deleteTitle: (item) => `Hapus link #${item.id}`,
    deleteDescription: 'Link ini akan dihapus permanen.',
    deleteItem: async (item) => handleLinkCommand({ args: ['del', String(item.id)], rawArgs: `del ${item.id}` }, linksFile)
  });
}

async function sendWolList(jid, actorJid) {
  await sendReactionList(jid, actorJid, 'wol', await listWol(), {
    emptyText: 'Belum ada MAC WOL tersimpan.',
    formatItem: (item) => `#${item.id} - ${item.mac}`,
    deleteTitle: (item) => `Hapus WOL #${item.id}`,
    deleteDescription: 'Entry Wake-on-LAN ini akan dihapus permanen.',
    deleteItem: async (item) => handleWolCommand({ args: ['del', String(item.id)], rawArgs: `del ${item.id}` })
  });
}

async function finishSaveByJid(jid, actorJid) {
  const item = await state.saveRecorder.finish(jid, actorJid);
  if (!item) return false;
  invalidateListKind('saved');
  const action = item.appendedCount ? `ditambah ${item.appendedCount} item` : 'tersimpan';
  await sendText(jid, botText(`Save #${item.id} "${item.title}" ${action} (${item.entries.length} item total).`));
  return true;
}

async function finishAnticallByJid(jid, actorJid) {
  const snapshot = await state.anticall.finish(jid, actorJid);
  if (!snapshot) return false;
  await sendText(
    jid,
    `Pesan anticall tersimpan (${snapshot.entryCount} item). Status: ${snapshot.enabled ? 'aktif' : 'nonaktif'}.`
  );
  return true;
}

async function cancelActiveSessionByJid(jid, actorJid) {
  if (await state.saveRecorder.cancel(jid, actorJid)) {
    await sendText(jid, botText('Rekaman save dibatalkan.'));
    return true;
  }
  if (await state.taskRecorder.cancel(jid, actorJid)) {
    await sendText(jid, botText('Rekaman task dibatalkan.'));
    return true;
  }
  if (await state.anticall.cancel(jid, actorJid)) {
    await sendText(jid, botText('Rekaman anticall dibatalkan.'));
    return true;
  }
  if (await state.cintaRecorder?.cancel(jid, actorJid)) {
    await sendText(jid, botText('Rekaman cinta dibatalkan.'));
    return true;
  }

  const pdfSession = state.pdfSessions.end(jid, actorJid);
  if (pdfSession) {
    await state.pdfSessions.cleanup(pdfSession);
    await sendText(jid, botText('Sesi PDF dibatalkan.'));
    return true;
  }

  if (await state.toVideoSessions.cancel(jid, actorJid)) {
    await sendText(jid, botText('Sesi video dibatalkan.'));
    return true;
  }
  if (await state.stimpaSessions?.cancel(jid, actorJid)) {
    await sendText(jid, botText('Sesi stimpa dibatalkan.'));
    return true;
  }

  if (await state.qrSessions.cancel(jid, actorJid)) {
    await sendText(jid, botText('Sesi QR dibatalkan.'));
    return true;
  }

  if (await state.restoreSessions.cancel(jid, actorJid)) {
    await sendText(jid, botText('Sesi restore dibatalkan.'));
    return true;
  }

  return false;
}

async function handleCancelByJid(jid, actorJid) {
  if (activeSessionActorMatches(jid, actorJid)) { state.reactionActions.clearScope(`session:${jid}:${actorJid}`); state.sessionPrompts.delete(jid); }
  let cancelled = false;
  if (state.confirmStore.cancel(jid, actorJid)) {
    cancelled = true;
    await sendText(jid, botText('Konfirmasi dibatalkan.'));
  }
  if (await cancelActiveSessionByJid(jid, actorJid)) cancelled = true;
  if (!cancelled) await sendText(jid, botText('Tidak ada sesi aktif atau konfirmasi pending.'));
  return cancelled;
}

async function handleEndSession(jid, actorJid) {
  const result = await finishActiveSession(jid, actorJid);
  if (result && !activeSessionType(jid)) {
    state.sessionPrompts.delete(jid);
    state.reactionActions.clearScope(`session:${jid}:${actorJid}`);
  }
  return result;
}
async function finishActiveSession(jid, actorJid) {
  if (await finishSaveByJid(jid, actorJid)) return true;
  const task = await state.taskRecorder.finish(jid, actorJid);
  if (task) {
    await sendText(jid, botText(`Task #${task.id} dibuat untuk ${task.targetName || `+${task.targetJid.split('@')[0]}`}. Berikutnya: ${formatWib(task.nextRunAt)}`));
    return true;
  }
  if (await finishAnticallByJid(jid, actorJid)) return true;
  if (await finishCintaByJid(jid, actorJid)) return true;
  if (await finishQrByJid(jid, actorJid)) return true;
  if (await finishToVideoByJid(jid, actorJid)) return true;
  if (await finishStimpaByJid(jid, actorJid)) return true;
  if (state.restoreSessions.has(jid)) {
    if (!activeSessionActorMatches(jid, actorJid)) return false;
    const session = state.restoreSessions.sessions.get(jid);
    if (session.mode === 'save') {
      if (session.phase === 'upload') {
        const result = await state.restoreSessions.prepareSaved(session);
        await sendText(jid, botText(`Backup terbaca: ${result.count} save dari ${result.parts} part.\n1. Semua save\n2. Pilih save tertentu\n0. Kembali ke unggah ZIP\nKetik angka pilihan.`));
      } else if (session.phase === 'select') {
        if (!session.selectedIds.size) throw new UserInputError('Pilih setidaknya satu save dari daftar.');
        session.phase = 'mode';
        await sendSaveRestoreMode(jid, session);
      } else if (session.phase === 'scope') {
        await sendSaveRestoreScope(jid, session);
      } else {
        await sendSaveRestoreMode(jid, session);
      }
      return true;
    }
    await requestConfirmation(jid, actorJid, {
      title: 'Restore data',
      description: 'Folder data/ akan ditimpa dari file restore yang sudah dikirim.',
      execute: async () => finishRestoreByJid(jid, actorJid)
    });
    return true;
  }
  return handleEndPdfByJid(jid, actorJid);
}

async function finishQrByJid(jid, actorJid) {
  const session = state.qrSessions.end(jid, actorJid);
  if (!session) return false;
  const failures = [];
  let sentCount = 0;
  try {
    if (!session.items.length) {
      await sendText(jid, botText('Sesi QR selesai, tetapi belum ada pesan yang diterima.'));
      return true;
    }
    for (const [index, item] of session.items.entries()) {
      try {
        const image = await makeQrCode(item.text, {
          style: session.style,
          background: session.background,
          iconMedia: item.iconMedia,
          tools: state.tools
        });
        await sendBotMessage(jid, { image, mimetype: 'image/png' }, { quoted: item.sourceMessage });
        sentCount += 1;
      } catch (error) {
        failures.push(`#${index + 1}: ${error instanceof UserInputError ? error.message : 'Gagal diproses.'}`);
        await logger.warn('QR session item failed', {
          jid,
          actorJid,
          item: index + 1,
          error: error.message
        });
      }
    }
    const summary = [`Sesi QR selesai: ${sentCount}/${session.items.length} QR berhasil dikirim.`];
    if (failures.length) summary.push('Gagal:', ...failures);
    await sendText(jid, summary.join('\n'));
    return true;
  } finally {
    await state.qrSessions.cleanup(session);
  }
}

async function finishRestoreByJid(jid, actorJid) {
  const session = state.restoreSessions.end(jid, actorJid);
  if (!session) return false;
  if (session.mode === 'save') {
    try {
      if (state.saveRecorder.sessions.size) throw new UserInputError('Selesaikan sesi ,save yang masih aktif sebelum restore save.');
      const result = await state.restoreSessions.restoreSaved(session);
      invalidateListKind('saved');
      await sendText(jid, botText(`Restore save selesai: ${result.restored} save dipulihkan (${result.mode === 'merge' ? 'gabung' : 'timpa'}). Total sekarang ${result.total} save.`));
    } finally {
      await state.restoreSessions.cleanup(session);
    }
    return true;
  }
  state.scheduler?.stop();
  state.reminderScheduler?.stop();
  try {
    const result = await state.restoreSessions.restore(session);
    await sendText(jid, botText(`Restore selesai. ${result.parts} part diproses, ${result.extracted} file diekstrak ke data/.`));
  } finally {
    if (isBotEnabled()) {
      state.scheduler?.start();
      state.reminderScheduler?.start();
    }
  }
  return true;
}

async function maybeCollectRestorePart(message) {
  if (!state.restoreSessions.has(message.key.remoteJid)) return false;
  const session = state.restoreSessions.sessions.get(message.key.remoteJid);
  if (session.mode === 'save' && session.phase !== 'upload') {
    await handleSaveRestoreChoice(message.key.remoteJid, session.actorJid, getMessageText(message));
    return true;
  }
  const item = await state.restoreSessions.add(state.sock, message);
  if (item) {
    await sendText(message.key.remoteJid, botText(`Restore part diterima: ${item.fileName}`));
    return true;
  }
  await sendText(message.key.remoteJid, botText('Kirim dokumen .zip untuk restore, atau ketik ,end jika semua part sudah dikirim.'));
  return true;
}

async function sendSaveRestoreScope(jid, session) {
  await sendText(jid, botText(`Backup berisi ${session.savedItems.length} save.\n1. Semua save\n2. Pilih save tertentu\n0. Kembali ke unggah ZIP`));
}

async function sendSaveRestoreList(jid, session) {
  const start = session.page * 10;
  const items = session.savedItems.slice(start, start + 10);
  const lines = [`Pilih save (halaman ${session.page + 1}/${Math.ceil(session.savedItems.length / 10)}). Ketik angka untuk menandai/melepas:`];
  lines.push(...items.map((item, index) => `${index + 1}. ${session.selectedIds.has(item.id) ? '✅ ' : ''}#${item.id} ${item.title} (${item.entries.length} item)`));
  if (start + 10 < session.savedItems.length) lines.push('11. Halaman berikutnya');
  if (session.page) lines.push('12. Halaman sebelumnya');
  lines.push('0. Kembali', `Terpilih: ${session.selectedIds.size}. Ketik ,end untuk lanjut.`);
  await sendText(jid, lines.join('\n'));
}

async function sendSaveRestoreMode(jid, session) {
  await sendText(jid, botText(`${session.selectedIds.size} save dipilih.\n1. Timpa seluruh koleksi save sekarang dengan pilihan backup\n2. Gabung sebagai save baru (judul bentrok diberi pembeda)\n0. Kembali`));
}

async function handleSaveRestoreChoice(jid, actorJid, text) {
  const session = state.restoreSessions.sessions.get(jid);
  if (!session || session.mode !== 'save' || session.actorJid !== actorJid) return false;
  const choice = String(text || '').trim();
  if (session.phase === 'scope') {
    if (choice === '0') {
      session.phase = 'upload';
      await sendText(jid, botText('Kirim ZIP/part backup tambahan, lalu ketik ,end.'));
    } else if (choice === '1') {
      session.scopeSelection = 'all';
      session.selectedIds = new Set(session.savedItems.map((item) => item.id));
      session.phase = 'mode';
      await sendSaveRestoreMode(jid, session);
    } else if (choice === '2') {
      session.scopeSelection = 'selected';
      session.selectedIds.clear();
      session.page = 0;
      session.phase = 'select';
      await sendSaveRestoreList(jid, session);
    } else await sendSaveRestoreScope(jid, session);
  } else if (session.phase === 'select') {
    const start = session.page * 10;
    if (choice === '0') {
      session.phase = 'scope';
      await sendSaveRestoreScope(jid, session);
    } else if (choice === '11' && start + 10 < session.savedItems.length) {
      session.page++;
      await sendSaveRestoreList(jid, session);
    } else if (choice === '12' && session.page) {
      session.page--;
      await sendSaveRestoreList(jid, session);
    } else if (/^(?:[1-9]|10)$/.test(choice) && session.savedItems[start + Number(choice) - 1]) {
      const id = session.savedItems[start + Number(choice) - 1].id;
      if (session.selectedIds.has(id)) session.selectedIds.delete(id);
      else session.selectedIds.add(id);
      await sendSaveRestoreList(jid, session);
    } else await sendSaveRestoreList(jid, session);
  } else if (session.phase === 'mode') {
    if (choice === '0') {
      session.phase = session.scopeSelection === 'selected' ? 'select' : 'scope';
      if (session.phase === 'select') await sendSaveRestoreList(jid, session);
      else await sendSaveRestoreScope(jid, session);
    } else if (choice === '1' || choice === '2') {
      session.restoreMode = choice === '1' ? 'overwrite' : 'merge';
      const count = session.selectedIds.size;
      await requestConfirmation(jid, actorJid, {
        title: `Restore ${count} save (${session.restoreMode === 'overwrite' ? 'timpa' : 'gabung'})`,
        description: session.restoreMode === 'overwrite'
          ? `Seluruh koleksi save sekarang akan diganti oleh ${count} save yang dipilih dari backup. Data fitur lain tetap.`
          : `${count} save dari backup akan ditambahkan sebagai save baru. Data save sekarang tetap.`,
        execute: async () => finishRestoreByJid(jid, actorJid)
      });
    } else await sendSaveRestoreMode(jid, session);
  }
  return true;
}

async function maybeCollectPdfItem(message, text) {
  if (!state.pdfSessions.has(message.key.remoteJid)) return false;
  if (!mediaNode(message) && !quotedMediaNode(message)) return false;
  const order = parsePdfOrderText(text);
  const item = await state.pdfSessions.addAny(state.sock, message, order);
  if (item) await updatePdfProgressMessage(message.key.remoteJid, state.pdfSessions.get(message.key.remoteJid), item);
  return Boolean(item);
}

async function handleReminder(message, command) {
  const { flags, positional } = readCommandFlags(command.rawArgs, { values: ['duration'] });
  const args = flags.duration === undefined ? command.args : [...positional.map(({ value }) => value), flags.duration];
  if (args.length === 1) {
    const jid = message.key.remoteJid;
    assertNoActiveSession(jid);
    const intervalMs = parseDurationMs(args[0]);
    const actorJid = messageActorJid(message);
    const target = resolveDestinationInput(PRIMARY_TARGET_NAME, actorJid);
    state.taskRecorder.start(jid, { targetInput: PRIMARY_TARGET_NAME, intervalMs, count: 1, loop: false }, actorJid, target);
    const sent = await sendText(jid, botText('Listening reminder. Kirim teks/media/VN/lokasi. Selesai: ,end atau ✅/👍/❤️. Batal: ,cancel atau ❌/👎/❎.'));
    registerSessionPrompt(sent.key, jid, actorJid);
    return;
  }
  const reminder = await createReminder(args);
  await sendText(message.key.remoteJid, botText(`Reminder #${reminder.id} dibuat. Terkirim dalam ${formatCountdown(new Date(reminder.dueAt).getTime() - Date.now())} ke ${PRIMARY_TARGET_NAME}.`));
}

async function handleClear(jid) {
  if (hasAnyTempSession()) throw new UserInputError('Tidak bisa clear temp saat ada sesi save/anticall/PDF/QR/restore aktif.');
  await cleanupStartupTemp();
  await sendText(jid, botText('Temp dibersihkan.'));
}

async function handleBackup(jid, command = { args: [] }) {
  if ((command.args[0] || '').toLowerCase() === 'auth') {
    const result = await runAuthBackup();
    await sendText(jid, botText(`Backup auth selesai: ${result.name} (${formatBytes(result.size)})\nFolder: ${path.dirname(result.file)}\nSimpan ${Math.max(1, Number(APP_CONFIG.backup?.authKeep) || AUTH_BACKUP_KEEP)} terakhir.`));
    return;
  }
  storageTarget('backup');
  await sendText(jid, botText('Membuat backup data/...'));
  const files = await runConfiguredBackup();
  await sendText(jid, botText(`Backup selesai ke ${formatDestinationLine('backup')}:\n${files.join('\n')}`));
}

async function handleLog(jid, command) {
  const { flags, positional } = readCommandFlags(command.rawArgs, { values: ['lines'], strict: true });
  if (flags.lines !== undefined && (positional.length || !/^[1-9]\d*$/.test(flags.lines))) {
    throw new UserInputError('Format: ,log -lines <jumlah baris>.');
  }
  const lines = Number(flags.lines ?? (command.args[0] || 30));
  const limit = Number.isInteger(lines) && lines > 0 ? Math.min(lines, 80) : 30;
  const entries = await fs.readdir(LOG_DIR).catch(() => []);
  const files = entries
    .filter((name) => /^bot-\d{4}-\d{2}-\d{2}\.log$/.test(name))
    .sort()
    .reverse();
  if (!files.length) {
    await sendText(jid, botText('Belum ada file log.'));
    return;
  }
  const content = await fs.readFile(path.join(LOG_DIR, files[0]), 'utf8');
  const tail = content.trim().split(/\r?\n/).slice(-limit).map(formatLogLine).join('\n');
  await sendText(jid, tail || 'Log kosong.');
}

function formatLogLine(line) {
  try {
    const item = JSON.parse(line);
    const meta = item.meta ? ` ${JSON.stringify(item.meta).slice(0, 300)}` : '';
    return `[${item.time}] ${item.level}: ${item.message}${meta}`;
  } catch {
    return line;
  }
}

async function handleNet(jid) {
  const started = Date.now();
  const [publicIp, trace, dnsInfo, latency, download] = await Promise.all([
    fetchText('https://api.ipify.org?format=text', 5000).catch(async (error) => { await logger.warn('Network probe failed', { error: error.message }); return 'gagal'; }),
    fetchText('https://www.cloudflare.com/cdn-cgi/trace', 5000).catch(() => ''),
    getDnsInfo(),
    measureHttpLatency('https://www.cloudflare.com/cdn-cgi/trace'),
    measureDownloadSpeed('https://speed.cloudflare.com/__down?bytes=1048576')
  ]);
  const traceMap = parseCloudflareTrace(trace);
  const nets = Object.values(os.networkInterfaces())
    .flat()
    .filter((item) => item && !item.internal)
    .map((item) => `${item.family} ${item.address}`)
    .slice(0, 8);
  await sendText(jid, [
    'Network info:',
    `Public IP: ${publicIp}`,
    traceMap.loc ? `Lokasi CF: ${traceMap.loc}` : null,
    traceMap.colo ? `Cloudflare colo: ${traceMap.colo}` : null,
    `DNS lookup: ${dnsInfo}`,
    `HTTP latency: ${latency}`,
    `Download test: ${download}`,
    `Local IP: ${nets.join(', ') || 'unavailable'}`,
    `Selesai dalam ${Date.now() - started}ms`
  ].filter(Boolean).join('\n'));
}

async function fetchText(url, timeoutMs = 5000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.text()).trim();
}

async function getDnsInfo() {
  const start = Date.now();
  try {
    const addresses = await dns.resolve4('cloudflare.com');
    return `${Date.now() - start}ms (${addresses.slice(0, 3).join(', ')})`;
  } catch (error) {
    await logger.warn('Network probe failed', { error: error.message });
    return 'gagal';
  }
}

async function measureHttpLatency(url) {
  const start = Date.now();
  try {
    const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5000), cache: 'no-store' });
    return `${Date.now() - start}ms (HTTP ${response.status})`;
  } catch (error) {
    await logger.warn('Network probe failed', { error: error.message });
    return 'gagal';
  }
}

async function measureDownloadSpeed(url) {
  const start = Date.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(12000), cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    const seconds = Math.max(0.001, (Date.now() - start) / 1000);
    const mbps = (buffer.length * 8) / seconds / 1_000_000;
    return `${formatBytes(buffer.length)} in ${seconds.toFixed(2)}s (${mbps.toFixed(2)} Mbps)`;
  } catch (error) {
    await logger.warn('Network probe failed', { error: error.message });
    return 'gagal';
  }
}

function parseCloudflareTrace(text) {
  const result = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const [key, ...rest] = line.split('=');
    if (key) result[key] = rest.join('=');
  }
  return result;
}

async function handleButton(message, command) {
  const jid = message.key.remoteJid;
  const text = command.rawArgs.trim();
  if (!text) throw new UserInputError('Format: ,button <pesan>');
  const buttonId = text.startsWith(COMMAND_PREFIX) ? text : `${COMMAND_PREFIX}${text}`;
  const content = proto.Message.fromObject({
    buttonsMessage: {
      contentText: text,
      footerText: BOT_NAME,
      buttons: [
        {
          buttonId,
          buttonText: { displayText: text },
          type: 1
        }
      ],
      headerType: 1
    }
  });
  const waMessage = generateWAMessageFromContent(jid, content, {
    userJid: ownUserJid()
  });
  await state.sock.relayMessage(jid, waMessage.message, { messageId: waMessage.key.id });
}

async function handleAllow(message, command) {
  const jid = message.key.remoteJid;
  const { scope, enabled } = parseAllowArgs(command.args);
  const commands = [...PUBLIC_COMMANDS]
    .map((name) => `${COMMAND_PREFIX}${name}`)
    .join(', ');
  if (scope === 'all') {
    const snapshot = await state.commandAccess.setAll(enabled);
    await sendText(jid, [
      `Akses publik semua chat: ${snapshot.all ? 'aktif' : 'nonaktif'}.`,
      `Command publik: ${commands}.`,
      enabled ? null : 'Semua izin here juga dihapus.'
    ].filter(Boolean).join('\n'));
    return;
  }

  const snapshot = await state.commandAccess.setHere(jid, enabled);
  const holder = enabled && jid.endsWith('@g.us') ? state.workerStore?.publicChatHolder(jid) : null;
  await sendText(jid, [
    `Akses publik chat ini: ${snapshot.chats[jid] ? 'aktif' : 'nonaktif'}.`,
    `Command publik: ${commands}.`,
    holder ? `Catatan: worker #${holder.id} juga membuka grup ini, tapi command publik sekarang dijawab bot admin.` : null,
    snapshot.all ? 'Catatan: akses all sedang aktif, jadi semua chat tetap diizinkan.' : null
  ].filter(Boolean).join('\n'));
}

async function handlePauseCommand(message, command, context) {
  if (!context.isOwner) throw new UserInputError(`Command ,${command.name} hanya bisa dipakai nomor yang terhubung ke session bot.`);
  const jid = message.key.remoteJid;
  const snapshot = await state.botState.setEnabled(command.name === 'resume');
  applyBotRuntimeState();
  if (!snapshot.enabled) stopHostedGames('me');
  await sendText(jid, snapshot.enabled ? 'Bot aktif kembali.' : 'Bot di-pause. Ketik ,resume untuk mengaktifkan lagi.');
}

async function handleAdminCommand(message, command, context) {
  if (!context.isOwner) throw new UserInputError('Command ,admin hanya bisa dipakai nomor yang terhubung ke session bot.');
  const jid = message.key.remoteJid;
  const action = (command.args[0] || 'list').toLowerCase();
  if (action === 'list') {
    await sendAdminList(jid, context.actorJid);
    return;
  }
  if (action === 'add') {
    const input = command.args.slice(1).join(' ').trim();
    if (!input) throw new UserInputError('Format: ,admin add <nomor>');
    const adminJid = normalizePhoneToWhatsAppJid(input);
    await requestConfirmation(jid, context.actorJid, {
      title: `Tambah admin ${displayPhoneFromJid(adminJid)}`,
      description: 'Admin tambahan bisa memakai command non-server saat akses publik aktif.',
      execute: async () => {
        const item = await state.commandAccess.addAdmin(adminJid);
        invalidateListKind('admins');
        await sendText(jid, botText(`Admin #${item.id} ${item.title} ditambahkan.`));
      }
    });
    return;
  }
  if (action === 'del') {
    const query = command.args.slice(1).join(' ').trim();
    if (!query) throw new UserInputError('Format: ,admin del <nomor|id>');
    await requestConfirmation(jid, context.actorJid, {
      title: `Hapus admin "${query}"`,
      description: 'Nomor ini tidak lagi bisa memakai akses admin tambahan.',
      execute: async () => {
        const item = await state.commandAccess.deleteAdmin(query);
        invalidateListKind('admins');
        await sendText(jid, botText(`Admin #${item.id} ${item.title} dihapus.`));
      }
    });
    return;
  }
  throw new UserInputError('Format: ,admin list|add|del <nomor|id>');
}

async function sendAdminList(jid, actorJid) {
  await sendReactionList(jid, actorJid, 'admins', state.commandAccess.listAdmins(), {
    emptyText: 'Belum ada admin tambahan.',
    formatItem: (item) => `#${item.id} - ${item.title}`,
    deleteTitle: (item) => `Hapus admin #${item.id}`,
    deleteDescription: 'Nomor ini tidak lagi bisa memakai akses admin tambahan.',
    deleteItem: async (item) => {
      const deleted = await state.commandAccess.deleteAdmin(item.id);
      return `Admin #${deleted.id} ${deleted.title} dihapus.`;
    }
  });
}

async function handleConfigCommand(message, command, context) {
  if (!context.isOwner) throw new UserInputError('Command ,config hanya bisa dipakai nomor yang terhubung ke session bot.');
  const jid = message.key.remoteJid;
  const action = (command.args[0] || '').toLowerCase();
  if (!action) {
    const lines = ['Config yang bisa diubah:'];
    for (const item of configKeyList()) {
      lines.push(`- ${item.key}: ${item.label} = ${formatConfigValue(state.runtimeConfig.get(item.key))}`);
    }
    lines.push('', 'Format: ,config get <key> atau ,config set <key> <value>');
    await sendText(jid, lines.join('\n'));
    return;
  }
  if (action === 'get') {
    const key = command.args[1];
    if (!key) throw new UserInputError('Format: ,config get <key>');
    await sendText(jid, `${key} = ${formatConfigValue(state.runtimeConfig.get(key))}`);
    return;
  }
  if (action === 'set') {
    const key = command.args[1];
    const value = command.args.slice(2).join(' ').trim();
    if (!key || !value) throw new UserInputError('Format: ,config set <key> <value>');
    const def = configKeyList().find((item) => item.key === key);
    if (!def) throw new UserInputError(`Config "${key}" tidak bisa diubah. Ketik ,config untuk daftar key.`);
    let saved;
    if (def.type === 'destination') {
      saved = await state.runtimeConfig.setDestination(key, resolveDestinationInput(value, context.actorJid, { requireGroup: key === 'dest.errors' }));
      const feature = key === 'dest.saved' ? 'statussave' : key.slice(5);
      if (STORAGE_FEATURES.includes(feature)) await state.runtimeConfig.setStorage(feature, 'group', saved);
    } else {
      saved = await state.runtimeConfig.set(key, value);
    }
    if (key.startsWith('backup.')) applyBotRuntimeState();
    await sendText(jid, botText(`Config ${key} disimpan: ${formatConfigValue(saved)}`));
    return;
  }
  throw new UserInputError('Format: ,config [get|set] <key> <value>');
}

async function handleChangedMsgCommand(message, command, context) {
  if (!context.isOwner) throw new UserInputError('Command ,changedmsg hanya bisa dipakai nomor yang terhubung ke session bot.');
  const jid = message.key.remoteJid;
  const action = (command.args[0] || 'list').toLowerCase();
  if (action === 'list') {
    await sendChangedMsgAllowList(jid, context.actorJid);
    return;
  }
  if (action === 'allow' || action === 'add') {
    const input = command.args.slice(1).join(' ').trim();
    if (!input) throw new UserInputError('Format: ,changedmsg allow <nama-grup|jid>');
    const destination = resolveDestinationInput(input, context.actorJid, { requireGroup: true });
    const item = await state.changedMessages.addAllowed(destination);
    invalidateListKind('changedmsg-allow');
    await sendText(jid, botText(`Changedmsg allowlist #${item.id} ditambahkan: ${item.savedName} (${shortJid(item.jid)}).`));
    return;
  }
  if (action === 'del' || action === 'delete') {
    const query = command.args.slice(1).join(' ').trim();
    if (!query) throw new UserInputError('Format: ,changedmsg del <id|nama-grup|jid>');
    await requestConfirmation(jid, context.actorJid, {
      title: `Hapus allowlist changedmsg "${query}"`,
      description: 'Grup ini tidak lagi dipantau untuk logs/changedmsg.',
      execute: async () => {
        const item = await state.changedMessages.deleteAllowed(query);
        invalidateListKind('changedmsg-allow');
        await sendText(jid, botText(`Changedmsg allowlist #${item.id} ${item.savedName} dihapus.`));
      }
    });
    return;
  }
  throw new UserInputError('Format: ,changedmsg list|allow|del <group|id>');
}

async function sendChangedMsgAllowList(jid, actorJid) {
  await sendReactionList(jid, actorJid, 'changedmsg-allow', state.changedMessages.listAllowed(), {
    emptyText: 'Belum ada grup allowlist changedmsg. Direct message tetap dipantau default.',
    formatItem: (item) => formatStoredChatItem(item),
    deleteTitle: (item) => `Hapus changedmsg allowlist #${item.id}`,
    deleteDescription: 'Grup ini tidak lagi dipantau untuk logs/changedmsg.',
    deleteItem: async (item) => {
      const deleted = await state.changedMessages.deleteAllowed(item.id);
      return `Changedmsg allowlist #${deleted.id} ${deleted.savedName} dihapus.`;
    }
  });
}

async function handleStatusSaveCommand(message, command, context) {
  if (!context.isOwner) throw new UserInputError('Command ,statussave hanya bisa dipakai nomor yang terhubung ke session bot.');
  const jid = message.key.remoteJid;
  const action = (command.args[0] || '').toLowerCase();
  if (!action) {
    const enabled = state.runtimeConfig.statussaveSettings().enabled;
    return sendText(jid, [`*Statussave • ${enabled ? 'otomatis aktif' : 'otomatis nonaktif'}*`,
      `Tujuan: ${formatDestinationLine('saved')}`, `Nomor dipantau: ${state.statusSave.list().length}`,
      '', '1. Tambahkan sekali: ,statussave add <nomor>',
      '2. Status berikutnya tersimpan otomatis ke tujuan di atas.',
      '3. Lihat seluruh status aktif di chat ini: ,statussave list <nomor>',
      '', ',statussave list — daftar nomor', ',statussave on / off — atur auto-save',
      ',statussave setup — ubah tujuan', 'Detail/command lanjutan: ,help statussave'].join('\n'));
  }
  if (action === 'on' || action === 'off') {
    await state.runtimeConfig.set('statussave.enabled', action === 'on');
    await sendText(jid, botText(`Penyimpanan status otomatis ${action === 'on' ? 'diaktifkan' : 'dinonaktifkan'}. Tujuan: ${formatDestinationLine('saved')}`));
    if (action === 'on') await resumeStatusAutoSave();
    return;
  }
  if (action === 'show' || (action === 'list' && command.args.length > 1)) return showStatusContact(jid, command.args.slice(1).join(' '));
  if (action === 'active' || action === 'dump') return handleStatusBrowse(message, command);
  if (action === 'setup') return handleSetup(message, { args: ['statussave', ...command.args.slice(1)] }, context);
  if (action === 'list') {
    await sendStatusSaveList(jid, context.actorJid);
    return;
  }
  if (action === 'add') {
    const input = command.args.slice(1).join(' ').trim();
    if (!input) throw new UserInputError('Format: ,statussave add <nomor>');
    const phoneJid = normalizePhoneToWhatsAppJid(input);
    const existing = state.statusSave.list().find((item) => sameJid(item.jid, phoneJid));
    const item = existing || await state.statusSave.add(input, context.actorJid);
    invalidateListKind('statussave');
    const enabled = state.runtimeConfig.statussaveSettings().enabled;
    await sendText(jid, [`Nomor ${item.title} ${existing ? 'sudah terdaftar' : 'ditambahkan'}.`,
      `Auto-save: ${enabled ? 'aktif; status baru tersimpan tanpa save manual' : 'nonaktif; ketik ,statussave on untuk mengaktifkan'}.`,
      `Tujuan: ${formatDestinationLine('saved')}`, `Lihat isinya di WhatsApp: ,statussave list ${item.title}`].join('\n'));
    try { storageTarget('statussave'); } catch { await setupMenu(jid, 'statussave'); }
    await resumeStatusAutoSave(item.jid);
    return;
  }
  if (action === 'del' || action === 'delete') {
    const query = command.args.slice(1).join(' ').trim();
    if (!query) throw new UserInputError('Format: ,statussave del <nomor|id>');
    await requestConfirmation(jid, context.actorJid, {
      title: `Hapus statussave "${query}"`,
      description: 'Status WhatsApp dari nomor ini tidak lagi disimpan otomatis.',
      execute: async () => {
        const item = await state.statusSave.delete(query);
        invalidateListKind('statussave');
        await sendText(jid, botText(`Statussave #${item.id} ${item.title} dihapus.`));
      }
    });
    return;
  }
  throw new UserInputError('Format: ,statussave add|list|show|del <nomor|id>, atau ,statussave on|off');
}

async function sendStatusSaveList(jid, actorJid) {
  await sendReactionList(jid, actorJid, 'statussave', state.statusSave.list(), {
    emptyText: 'Belum ada nomor statussave.',
    formatItem: (item) => `#${item.id} - ${item.title} (${shortJid(item.jid)})`,
    deleteTitle: (item) => `Hapus statussave #${item.id}`,
    deleteDescription: 'Status WhatsApp dari nomor ini tidak lagi disimpan otomatis.',
    deleteItem: async (item) => {
      const deleted = await state.statusSave.delete(item.id);
      return `Statussave #${deleted.id} ${deleted.title} dihapus.`;
    }
  });
}

async function handleRestoreStart(message, command, actorJid) {
  const jid = message.key.remoteJid;
  assertNoActiveSession(jid);
  const mode = command.args[0]?.toLowerCase() === 'save' ? 'save' : 'full';
  if (command.args.length > (mode === 'save' ? 1 : 0)) throw new UserInputError('Gunakan ,restore atau ,restore save.');
  await state.restoreSessions.start(jid, actorJid, { mode });
  const sent = await sendText(jid, mode === 'save'
    ? 'Sesi restore save dimulai. Kirim ZIP/semua part backup sebagai dokumen, lalu ,end untuk memilih save. ,cancel membatalkan.'
    : 'Sesi restore dimulai. Kirim file .zip/PART zip sebagai dokumen WhatsApp, lalu ketik ,end dan ,confirm untuk overwrite folder data/. Ketik ,cancel untuk batal.');
  registerSessionPrompt(sent.key, jid, actorJid);
}

function restartBotProcess(reason = 'restart') {
  state.scheduler?.stop();
  state.reminderScheduler?.stop();
  state.backupScheduler?.stop();
  state.sock?.end?.(new Error('restartbot'));
  logger.info('restartbot requested', { reason }).catch(() => {});
  setTimeout(() => process.exit(0), 700).unref?.();
}

async function handleRestartBot(jid, progressKey, { announce = true } = {}) {
  if (announce) await editText(jid, progressKey, botText('Restart bot dimulai. Proses akan keluar dengan aman; pastikan supervisor menjalankan ulang bot.'));
  restartBotProcess(`wa:${jid}`);
}

async function handleServices(jid) {
  const result = await listOpenServices();
  await sendText(jid, formatServices(result));
}

async function handlePullBot(jid, progressKey) {
  const branchResult = await runTool('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT_DIR });
  const branch = String(branchResult.stdout || '').trim();
  if (!branch || branch === 'HEAD') throw new UserInputError('Branch aktif tidak terdeteksi (detached HEAD).');
  await editText(jid, progressKey, botText(`Menjalankan git pull ${UPDATE_REMOTE} ${branch}...`));
  const pull = await runTool('git', ['pull', UPDATE_REMOTE, branch], { cwd: ROOT_DIR });
  await editText(jid, progressKey, [
    `Pull branch ${branch} selesai.`,
    formatCommandOutput(pull) || 'git pull selesai tanpa output.',
    '',
    'Bot belum di-restart. Ketik ,restartbot agar perubahan dipakai.'
  ].join('\n'));
}

async function handleUpdateBot(jid, progressKey) {
  await editText(jid, progressKey, botText(`Menjalankan git pull ${UPDATE_REMOTE} ${UPDATE_BRANCH}...`));
  const pull = await runTool('git', ['pull', UPDATE_REMOTE, UPDATE_BRANCH], { cwd: ROOT_DIR });
  const pullText = formatCommandOutput(pull) || 'git pull selesai tanpa output.';

  if (UPDATE_RESTART_MODE === 'systemctl') {
    await editText(jid, progressKey, [
      'Update repo berhasil.',
      pullText,
      '',
      `Restart service ${UPDATE_SYSTEMD_SERVICE} dimulai.`
    ].join('\n'));
    await logger.info('update requested systemctl restart', { jid, service: UPDATE_SYSTEMD_SERVICE });
    try {
      await runTool('systemctl', ['--no-block', 'restart', UPDATE_SYSTEMD_SERVICE]);
    } catch (error) {
      if (!isSystemctlAuthError(error)) throw error;
      await restartSystemctlWithAuthFallback(jid, error, progressKey);
    }
    return;
  }

  await editText(jid, progressKey, [
    'Update repo berhasil.',
    pullText,
    '',
    'Restart mode bukan systemctl, bot akan melakukan graceful exit.'
  ].join('\n'));
  // The message above already announces the exit; restart silently so we don't add a second line.
  await handleRestartBot(jid, progressKey, { announce: false });
}

async function restartSystemctlWithAuthFallback(jid, systemctlError, progressKey) {
  await logger.error('Systemctl restart failed', { jid, error: commandErrorText(systemctlError) });
  if (process.platform !== 'win32') {
    // Passwordless rule written by `npm run service:install` (/etc/sudoers.d/irobot-wa).
    try {
      await runTool('sudo', ['-n', 'systemctl', '--no-block', 'restart', UPDATE_SYSTEMD_SERVICE]);
      return;
    } catch { /* no sudoers rule: try the password, then a graceful exit */ }
  }
  if (LINUX_SUDO_PASSWORD && process.platform !== 'win32') {
    try {
      await runToolWithInput('sudo', ['-S', '-p', '', 'systemctl', '--no-block', 'restart', UPDATE_SYSTEMD_SERVICE], `${LINUX_SUDO_PASSWORD}\n`);
      return;
    } catch (error) { await logger.error('Sudo restart failed', { jid, error: error.message, stderr: error.stderr }); }
  }
  await handleRestartBot(jid, progressKey);
}

function isSystemctlAuthError(error) {
  return /interactive authentication required|authentication required|authentication is required|polkit|permission denied/i.test(commandErrorText(error));
}

function commandErrorText(error) {
  const text = [error?.stdout, error?.stderr, error?.message]
    .filter(Boolean)
    .join('\n')
    .trim();
  return formatCommandOutput({ stdout: text }) || 'Error tidak diketahui.';
}

function formatCommandOutput(result) {
  const text = [result?.stdout, result?.stderr]
    .filter(Boolean)
    .join('\n')
    .trim();
  if (!text) return '';
  const lines = text.split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean);
  return lines.slice(-12).join('\n').slice(0, 1500);
}

function isNamedMutation(command) {
  const action = command.args[0]?.toLowerCase();
  if (['add', 'rename', 'change'].includes(action)) return true;
  if (['get', 'list'].includes(action)) return false;
  return command.args.length > 1;
}

// --- AI auto-reply ("balas menggantikan saya saat AFK"). Fase 1: DM teks saja. ---
const aiPeerComposing = new Map(); // jid -> timestamp lawan terakhir terlihat mengetik
const aiReplyTimers = new Map();   // jid -> { timer, message }
const AI_COOLDOWN_MS = 5000;
const AI_COMPOSING_TTL_MS = 12000;

function aiPeerIsComposing(jid) {
  const at = aiPeerComposing.get(jid);
  return Boolean(at) && (Date.now() - at) < AI_COMPOSING_TTL_MS;
}

function noteAiPresence(id, presences) {
  if (!isDirectChatJid(id)) return;
  const composing = Object.values(presences || {})
    .some((p) => p?.lastKnownPresence === 'composing' || p?.lastKnownPresence === 'recording');
  if (composing) aiPeerComposing.set(id, Date.now());
  else aiPeerComposing.delete(id);
}

// Contoh gaya menulis owner di chat ini: pesan yang dikirim sendiri (fromMe), diambil dari
// rekaman akun utama ('me') di Important store, untuk ditiru nadanya.
async function aiStyleSamples(jid) {
  try {
    const store = state.important?.store;
    if (!store) return [];
    const msgs = await store.messages('me', jid, { limit: 80 });
    return msgs
      .filter((m) => m.fromMe && m.t === 'msg' && typeof m.text === 'string' && m.text.trim())
      .map((m) => m.text.trim())
      .slice(-12);
  } catch (error) {
    logger.debug('AI style samples failed', { jid, error: error?.message });
    return [];
  }
}

// Syarat dasar auto-reply (lepas dari jenis chat).
// Pilih acak satu stiker yang pernah muncul di chat ini (dari rekaman 'me'), siap dikirim.
async function aiPickChatSticker(jid) {
  try {
    const store = state.important?.store;
    if (!store) return null;
    const msgs = await store.messages('me', jid, { limit: 200 });
    const stickers = msgs.filter((m) => m.t === 'msg' && m.kind === 'sticker' && m.media?.id && !m.media.sound);
    if (!stickers.length) return null;
    const pick = stickers[Math.floor(Math.random() * stickers.length)];
    const buffer = await store.readMedia('me', pick.media.id);
    if (!buffer) return null;
    return { buffer, isAnimated: Boolean(pick.media.animated) };
  } catch (error) {
    logger.debug('AI sticker pick failed', { jid, error: error?.message });
    return null;
  }
}

function aiBasicEligible(context) {
  if (!aiChatEnabled() || !aiChat.isEnabled()) return false;
  if (context.isOwner) return false;
  if (workerScope.getStore()) return false;           // hanya akun utama, bukan worker
  if (isBotActor(context.actorJid, { skipOwner: true })) return false; // jangan balas akun bot/worker sendiri
  return true;
}

const aiGroupCadence = new Map(); // groupJid -> { count, threshold }

async function maybeAutoReplyAi(message, context) {
  const jid = message.key.remoteJid;
  if (hasGame(message)) return; // sambung kata sedang jalan di chat ini
  if (!aiBasicEligible(context)) return;
  if (!getMessageText(message).trim()) return; // media tanpa teks: AI text-only, abaikan isinya
  if (jid.endsWith('@g.us')) {
    if (isSystemGroupJid(jid)) return; // grup sistem/terkonfigurasi tidak dibalas
    // Hanya grup yang diaktifkan manual (,ai group on) yang dibalas.
    let chat = null;
    try { chat = await state.important?.store?.chat?.('me', jid); } catch (error) { logger.debug('AI group chat lookup failed', { jid, error: error?.message }); }
    if (!chat?.aiReply) return;
    // Interval per-grup kalau diset, selain itu pakai default global.
    const lo = chat.aiMin || aiChat.groupMin || 5;
    const hi = chat.aiMax || aiChat.groupMax || 10;
    const mentioned = isBotMentioned(message, isOwnerAccountJid, unwrapMessage);
    if (!groupShouldReply(aiGroupCadence, jid, mentioned, lo, hi, { mentionOnly: aiChat.groupMode === 'mention' })) return;
    scheduleAiReply(jid, message, { quoted: mentioned ? message : null, cooldownMs: 1500 });
    return;
  }
  if (!isDirectChatJid(jid)) return; // broadcast/newsletter/status diabaikan
  if (!aiChat.dmEnabled) return;     // balasan DM dimatikan terpisah
  // DM: chat yang di-pause di web UI tidak dibalas (req #8).
  try { if (await state.important?.store?.isPaused?.('me', jid)) return; } catch (error) { logger.debug('AI isPaused check failed', { jid, error: error?.message }); }
  await state.sock.presenceSubscribe(jid).catch(() => {});
  scheduleAiReply(jid, message, { quoted: null, cooldownMs: AI_COOLDOWN_MS });
}

function scheduleAiReply(jid, message, { quoted = null, cooldownMs = AI_COOLDOWN_MS } = {}) {
  const existing = aiReplyTimers.get(jid);
  if (existing) clearTimeout(existing.timer); // pesan baru dari lawan: reset cooldown, biar dia selesai dulu
  // Kumpulkan semua pesan beruntun dalam jendela cooldown, lalu balas sekali untuk semuanya.
  const texts = existing?.texts ? existing.texts.slice() : [];
  const text = getMessageText(message).trim();
  if (text) texts.push(text);
  const entry = { message, quoted, texts };
  const fire = () => {
    if (aiPeerIsComposing(jid)) { // jangan potong saat lawan masih mengetik
      entry.timer = setTimeout(fire, 1500);
      aiReplyTimers.set(jid, entry);
      return;
    }
    aiReplyTimers.delete(jid);
    void runAiReply(jid, entry.message, entry.quoted, entry.texts);
  };
  entry.timer = setTimeout(fire, cooldownMs);
  aiReplyTimers.set(jid, entry);
}

async function runAiReply(jid, message, quoted = null, texts = null) {
  try {
    if (!isBotEnabled() || !aiChatEnabled() || !aiChat.isEnabled()) return;
    // Gabungkan semua pesan beruntun jadi satu konteks (jangan balas per pesan).
    const text = (texts && texts.length ? texts.join('\n') : getMessageText(message).trim());
    if (!text) return;
    const style = await aiStyleSamples(jid);
    const answer = await aiChat.autoReply({ chat: jid, text, style });
    if (!answer) return;
    if (aiPeerIsComposing(jid)) { scheduleAiReply(jid, message, { quoted }); return; }
    if (!(isBotEnabled() && aiChat.isEnabled())) return;
    // DM: sesekali nge-quote pesan terakhir (grup sudah nge-quote saat di-tag lewat `quoted`).
    let quoteTarget = quoted;
    if (!quoteTarget && isDirectChatJid(jid) && Math.random() < AI_DM_QUOTE_CHANCE) quoteTarget = message;
    // Sesekali balas pakai stiker lama dari chat ini (DM saja), seperti manusia.
    if (aiChat.stickerReplies && !quoteTarget && isDirectChatJid(jid) && Math.random() < 0.18) {
      const sticker = await aiPickChatSticker(jid);
      if (sticker) {
        await showWorkerTyping(jid, { min: 500, max: 1200 });
        await sendStickerResult(jid, sticker.buffer, { isAnimated: sticker.isAnimated });
        return;
      }
    }
    const min = Math.min(4000, 500 + answer.length * 25);
    await showWorkerTyping(jid, { min, max: min + 1500 });
    await sendBotMessage(jid, { text: answer }, { plain: true, ...(quoteTarget ? { quoted: quoteTarget } : {}) });
  } catch (error) {
    await logger.error('AI auto-reply failed', { jid, error: error?.message, cause: error?.cause?.message }).catch(() => {});
  }
}

// Commands that take a while: their progress shows as reactions on the command message
// (🤔 → 1️⃣…🔟 → ✅/❌) instead of a progress message that keeps being edited.
const PROGRESS_COMMANDS = new Set(['s', 'smeme', 'sb', 'm', 'rs', 'resend', 'stext', 'toimg', 'dl', 'yt', 'ig', 'tt', 'waifu', 'jokes']);
// ,end only renders something (and takes a while) in these sessions; the others just save.
const PROGRESS_SESSIONS = new Set(['video', 'stimpa', 'PDF']);

function tracksProgress(jid, name) {
  return PROGRESS_COMMANDS.has(name) || (name === 'end' && PROGRESS_SESSIONS.has(activeSessionType(jid)));
}

// Runs fn with reaction progress on messageKey (a command, or the session prompt reacted to).
function withReactionProgress(jid, messageKey, fn) {
  if (!messageKey?.id) return fn();
  return runWithProgress((emoji) => sendBotMessage(jid, { react: { text: emoji, key: messageKey } }), fn);
}

async function handleCommand(message, command, context = commandContext(message)) {
  if (!tracksProgress(message.key.remoteJid, command.name)) return runCommand(message, command, context);
  return withReactionProgress(message.key.remoteJid, message.key, () => runCommand(message, command, context));
}

async function runCommand(message, command, context) {
  const jid = message.key.remoteJid;
  switch (command.name) {
    case 'setup':
      await handleSetup(message, command, context);
      break;
    case 'stext': {
      const result = await makeTextSticker(parseTextSticker(command.rawArgs));
      await sendBotMessage(jid, { sticker: result.buffer });
      break;
    }
    case 'help':
      await handleHelp(jid, command, context);
      break;
    case 'ai':
    case 'chat':
      await handleAi(message, command, context);
      break;
    case 'game':
      await handleGame(message, command, { activeSession: activeSessionType(jid) });
      break;
    case 'waifu':
      await handleWaifu(message, command, context);
      break;
    case 'jokes':
      await handleJokes(message, command);
      break;
    case 'kbbi':
      await handleKbbi(jid, command);
      break;
    case 'status':
      if ((command.args[0] || '').toLowerCase() === 'bot') await handleStatusBot(jid);
      else await handleStatus(jid);
      break;
    case 'serverinfo':
      await handleServerInfo(jid);
      break;
    case 'health':
      await handleHealth(jid);
      break;
    case 'info':
      await handleInfo(message, command);
      break;
    case 'typing':
      await handleTyping(message, command, context);
      break;
    case 'save':
      await handleSave(message, command, context.actorJid);
      break;
    case 'load':
      await handleLoad(message, command, context.actorJid);
      break;
    case 'anticall':
      await handleAnticall(message, command, context.actorJid);
      break;
    case 'note':
      if (!command.args.length || command.args[0]?.toLowerCase() === 'list') {
        await sendNoteList(jid, context.actorJid);
      } else if (command.args[0]?.toLowerCase() === 'del') {
        const query = command.args.slice(1).join(' ').trim();
        if (!query) throw new UserInputError(HELP_DETAILS.note.join('\n'));
        const notesFile = state.notesFile;
        await requestConfirmation(jid, context.actorJid, {
          title: `Hapus note "${query}"`,
          description: 'Note ini akan dihapus permanen.',
          execute: async () => {
            const text = await handleNoteCommand(command, notesFile);
            invalidateListKind('notes');
            await sendText(jid, text);
          }
        });
      } else {
        const text = await handleNoteCommand(command, state.notesFile);
        if (isNamedMutation(command)) invalidateListKind('notes');
        await sendText(jid, text);
      }
      break;
    case 'link':
      if (!command.args.length || command.args[0]?.toLowerCase() === 'list') {
        await sendLinkList(jid, context.actorJid);
      } else if (command.args[0]?.toLowerCase() === 'del') {
        const query = command.args.slice(1).join(' ').trim();
        if (!query) throw new UserInputError(HELP_DETAILS.link.join('\n'));
        const linksFile = state.linksFile;
        await requestConfirmation(jid, context.actorJid, {
          title: `Hapus link "${query}"`,
          description: 'Link ini akan dihapus permanen.',
          execute: async () => {
            const text = await handleLinkCommand(command, linksFile);
            invalidateListKind('links');
            await sendText(jid, text);
          }
        });
      } else {
        const text = await handleLinkCommand(command, state.linksFile);
        if (isNamedMutation(command)) invalidateListKind('links');
        await sendText(jid, text);
      }
      break;
    case 'cancel':
      await handleCancelByJid(jid, context.actorJid);
      break;
    case 'confirm':
      await handleConfirm(jid, context.actorJid);
      break;
    case 's':
      await handleSticker(message, command, context);
      break;
    case 'smeme':
      await handleSmeme(message, command);
      break;
    case 'sb':
      await handleSfx(message, command);
      break;
    case 'm':
      await handleMusic(message, command);
      break;
    case 'rs':
    case 'resend':
      await handleReverseSticker(message, command);
      break;
    case 'qr':
      await handleQr(message, command, context.actorJid);
      break;
    case 'task':
      await handleTask(message, command, context.actorJid);
      break;
    case 'ltask':
      await handleListTask(jid, command, context.actorJid);
      break;
    case 'remindme':
      await handleReminder(message, command);
      break;
    case 'topdf':
      await handleTopdf(message, command, context.actorJid);
      break;
    case 'tovideo':
      await handleToVideo(message, command, context.actorJid);
      break;
    case 'stimpa':
      await handleStimpa(message, command, context.actorJid);
      break;
    case 'dl':
    case 'yt':
    case 'ig':
    case 'tt':
      await handleSocialDownload(message, command);
      break;
    case 'toimg':
      await handleToImg(message);
      break;
    case 'wol':
    case 'won':
      if (!command.args.length || command.args[0]?.toLowerCase() === 'list') {
        await sendWolList(jid, context.actorJid);
      } else if (command.args[0]?.toLowerCase() === 'del') {
        const query = command.args.slice(1).join(' ').trim();
        if (!query) throw new UserInputError(HELP_DETAILS.wol.join('\n'));
        await requestConfirmation(jid, context.actorJid, {
          title: `Hapus WOL "${query}"`,
          description: 'Entry Wake-on-LAN ini akan dihapus permanen.',
          execute: async () => {
            const text = await handleWolCommand(command);
            invalidateListKind('wol');
            await sendText(jid, text);
          }
        });
      } else {
        const text = await handleWolCommand(command);
        if (['add', 'save'].includes(command.args[0]?.toLowerCase())) invalidateListKind('wol');
        await sendText(jid, text);
      }
      break;
    case 'backup':
      await handleBackup(jid, command);
      break;
    case 'log':
      await handleLog(jid, command);
      break;
    case 'net':
      await handleNet(jid);
      break;
    case 'services':
      await handleServices(jid);
      break;
    case 'button':
      await handleButton(message, command);
      break;
    case 'config':
      await handleConfigCommand(message, command, context);
      break;
    case 'webhook':
      await handleWebhookCommand(message, command);
      break;
    case 'changedmsg':
      await handleChangedMsgCommand(message, command, context);
      break;
    case 'statussave':
      await handleStatusSaveCommand(message, command, context);
      break;
    case 'restore':
      await handleRestoreStart(message, command, context.actorJid);
      break;
    case 'clear':
      await requestConfirmation(jid, context.actorJid, {
        title: 'Hapus temp',
        description: 'Semua file sementara di temp/ akan dibersihkan.',
        execute: async () => handleClear(jid)
      });
      break;
    case 'restartbot':
      await requestConfirmation(jid, context.actorJid, {
        title: 'Restart bot',
        description: 'Proses bot akan keluar dan perlu dinyalakan ulang oleh supervisor.',
        execute: async (progressKey) => handleRestartBot(jid, progressKey)
      });
      break;
    case 'allow':
      await handleAllow(message, command);
      break;
    case 'admin':
      await handleAdminCommand(message, command, context);
      break;
    case 'pause':
    case 'resume':
      await handlePauseCommand(message, command, context);
      break;
    case 'worker':
      await handleWorkerAdminCommand(message, command, context);
      break;
    case 'pull':
      await requestConfirmation(jid, context.actorJid, {
        title: 'Git pull branch aktif',
        description: 'Akan menjalankan git pull pada branch yang sedang aktif tanpa restart bot.',
        execute: async (progressKey) => handlePullBot(jid, progressKey)
      });
      break;
    case 'update':
      await requestConfirmation(jid, context.actorJid, {
        title: 'Update repo dan restart service',
        description: `Akan menjalankan git pull ${UPDATE_REMOTE} ${UPDATE_BRANCH}, lalu restart ${UPDATE_SYSTEMD_SERVICE}.`,
        execute: async (progressKey) => handleUpdateBot(jid, progressKey)
      });
      break;
    case 'end':
      await handleEndSession(jid, context.actorJid);
      break;
    default:
      await sendText(jid, botText(`Command tidak dikenal: ${COMMAND_PREFIX}${command.name}\nKetik ,help`));
      break;
  }
}

// Record the main account into the 'me' Important store (for AI style mimicry and the 'me' tab).
// DMs: logging on by default (content stored). Groups: appear in the list but logging OFF by
// default, so only metadata shows until the user turns the log on per-group in the Web UI.
function recordMainAccountDm(event) {
  if (!isBotEnabled() || !state.important?.recorder) return;
  const dms = [];
  const groups = [];
  for (const m of event.messages || []) {
    const jid = m.key?.remoteJid;
    if (!jid || jid === 'status@broadcast') continue;
    if (isDirectChatJid(jid)) dms.push(m);
    else if (jid.endsWith('@g.us')) groups.push(m);
  }
  if (dms.length) {
    state.important.recorder.record('me', state.sock, { ...event, messages: dms })
      .catch((error) => logger.warn('Main-account record failed', { error: error?.message }).catch(() => {}));
  }
  for (const m of groups) void registerMainAccountGroup(event, m);
}

// Make a group visible in the 'me' tab (metadata only) with logging OFF by default; record its
// content only once the user has turned logging on for that group.
async function registerMainAccountGroup(event, message) {
  const store = state.important?.store;
  const recorder = state.important?.recorder;
  if (!store || !recorder) return;
  const jid = message.key.remoteJid;
  if (isSystemGroupJid(jid)) return; // grup logs/IrObot/terkonfigurasi tidak ikut
  try {
    const existing = await store.chat('me', jid);
    if (!existing) await store.updateChat('me', jid, { paused: true }); // default log off for new groups
    const ts = Number(message.messageTimestamp) * 1000 || Date.now();
    await store.updateChat('me', jid, { lastTs: ts, isGroup: true }); // appear + sort in the list
    recorder.refreshProfile('me', state.sock, jid).catch(() => {}); // fetch subject/avatar (rate-limited)
    if (!(await store.isPaused('me', jid))) {
      await recorder.record('me', state.sock, { ...event, messages: [message] });
    }
  } catch (error) {
    logger.warn('Main-account group register failed', { error: error?.message }).catch(() => {});
  }
}

// A message for the word game running in this chat: see claimGameMessage. Messages sent by one of
// the bots are never answers.
function takeGameMessage(message, event) {
  if (!hasGame(message)) return null;
  if (!workerScope.getStore() && !isBotEnabled()) return null;
  if (isIgnoredOwnOutput(message) || isWorkerBotOutput(message) || ownerState.ignoredOwnMessageIds.has(message.key.id)) return null;
  return claimGameMessage(message, { type: event.type });
}

// Called the moment messages arrive, before they queue behind a slow command: an answer must stop the
// clock right away. The queued handler later sees the same message as already taken.
function onGameMessagesArrived(event) {
  for (const message of event.messages || []) takeGameMessage(message, event);
}

async function onMessageUpsert(event) {
  if (!event.web) recordMainAccountDm(event);
  if (!event.web) queueIncomingNotify('me', event);
  for (const message of event.messages || []) {
    if (!message.message && message.key?.isViewOnce && message.key.remoteJid && isBotEnabled()) {
      // WhatsApp kept the view-once media on the phone; remember the placeholder for reply/react hints.
      state.viewOnceCache.remember(message);
      await logger.info('View-once placeholder received (media not sent to linked device)', {
        jid: message.key.remoteJid, id: message.key.id, stub: message.messageStubType, params: message.messageStubParameters
      });
      continue;
    }
    if (!message.message || !message.key?.remoteJid) continue;
    if (message.key.remoteJid === 'status@broadcast') {
      const revoked = message.message?.protocolMessage?.key;
      if (revoked) { await state.statusInbox.remove(revoked); continue; }
      if (isBotEnabled()) await maybeSaveStatusMessage(message);
      continue;
    }
    const jid = message.key.remoteJid;
    const isOwner = Boolean(message.key?.fromMe);
    if (isOwner && isIgnoredOwnOutput(message)) continue;
    if (!isOwner && isWorkerBotOutput(message)) continue;
    const text = getMessageText(message);
    const command = parseCommand(text);
    const context = commandContext(message);
    try {
      if (!isBotEnabled()) {
        if (context.isOwner && command?.name === 'resume') await handleCommand(message, command, context);
        continue;
      }

      rememberMessageDirectory(message);
      // A message from a group means the main account is in it (groups joined after startup).
      if (jid.endsWith('@g.us') && !state.groups.has(jid) && !isWebSynthetic(message)) state.groups.set(jid, { id: jid });
      state.viewOnceCache.remember(message);
      rememberSoundSticker(message);
      if (!message.message?.protocolMessage && !isWebSynthetic(message)) await maybeMirrorChangedMessage(message);
      const gameWork = takeGameMessage(message, event);
      if (gameWork) { await gameWork; continue; }
      if (['ai', 'chat'].includes(command?.name) && event.type !== 'notify') continue;
      const archiveDm = command?.name === 's' && canUseArchivedSticker(message, context)
        && importantStickerLink(parseStickerCommand(command.rawArgs).url);
      if (context.isOwner && adminWorkerSession && !archiveDm && await handleAdminSessionMessage(message, text, command)) continue;

      const sessionActive = activeSessionType(jid);
      const sessionActorMatches = activeSessionActorMatches(jid, context.actorJid);
      const controlCommand = ['end', 'cancel'].includes(command?.name);
      const canControlSession = controlCommand && (sessionActorMatches || isSessionController(jid, context.actorJid, context.isOwner));
      if (sessionActorMatches && state.sessionPrompts.has(jid)) {
        const prompt = state.sessionPrompts.get(jid); prompt.lastActivity = Date.now();
        const action = state.reactionActions.get(prompt.key, prompt.actorJid); if (action) action.expiresAt = Date.now() + 1800000;
      }
      if (sessionActive && !sessionActorMatches && !canControlSession && (!command || ['end', 'cancel', 'confirm'].includes(command.name))) {
        continue;
      }

      if (sessionActorMatches && state.saveRecorder.has(jid) && (!command || !['end', 'cancel'].includes(command.name))) {
        await listeningProgress(jid, await state.saveRecorder.record(state.sock, message));
        continue;
      }
      if (sessionActorMatches && state.taskRecorder.has(jid) && (!command || !['end', 'cancel'].includes(command.name))) {
        await listeningProgress(jid, await state.taskRecorder.record(state.sock, message));
        continue;
      }
      if (sessionActorMatches && state.anticall.has(jid) && (!command || !['end', 'cancel'].includes(command.name))) {
        await listeningProgress(jid, await state.anticall.record(state.sock, message));
        continue;
      }
      if (sessionActorMatches && state.restoreSessions.has(jid) && (!command || !['end', 'cancel', 'confirm'].includes(command.name))) {
        await maybeCollectRestorePart(message);
        continue;
      }
      if (sessionActorMatches && state.qrSessions.has(jid) && (!command || !['end', 'cancel'].includes(command.name))) {
        await maybeCollectQrItem(message, text);
        continue;
      }
      if (sessionActorMatches && state.toVideoSessions.has(jid) && (!command || !['end', 'cancel'].includes(command.name))) {
        await collectToVideoItem(message, text);
        continue;
      }
      if (sessionActorMatches && state.stimpaSessions?.has(jid) && (!command || !['end', 'cancel'].includes(command.name))) {
        await collectStimpaItem(message);
        continue;
      }
      if (!command && context.isOwner && await maybeHandleJadibotTextApproval(message, text)) {
        continue;
      }
      if (!command && !state.pdfSessions.has(jid) && context.isOwner && await maybeForwardRepliedViewOnce(message, text)) {
        continue;
      }
      if (command) {
        if (command.name === 'jadibot') {
          await handleJadibot(message, command, context);
          continue;
        }
        const skipped = (reason) => logger.info('Command skipped', { command: command.name, jid, actor: context.actorJid, owner: context.isOwner, reason }).catch(() => {});
        if (!context.isOwner && isBotActor(context.actorJid, { skipOwner: true })) { skipped('bot actor'); continue; }
        if (!context.isOwner && !context.isAdmin && groupHeldByWorker(jid)) { skipped('group held by worker'); continue; }
        const viaWorker = !context.isOwner && workerOpenedGroupForOwner(jid);
        const workerAllows = Boolean(viaWorker && workerPublicCommandAllowed(viaWorker, command.name));
        if (!archiveDm && !workerAllows && !state.commandAccess?.canUseAs(command.name, jid, context.actorJid, { owner: context.isOwner }) && !(sessionActive && canControlSession)) { skipped('no command access'); continue; }
        if (!context.isOwner && !claimPublicCommand(message)) { skipped('claimed by another bot'); continue; }
        if (canControlSession && !sessionActorMatches) {
          await handleCommand(message, command, { ...context, actorJid: sessionControlActor(jid, context.actorJid, context.isOwner) });
        } else {
          await handleCommand(message, command, context);
        }
      } else {
        // activeSessionActorMatches() defaults to true when there is NO session, so gate the
        // PDF collector on an actually-active session and auto-reply only when none is active.
        if (sessionActive && sessionActorMatches) await maybeCollectPdfItem(message, text);
        else if (!sessionActive) await maybeAutoReplyAi(message, context);
      }
    } catch (error) {
      await handleFailure(error, { jid, text, messageId: message.key?.id });
    }
  }
}

async function onMessagesUpdate(updates) {
  if (!isBotEnabled()) return;
  for (const update of updates || []) {
    try {
      if (update.key?.remoteJid === 'status@broadcast') {
        if (update.update?.messageStubType === WAMessageStubType.REVOKE || update.update?.message === null) await state.statusInbox.remove(update.key);
        continue;
      }
      if (update?.update?.message?.editedMessage?.message) {
        await handleChangedEdit(update);
        continue;
      }
      if (update?.update?.messageStubType === WAMessageStubType.REVOKE || update?.update?.message === null) {
        await handleChangedDelete(update.key);
      }
    } catch (error) {
      await handleFailure(error);
    }
  }
}

async function onMessagesDelete(update) {
  if (!isBotEnabled()) return;
  try {
    if (update?.all) {
      await logger.info('Messages delete all event ignored', { jid: update.jid });
      return;
    }
    for (const key of update?.keys || []) {
      if (key.remoteJid === 'status@broadcast') await state.statusInbox.remove(key);
      else await handleChangedDelete(key);
    }
  } catch (error) {
    await handleFailure(error);
  }
}

async function onMessagesReaction(updates) {
  if (!isBotEnabled()) return;
  for (const update of updates || []) {
    try {
      // The bot's own reactions (command progress 🤔/1️⃣…/✅/❌) are never a cancel/confirm.
      if (isIgnoredOwnOutput({ key: update.reaction?.key })) continue;
      const gameWork = claimGameReaction(update);
      if (gameWork) { await gameWork; continue; }
      if (await maybeHandleJadibotReaction(update)) continue;
      if (adminWorkerSession && update.reaction?.key?.fromMe && await handleAdminSessionReaction(update)) continue;
      if (await maybeForwardReactedViewOnce(update)) continue;
      await handleReactionAction(update);
    } catch (error) {
      await handleFailure(error, { jid: update?.key?.remoteJid, messageId: update.key?.id });
    }
  }
}

async function handleReactionAction(update, { allowDelete = true } = {}) {
  const intent = reactionIntent(update?.reaction?.text);
  if (!intent) return false;
  const actorJid = reactionActorJid(update);
  let action = state.reactionActions.get(update.key, actorJid);
  const jid = update.key?.remoteJid;
  const prompt = state.sessionPrompts.get(jid);
  if (!action && prompt?.key?.id === update.key?.id && prompt.key.remoteJid === jid
    && isSessionController(jid, actorJid, Boolean(update.reaction?.key?.fromMe))) {
    action = state.reactionActions.get(update.key, prompt.actorJid);
  }
  if (!action) {
    // Nothing is deleted while a game runs in the chat: ❌ there marks a wrong answer.
    if (allowDelete && intent === 'cancel' && update.reaction?.key?.fromMe && update.key?.fromMe && !hasGame({ key: update.key }) && !state.reactionActions.isPrompt(update.key)) await sendBotMessage(update.key.remoteJid, { delete: update.key });
    return false;
  }
  const handler = intent === 'confirm' ? action.onConfirm : action.onCancel;
  if (!handler) return false;
  await handler(update);
  if (action.scope?.startsWith('session:') && activeSessionType(jid)) action.expiresAt = Date.now() + 30 * 60 * 1000;
  else state.reactionActions.delete(update.key);
  return true;
}

function rememberMessageDirectory(message) {
  const remoteJid = message.key?.remoteJid;
  if (!remoteJid) return;
  state.chatDirectory.remember(remoteJid);
  if (!remoteJid.endsWith('@g.us')) state.chatDirectory.remember(remoteJid, message.pushName);
  if (message.key?.participant) state.chatDirectory.remember(message.key.participant, message.pushName);
}

async function loadGroups(sock) {
  try {
    const groups = await sock.groupFetchAllParticipating();
    for (const group of Object.values(groups || {})) {
      state.chatDirectory.remember(group.id, group.subject);
      state.groups.set(group.id, group);
    }
    await logger.info('Loaded groups', { count: Object.keys(groups || {}).length });
  } catch (error) {
    await logger.warn('Could not fetch groups', { error: error.message });
  }
}

function rememberRejectedCall(id) {
  if (!id) return false;
  if (state.rejectedCallIds.has(id)) return true;
  state.rejectedCallIds.add(id);
  setTimeout(() => state.rejectedCallIds.delete(id), 10 * 60 * 1000).unref?.();
  return false;
}

async function onCallUpdate(calls) {
  for (const call of calls || []) {
    try {
      await maybeRejectCall(call);
    } catch (error) {
      await logger.error('Anticall error', {
        callId: call?.id,
        from: call?.from,
        chatId: call?.chatId,
        error: error.message
      });
    }
  }
}

async function maybeRejectCall(call) {
  if (!isBotEnabled()) return false;
  const snapshot = state.anticall?.snapshot();
  if (!snapshot?.enabled || !snapshot.hasMessage) return false;
  if (call?.status !== 'offer') return false;
  if (call.isGroup || call.chatId?.endsWith('@g.us') || call.from?.endsWith('@g.us')) return false;
  if (rememberRejectedCall(call.id)) return false;

  const caller = call.from || call.chatId;
  const chatJid = call.chatId || caller;
  if (!caller || !chatJid) return false;
  if (state.anticall.isException(caller) || state.anticall.isException(chatJid)) {
    await logger.info('Allowed call via anticall exception', { callId: call.id, caller, chatJid });
    return false;
  }
  await state.sock.rejectCall(call.id, caller);
  await state.anticall.send(botSender(), chatJid);
  await logger.info('Rejected call via anticall', { callId: call.id, caller, chatJid });
  return true;
}

// Baileys' own warnings/errors go to the bot log; everything below warn stays silent.
function baileysLogger() {
  return pino({ level: 'warn', serializers: { err: pino.stdSerializers.err, error: pino.stdSerializers.err } }, {
    write(line) {
      try {
        const entry = JSON.parse(line);
        const { level, msg, time, pid, hostname, ...meta } = entry;
        const text = `Baileys: ${msg || 'log'}`;
        const fields = JSON.parse(JSON.stringify(meta, (key, value) => (typeof value === 'string' && value.length > 300 ? `${value.slice(0, 300)}…` : value)));
        (level >= 50 ? logger.error(text, fields) : logger.warn(text, fields)).catch(() => {});
      } catch { /* unparsable log line */ }
    }
  });
}

// A linked device only gets live messages after telling the server it is active. Baileys sends this
// on login but skips it silently if anything before it fails; the server then delivers messages only
// as an offline batch on the next reconnect. Sending it again here is harmless.
async function markConnectionActive(sock) {
  try {
    await sock.query({ tag: 'iq', attrs: { to: S_WHATSAPP_NET, xmlns: 'passive', type: 'set' }, content: [{ tag: 'active', attrs: {} }] });
  } catch (error) {
    await logger.warn('Passive/active IQ failed', { error: error?.message });
  }
}

async function connect() {
  const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const version = await waWebVersion();
  const sock = makeWASocket({
    auth: authState,
    makeSignalRepository,
    version,
    emitOwnEvents: true,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    logger: baileysLogger(),
    browser: ['IrOBot', 'Chrome', '1.0.0']
  });

  state.sock = sock;
  state.scheduler?.stop();
  state.scheduler = new TaskScheduler(botSender(), state.chatDirectory, logger);
  state.reminderScheduler?.stop();
  state.reminderScheduler = new ReminderScheduler(botSender(), state.chatDirectory, logger, { deliver: (text) => notifyViaSecond(`⏰ ${text}`) });

  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('contacts.upsert', (contacts) => rememberContacts(contacts).catch((error) => handleFailure(error)));
  sock.ev.on('contacts.update', (contacts) => rememberContacts(contacts).catch((error) => handleFailure(error)));
  sock.ev.on('messaging-history.set', async ({ messages, contacts }) => {
    try {
      await rememberContacts(contacts);
      if (isBotEnabled()) for (const message of messages || []) if (message.key?.remoteJid === 'status@broadcast') await maybeSaveStatusMessage(message);
    } catch (error) { await handleFailure(error); }
  });
  sock.ev.on('lid-mapping.update', async () => {
    try {
      for (const item of state.statusInbox.list()) if (item.author.endsWith('@lid')) await maybeSaveStatusMessage(reviveValue(item.message));
    } catch (error) { await handleFailure(error); }
  });
  // Diagnostic: raw message nodes straight from the WhatsApp socket, before Baileys decrypts or buffers them.
  sock.ws.on('CB:message', (node) => {
    const attrs = node?.attrs || {};
    if (attrs.from === 'status@broadcast') return;
    logger.info('Raw message node', { from: attrs.from, participant: attrs.participant || null, id: attrs.id, type: attrs.type, offline: attrs.offline ?? null }).catch(() => {});
  });
  // Diagnostic: every frame from the server, counted per tag and reported each minute, plus the
  // server's control nodes (ib: offline batches, routing) in full. Shows whether the socket still
  // receives anything when messages stop arriving.
  const frameCounts = new Map();
  sock.ws.on('frame', (node) => {
    const tag = node?.tag || 'unknown';
    const key = tag === 'iq' || tag === 'notification' || tag === 'ib' ? `${tag}:${node.attrs?.type || node.content?.[0]?.tag || ''}` : tag;
    frameCounts.set(key, (frameCounts.get(key) || 0) + 1);
    if (tag === 'ib' || tag === 'stream:error' || tag === 'failure') {
      logger.info('Control node', {
        tag, attrs: node.attrs, children: Array.isArray(node.content) ? node.content.map((child) => ({ tag: child.tag, attrs: child.attrs })) : null
      }).catch(() => {});
    }
  });
  watchOfflineBatches(sock, { log: logger });
  const frameReport = setInterval(() => {
    logger.info('Frames last minute', { counts: Object.fromEntries(frameCounts), connected: state.connected }).catch(() => {});
    frameCounts.clear();
  }, 60000);
  sock.ev.on('connection.update', ({ connection }) => { if (connection === 'close') clearInterval(frameReport); });
  let inputQueue = Promise.resolve();
  // Incoming events run one at a time; a task that never settles would silently block every
  // later message (commands included), so slow tasks are logged with what they were handling.
  const enqueue = (fn, label = 'event') => {
    inputQueue = inputQueue.then(async () => {
      const startedAt = Date.now();
      const timer = setInterval(() => {
        logger.warn('Input queue task still running', { label, seconds: Math.round((Date.now() - startedAt) / 1000) }).catch(() => {});
      }, 30000);
      try { await fn(); } finally { clearInterval(timer); }
    }).catch((error) => handleFailure(error));
  };
  sock.ev.on('messages.upsert', (event) => {
    let commands = [];
    try {
      commands = (event.messages || []).map((message) => ({ message, command: message.message ? parseCommand(getMessageText(message)) : null }))
        .filter(({ command }) => command)
        .map(({ message, command }) => `${command.name}@${message.key?.remoteJid}${message.key?.fromMe ? ' (me)' : ''}`);
    } catch { /* diagnostics only: never let logging break message handling */ }
    if (commands.length) logger.info('Command received', { type: event.type, commands }).catch(() => {});
    // Baileys runs with a silent logger, so a message it could not decrypt would vanish without a trace.
    for (const message of event.messages || []) {
      if (message.key?.fromMe && message.key.remoteJid !== 'status@broadcast') {
        logger.info('Own message upsert', {
          type: event.type, jid: message.key.remoteJid, id: message.key.id, hasMessage: Boolean(message.message), stub: message.messageStubType || null,
          ageSec: Math.round((Date.now() - timestampMs(message)) / 1000)
        }).catch(() => {});
      }
      if (message.message || message.messageStubType !== WAMessageStubType.CIPHERTEXT) continue;
      logger.warn('Message could not be decrypted', {
        type: event.type, jid: message.key?.remoteJid, fromMe: Boolean(message.key?.fromMe), id: message.key?.id, reason: message.messageStubParameters?.[0]
      }).catch(() => {});
    }
    try { onGameMessagesArrived(event); } catch (error) { logger.error('Word game failed', { error: error.message }).catch(() => {}); }
    enqueue(() => onMessageUpsert(event), `messages.upsert ${event.type} x${event.messages?.length || 0} ${commands.join(', ')}`.trim());
  });
  sock.ev.on('presence.update', ({ id, presences }) => noteAiPresence(id, presences));
  sock.ev.on('messages.update', onMessagesUpdate);
  sock.ev.on('messages.delete', onMessagesDelete);
  sock.ev.on('messages.reaction', (updates) => enqueue(() => onMessagesReaction(updates), 'messages.reaction'));
  sock.ev.on('call', onCallUpdate);
  sock.ev.on('chats.upsert', (chats) => {
    for (const chat of chats || []) state.chatDirectory.remember(chat.id, chat.name || chat.subject);
  });
  sock.ev.on('chats.update', (chats) => {
    for (const chat of chats || []) state.chatDirectory.remember(chat.id, chat.name || chat.subject);
  });
  sock.ev.on('groups.update', (groups) => {
    for (const group of groups || []) state.chatDirectory.remember(group.id, group.subject);
  });
  // Membership of the main account (decides who answers in a group a worker opened).
  sock.ev.on('groups.upsert', (groups) => {
    for (const group of groups || []) if (group?.id) state.groups.set(group.id, group);
  });
  sock.ev.on('group-participants.update', ({ id, participants = [], action } = {}) => {
    if (!id || action !== 'remove') return;
    const own = [sock.user?.id, sock.user?.lid].filter(Boolean);
    const leaving = participants.map((item) => (typeof item === 'string' ? item : item?.id || item?.phoneNumber || ''));
    if (leaving.some((jid) => own.some((self) => sameActor(self, jid)))) state.groups.delete(id);
  });
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      console.log(await QRCode.toString(qr, { type: 'terminal', small: true }));
    }
    if (connection === 'open') {
      state.connected = true;
      console.log('WhatsApp connected.');
      await logger.info('WhatsApp connected');
      await markConnectionActive(sock);
      await loadGroups(sock);
      await hydrateConfiguredDestinations();
      await resolveErrorGroup();
      await resumeStatusAutoSave();
      await state.errorReporter.flush();
      state.typing?.attach(sock);
      applyBotRuntimeState();
    }
    if (connection === 'close') {
      state.connected = false;
      state.typing?.detach();
      state.scheduler?.stop();
      state.reminderScheduler?.stop();
      state.backupScheduler?.stop();
      await logger.warn('Connection closed', {
        error: lastDisconnect?.error?.message,
        statusCode: lastDisconnect?.error?.output?.statusCode,
        data: lastDisconnect?.error?.data
      });
      if (shuttingDown) return;
      if (shouldReconnect(lastDisconnect) && !state.reconnecting) {
        state.reconnecting = true;
        setTimeout(() => {
          state.reconnecting = false;
          connect().catch((error) => logger.error('Reconnect failed', { error: error.message }));
        }, 3000);
      } else if (!shouldReconnect(lastDisconnect)) {
        console.log('Logged out. Hapus folder auth lalu scan ulang jika ingin login lagi.');
      }
    }
  });
}

const JADIBOT_REQUEST_TTL_MS = 10 * 60 * 1000;
const JADIBOT_QR_TTL_MS = 60 * 1000;
const JADIBOT_LOGIN_WAIT_LIMIT = 4;
const JADIBOT_APPROVE_WORDS = ['accept', 'yes', 'ya'];
const JADIBOT_REJECT_WORDS = ['no', 'tolak', 'reject', 'tidak'];

const jadibotRequests = new Map();
const jadibotApprovals = new Map();
const jadibotCooldowns = new Map();
const jadibotPairings = new Map();
let nextJadibotRequestId = 1;
let adminWorkerSession = null;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ownerAccountJids() {
  const user = ownerState.sock?.user;
  return [user?.id, user?.lid].filter(Boolean).map((jid) => jidNormalizedUser(jid));
}

function isOwnerAccountJid(jid) {
  if (!jid) return false;
  return ownerAccountJids().some((ownerJid) => sameActor(ownerJid, jid));
}

async function notifyOwner(text) {
  // A message from the "second" worker rings the phone; one the main account sends itself does not.
  if (await notifyViaSecond(text)) return;
  await runAsOwner(async () => {
    if (!state.connected) return;
    try {
      await sendText(ownUserJid(), text);
    } catch (error) {
      await logger.warn('Owner notification failed', { error: error.message });
    }
  });
}

async function safeSendText(jid, text) {
  try {
    await sendText(jid, text);
  } catch (error) {
    await logger.warn('Send text failed', { jid, error: error.message });
  }
}

async function handleJadibot(message, command, context) {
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

async function replaceActivePairing(requesterJid, mode) {
  const activePairing = jadibotPairings.get(requesterJid);
  if (!activePairing) return;
  if (mode !== 'code' || activePairing.request.mode === 'code') throw new UserInputError('QR/kode masih aktif. Cek chat atau tunggu sampai kedaluwarsa.');
  await failJadibotPairing(activePairing, null);
}

// The admin starts the login for someone else: no approval is needed and the QR/code is meant for the prospective worker.
async function handleAdminJadibot(message, command, mode) {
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

async function resolveRequesterPhoneJid(message, actorJid) {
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

function formatJadibotNotice(request) {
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

function findJadibotRequestByRequester(requesterJid) {
  return [...jadibotRequests.values()].find((request) => sameActor(request.requesterJid, requesterJid)) || null;
}

function findJadibotRequestByMessage(key) {
  if (!key?.id) return null;
  return [...jadibotRequests.values()].find((request) => [request.messageKey, request.noticeKey, request.ackKey].some((item) => item?.id === key.id)) || null;
}

async function maybeHandleJadibotReaction(update) {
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

async function maybeHandleJadibotTextApproval(message, text) {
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

async function approveJadibotRequest(request) {
  jadibotRequests.delete(request.id);
  jadibotApprovals.set(request.requesterJid, Date.now() + JADIBOT_REQUEST_TTL_MS);
  await sendText(ownUserJid(), `Permintaan jadibot #${request.id} disetujui.`);
  await startJadibotPairing(request);
}

async function rejectJadibotRequest(request) {
  jadibotRequests.delete(request.id);
  jadibotCooldowns.set(request.requesterJid, Date.now() + JADIBOT_REQUEST_TTL_MS);
  await sendText(ownUserJid(), `Permintaan jadibot #${request.id} ditolak.`);
  await safeSendText(request.chatJid, 'Permintaan jadibot kamu ditolak admin.');
}

async function cleanupJadibotState() {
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

async function startJadibotPairing(request) {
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
  pairing.timer = setTimeout(() => expireJadibotPairing(pairing).catch((error) => handleFailure(error)), JADIBOT_QR_TTL_MS);
  await runAsOwner(() => pairing.connection.start());
}

async function sendPairingQr(pairing, qr, sock) {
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
    pairing.timer = setTimeout(() => expireJadibotPairing(pairing).catch((error) => handleFailure(error)), JADIBOT_QR_TTL_MS);
    await logger.info('Pairing QR/code delivered', { requester: pairing.request.requesterJid, dmJid: pairing.dmJid, mode: pairing.request.mode });
  }
}

async function sendPairingCode(pairing, sock) {
  const code = await sock.requestPairingCode(displayPhoneFromJid(pairing.request.phoneJid));
  const formattedCode = code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
  await sendText(pairing.dmJid, [
    'Kode tautan worker ada di pesan berikutnya. Salin kodenya (tekan lama pesan, lalu Salin).',
    'Buka WhatsApp > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon, lalu tempel kodenya.',
    'Berlaku 60 detik.'
  ].join('\n'));
  await sendText(pairing.dmJid, formattedCode);
}

async function sendPairingImage(pairing, qr) {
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

async function expireJadibotPairing(pairing) {
  if (pairing.finished) return;
  // The QR was scanned and WhatsApp is still finishing the login, so wait a little longer.
  if (pairing.connection.isRegistered() && pairing.loginWaits < JADIBOT_LOGIN_WAIT_LIMIT) {
    pairing.loginWaits += 1;
    pairing.timer = setTimeout(() => expireJadibotPairing(pairing).catch((error) => handleFailure(error)), 15000);
    return;
  }
  await logger.warn('Pairing expired', { requester: pairing.request.requesterJid, mode: pairing.request.mode, delivered: Boolean(pairing.deliveredAt), registered: pairing.connection.isRegistered() });
  const byAdmin = Boolean(pairing.request.byAdmin);
  const hint = pairing.request.mode === 'qr' ? ` Jika QR tidak bisa discan, coba ,jadibot -kode${byAdmin ? ' <nomor>' : ''}.` : '';
  const approvalNote = byAdmin ? '' : ' (tanpa persetujuan ulang selama 10 menit)';
  await failJadibotPairing(pairing, `QR/kode kedaluwarsa. Ketik ,jadibot lagi untuk mendapatkan yang baru${approvalNote}.${hint}`, pairing.deliveredAt ? pairing.dmJid : pairing.request.chatJid);
}

async function closePairing(pairing) {
  pairing.finished = true;
  clearTimeout(pairing.timer);
  jadibotPairings.delete(pairing.request.requesterJid);
  if (pairing.qrKey) await sendBotMessage(pairing.dmJid, { delete: pairing.qrKey }).catch(() => {});
}

async function failJadibotPairing(pairing, text, noticeJid = pairing.dmJid) {
  if (pairing.finished) return;
  await closePairing(pairing);
  pairing.connection.stop();
  await fs.rm(pairing.authDir, { recursive: true, force: true });
  if (text) await safeSendText(noticeJid, text);
}

async function rejectPairedAccount(pairing, text) {
  await pairing.connection.logout();
  await fs.rm(pairing.authDir, { recursive: true, force: true });
  await safeSendText(pairing.dmJid, text);
}

async function finishJadibotPairing(pairing, sock) {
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
  await startWorker(worker);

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

function createWorkerAccess(workerId) {
  return {
    canUseAs: (commandName) => workerCommandAllowed(ownerState.workerStore.get(workerId), commandName),
    isOpen: () => false,
    isAdmin: () => false
  };
}

function createWorkerScope(worker, connection) {
  const dataDir = ownerState.workerStore.dataDir(worker);
  return {
    workerId: worker.id,
    state: {
      get sock() { return connection.sock; },
      get connected() { return connection.connected; },
      chatDirectory: new ChatDirectory(),
      viewOnceCache: new ViewOnceCache(),
      soundStickerCache: createSoundStickerCache(dataDir),
      sessionPrompts: new Map(),
      confirmStore: new PendingConfirmStore(),
      reactionActions: new ReactionActionStore(),
      ignoredOwnMessageIds: new Set(),
      pdfSessions: new PdfSessions(ownerState.tools),
      toVideoSessions: new ToVideoSessions(ownerState.tools),
      stimpaSessions: new StimpaSessions(),
      qrSessions: new QrSessions(),
      restoreSessions: new RestoreSessions(),
      saveRecorder: new SaveRecorder({ file: path.join(dataDir, 'saved-messages.json'), mediaDir: path.join(dataDir, 'saved-messages') }),
      taskRecorder: new TaskRecorder(),
      anticall: new AnticallStore(path.join(dataDir, 'anticall.json'), path.join(dataDir, 'anticall-media')),
      commandAccess: createWorkerAccess(worker.id),
      notesFile: path.join(dataDir, 'notes.json'),
      linksFile: path.join(dataDir, 'links.json'),
      promptKeysFile: path.join(dataDir, 'prompt-keys.json'),
      cintaRecorder: new CintaRecorder()
    }
  };
}

async function startWorker(worker) {
  if (workerRuntimes.has(worker.id)) return workerRuntimes.get(worker.id);
  const runtime = { workerId: worker.id, connection: null, scope: null, limiter: new ReplyLimiter() };
  runtime.connection = new WorkerConnection({
    authDir: state.workerStore.authDir(worker),
    logger,
    label: `worker-${worker.id}`,
    handlers: {
      onOpen: (sock) => handleWorkerOpen(runtime, sock),
      onClose: () => handleWorkerClose(runtime),
      onLoggedOut: () => handleWorkerLoggedOut(runtime),
      onMessages: (event) => workerScope.run(runtime.scope, () => onWorkerMessageUpsert(runtime, event)),
      onMessagesArrived: (event) => workerScope.run(runtime.scope, () => onGameMessagesArrived(event)),
      onReactions: (updates) => workerScope.run(runtime.scope, () => onWorkerReactions(runtime, updates)),
      onContacts: (contacts) => rememberImportantContacts(runtime, contacts)
    }
  });
  runtime.scope = createWorkerScope(worker, runtime.connection);
  workerRuntimes.set(worker.id, runtime);
  await runtime.scope.state.soundStickerCache.load();
  await runAsOwner(() => runtime.connection.start());
  return runtime;
}

async function startAllWorkers() {
  await fs.rm(WORKERS_PENDING_DIR, { recursive: true, force: true });
  // Close gaps left by earlier deletions (ids 2, 3, 4 become 1, 2, 3) before anything connects.
  await compactWorkerIds().catch((error) => logger.error('Worker renumber failed', { error: error.message }));
  for (const worker of state.workerStore.activeWorkers()) {
    await state.workerStore.update(worker.id, { status: 'offline' });
    startWorker(worker).catch((error) => logger.error('Worker start failed', { worker: worker.id, error: error.message }));
  }
}

async function handleWorkerOpen(runtime, sock) {
  const worker = state.workerStore.get(runtime.workerId);
  if (!worker) return;
  const now = new Date().toISOString();
  await state.workerStore.update(worker.id, {
    status: 'online',
    connectedAt: now,
    lastSeenAt: now,
    lidJid: sock.user?.lid ? jidNormalizedUser(sock.user.lid) : worker.lidJid,
    name: sock.user?.name || worker.name
  });
  if (!worker.hasProfilePicture) await saveWorkerProfilePicture(worker, sock);
}

async function saveWorkerProfilePicture(worker, sock) {
  try {
    const url = await sock.profilePictureUrl(worker.phoneJid, 'image');
    if (!url) return;
    const response = await fetch(url);
    if (!response.ok) return;
    await fs.writeFile(state.workerStore.profilePath(worker), Buffer.from(await response.arrayBuffer()));
    await state.workerStore.update(worker.id, { hasProfilePicture: true });
  } catch (error) {
    await logger.warn('Worker profile picture unavailable', { worker: worker.id, error: error.message });
  }
}

async function handleWorkerClose(runtime) {
  const worker = state.workerStore.get(runtime.workerId);
  if (worker?.status === 'online') await state.workerStore.update(worker.id, { status: 'offline', lastSeenAt: new Date().toISOString() });
}

async function handleWorkerLoggedOut(runtime) {
  workerRuntimes.delete(runtime.workerId);
  if (adminWorkerSession?.workerId === runtime.workerId) adminWorkerSession = null;
  const worker = await state.workerStore.archive(runtime.workerId);
  if (worker) await notifyOwner(`Worker #${worker.id} (${worker.name || worker.phone}, ${waLink(worker)}) logout dari WhatsApp. Folder diarsipkan.`);
}

// Fully delete a worker: stop its live connection, drop it from the list, remove its folders.
// After this the number is no longer treated as a bot account (isBotActor).
// Its Important log and sticker list go too, then the remaining ids are renumbered 1, 2, 3, ...
async function removeWorkerCompletely(id) {
  const workerId = Number(id);
  const runtime = workerRuntimes.get(workerId);
  if (runtime) { runtime.connection?.stop?.(); workerRuntimes.delete(workerId); }
  if (adminWorkerSession?.workerId === workerId) adminWorkerSession = null;
  const worker = await state.workerStore.remove(workerId);
  await state.important?.store.purgeAll(workerId).catch((error) => logger.warn('Important purge failed', { workerId, error: error.message }));
  await state.important?.stickers?.clearAccount(workerId).catch(() => {});
  await compactWorkerIds({ restart: true });
  await syncImportantWeb().catch(() => {});
  return worker;
}

// Keep worker ids 1, 2, 3, ... with no gaps. Each moved worker's connection is stopped, its
// session folder, Important log and sticker list move to the new id, then it is started again.
// Old Important media links that carry the previous id stop resolving.
let workerIdChain = Promise.resolve();
function compactWorkerIds({ restart = false } = {}) {
  const run = workerIdChain.then(async () => {
    const plan = state.workerStore.compactPlan();
    if (!plan.length) {
      if (state.workerStore.data.nextId !== state.workerStore.list().length + 1) await state.workerStore.renumber([]);
      return [];
    }
    const moved = plan.map(([from]) => from);
    const restartIds = [];
    for (const from of moved) {
      const runtime = workerRuntimes.get(from);
      if (!runtime) continue;
      runtime.connection?.stop?.();
      workerRuntimes.delete(from);
      restartIds.push(from);
    }
    if (moved.includes(adminWorkerSession?.workerId)) adminWorkerSession = null;
    // Give Baileys a moment to finish writing session files before the folders move.
    if (restartIds.length) await wait(1500);
    for (const [from, to] of plan) {
      await state.important?.store.renameWorker(from, to);
      await state.important?.stickers?.renameAccount(from, to);
    }
    await state.workerStore.renumber(plan);
    await logger.info('Worker ids renumbered', { plan });
    if (restart) {
      for (const [from, to] of plan) {
        if (!restartIds.includes(from)) continue;
        const worker = state.workerStore.get(to);
        if (worker && worker.status !== 'logged_out') startWorker(worker).catch((error) => logger.error('Worker start failed', { worker: to, error: error.message }));
      }
    }
    return plan;
  });
  workerIdChain = run.catch(() => {});
  return run;
}

async function runWorkerHousekeeping() {
  await cleanupJadibotState();
  for (const runtime of workerRuntimes.values()) {
    runtime.limiter.cleanup(CINTA_REPLY_WINDOW_MS);
    await workerScope.run(runtime.scope, () => expireListeningSessions());
  }
  if (adminWorkerSession) await workerScope.run(adminWorkerSession.scope, () => expireListeningSessions());
}

async function showWorkerTyping(jid, delayRange) {
  await state.sock.sendPresenceUpdate('composing', jid).catch(() => {});
  await wait(randomDelayMs(delayRange));
  await state.sock.sendPresenceUpdate('paused', jid).catch(() => {});
}

async function onWorkerMessageUpsert(runtime, event) {
  const service = state.workerStore.get(runtime.workerId)?.service;
  if (collectsOnlyStickers(service)) {
    state.important?.recorder.collectStickers(runtime.workerId, runtime.connection?.sock, event);
    return;
  }
  if (!event.web) recordImportant(runtime, event);
  if (!event.web) queueIncomingNotify(runtime.workerId, event);
  if (event.type !== 'notify') return;
  for (const message of event.messages || []) {
    if (!message.message || !message.key?.remoteJid) continue;
    const jid = message.key.remoteJid;
    if (jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) continue;
    if (message.message.protocolMessage || message.message.reactionMessage) continue;
    if (message.key.fromMe && isIgnoredOwnOutput(message)) continue;
    const text = getMessageText(message);
    try {
      const worker = state.workerStore.get(runtime.workerId);
      if (!worker) return;
      rememberMessageDirectory(message);
      state.viewOnceCache.remember(message);
      rememberSoundSticker(message);
      const gameWork = takeGameMessage(message, event);
      if (gameWork) { await gameWork; continue; }
      if (message.key.fromMe) await handleWorkerOperatorMessage(runtime, worker, message, text);
      else if (!await maybeHandleWorkerPublicMessage(runtime, worker, message, text)) await maybeReplyWorkerService(runtime, worker, message, text);
    } catch (error) {
      await handleFailure(error, { jid, text, messageId: message.key?.id });
    }
  }
}

async function onWorkerReactions(runtime, updates) {
  for (const update of updates || []) {
    try {
      // The worker's own reactions (game answers, command progress) are never a cancel/confirm.
      if (isIgnoredOwnOutput({ key: update.reaction?.key })) continue;
      const gameWork = claimGameReaction(update);
      if (gameWork) { await gameWork; continue; }
      if (!update.reaction?.key?.fromMe) continue;
      const service = state.workerStore.get(runtime.workerId)?.service;
      if (service === 'audit' || collectsOnlyStickers(service)) continue;
      if (await maybeReplyCintaReaction(runtime, update)) continue;
      await handleReactionAction(update);
    } catch (error) {
      await handleFailure(error, { jid: update?.key?.remoteJid, messageId: update.key?.id });
    }
  }
}

// Message ids are the same for sender and receiver, so bot replies can be recognized on the other account.
function isWorkerBotOutput(message) {
  const id = message.key?.id;
  if (!id) return false;
  for (const runtime of workerRuntimes.values()) {
    if (runtime.scope.state.ignoredOwnMessageIds.has(id)) return true;
  }
  return false;
}

const publicCommandClaims = new Map();
const PUBLIC_CLAIM_TTL_MS = 10 * 60 * 1000;

// The admin and every worker run in this process and see the same message id,
// so only the first bot that claims a public command answers it.
function claimPublicCommand(message) {
  const id = message?.key?.id;
  if (!id) return true;
  const now = Date.now();
  for (const [claimed, at] of publicCommandClaims) {
    if (now - at < PUBLIC_CLAIM_TTL_MS) break;
    publicCommandClaims.delete(claimed);
  }
  if (publicCommandClaims.has(id)) return false;
  publicCommandClaims.set(id, now);
  return true;
}

// A command typed from a bot number is handled by that bot itself, so the other bots ignore it.
function isBotActor(actorJid, { skipOwner = false, skipWorkerId = null } = {}) {
  if (!actorJid) return false;
  if (!skipOwner && isOwnerAccountJid(actorJid)) return true;
  return (ownerState.workerStore?.activeWorkers() || []).some((worker) => worker.id !== skipWorkerId
    && [worker.phoneJid, worker.lidJid].some((jid) => sameActor(jid, actorJid)));
}

// A group a worker opened with allow here: when the main account is in that group too (online,
// bot not paused), the main account answers the public commands and the worker stays quiet; the
// commands are the ones the worker would allow (its default-command setting included). Without
// the main account in the group, the online worker answers.
function ownerAnswersInGroup(jid) {
  return Boolean(jid?.endsWith('@g.us') && ownerState.connected && ownerState.botState?.isEnabled?.() !== false
    && ownerState.groups?.has(jid));
}

function groupHeldByWorker(jid) {
  if (!jid?.endsWith('@g.us') || ownerState.commandAccess?.isHere(jid) || ownerAnswersInGroup(jid)) return null;
  const holder = ownerState.workerStore?.publicChatHolder(jid);
  return holder && workerRuntimes.get(holder.id)?.connection?.connected ? holder : null;
}

// The worker that opened this group, when the main account answers for it (see above).
function workerOpenedGroupForOwner(jid) {
  if (!ownerAnswersInGroup(jid)) return null;
  return ownerState.workerStore?.publicChatHolder(jid) || null;
}

function workerYieldsToAdmin(jid, actorJid) {
  if (!ownerState.connected || !jid?.endsWith('@g.us')) return false;
  if (ownerState.commandAccess?.isHere(jid)) return true;
  if (ownerAnswersInGroup(jid)) return true;
  return Boolean(ownerState.commandAccess?.isAdmin(actorJid) && ownerState.commandAccess.isOpen(jid));
}

// Other people may use public commands in a chat the worker operator opened with ,allow here on.
async function maybeHandleWorkerPublicMessage(runtime, worker, message, text) {
  const jid = message.key.remoteJid;
  if (!(worker.publicChats || []).includes(jid)) return false;
  const command = parseCommand(text);
  const actorJid = messageActorJid(message);
  const ownSession = Boolean(activeSessionType(jid)) && activeSessionActorMatches(jid, actorJid);
  const control = ['end', 'cancel'].includes(command?.name);
  if (command && !workerPublicCommandAllowed(worker, command.name) && !(control && ownSession)) return false;
  if (!command && !ownSession) return false;
  if (ownerState.ignoredOwnMessageIds.has(message.key.id) || isWorkerBotOutput(message)) return true;
  if (isBotActor(actorJid, { skipWorkerId: worker.id })) return Boolean(command);
  if (workerYieldsToAdmin(jid, actorJid)) return false;
  if (command && !claimPublicCommand(message)) return true;
  if (command && !control && !runtime.limiter.allow(WORKER_REPLY_KEY, WORKER_REPLY_LIMIT, CINTA_REPLY_WINDOW_MS)) return true;
  await handleWorkerOperatorMessage(runtime, worker, message, text, false, { publicUser: true });
  return true;
}

function publicChatLabel(jid) {
  const name = state.chatDirectory.nameFor(jid);
  if (jid.endsWith('@g.us')) return name ? `Grup ${name}` : `Grup ${jid}`;
  return `${name ? `${name} ` : ''}(+${displayPhoneFromJid(jid)})`;
}

async function handleWorkerAllow(worker, jid, command) {
  const { scope, enabled } = parseAllowArgs(command.args);
  if (scope === 'all') throw new UserInputError('Worker hanya bisa ,allow here on|off di chat yang ingin dibuka.');
  if (enabled && jid.endsWith('@g.us')) {
    const holder = state.workerStore.publicChatHolder(jid, worker.id);
    if (holder) throw new UserInputError(`Grup ini sudah dibuka worker #${holder.id}. Minta operatornya ketik ,allow here off dulu.`);
    if (ownerState.commandAccess?.isHere(jid)) throw new UserInputError('Grup ini sudah dibuka bot admin, jadi command publik dijawab bot admin.');
  }
  const opened = worker.publicChats || [];
  if (enabled && !opened.includes(jid) && opened.length >= WORKER_PUBLIC_CHAT_LIMIT) {
    throw new UserInputError([
      `Worker hanya bisa membuka maksimal ${WORKER_PUBLIC_CHAT_LIMIT} chat. Yang sedang aktif:`,
      ...opened.map((chat, index) => `${index + 1}. ${publicChatLabel(chat)}`),
      '',
      'Ketik ,allow here off di salah satu chat itu dulu, lalu coba lagi di sini.'
    ].join('\n'));
  }
  const updated = await state.workerStore.setPublicChat(worker.id, jid, enabled);
  const commands = [...WORKER_PUBLIC_COMMANDS]
    .filter((name) => workerPublicCommandAllowed(updated, name))
    .map((name) => `${COMMAND_PREFIX}${name}`)
    .join(', ');
  await sendText(jid, [
    `Akses publik worker di chat ini: ${enabled ? 'aktif' : 'nonaktif'}.`,
    enabled ? `Command publik: ${commands || '-'}.` : null,
    `Chat terbuka: ${updated.publicChats.length}/${WORKER_PUBLIC_CHAT_LIMIT}.`,
    enabled ? 'Batas anti-ban worker tetap berlaku.' : null
  ].filter(Boolean).join('\n'));
}

async function handleWorkerOperatorMessage(runtime, worker, message, text, viaAdmin = false, { publicUser = false } = {}) {
  const jid = message.key.remoteJid;
  const command = parseCommand(text);
  const actorJid = messageActorJid(message);
  if (worker.service === 'audit' && !viaAdmin) return;
  const sessionActorMatches = activeSessionActorMatches(jid, actorJid);
  const isControlCommand = ['end', 'cancel'].includes(command?.name);
  if (sessionActorMatches && !isControlCommand) {
    if (state.cintaRecorder.has(jid)) {
      await listeningProgress(jid, await state.cintaRecorder.record(state.sock, message));
      return;
    }
    if (state.qrSessions.has(jid)) {
      await maybeCollectQrItem(message, text);
      return;
    }
    if (state.toVideoSessions.has(jid)) {
      await collectToVideoItem(message, text);
      return;
    }
    if (state.stimpaSessions.has(jid)) {
      await collectStimpaItem(message);
      return;
    }
  }
  if (!command) {
    if (sessionActorMatches) await maybeCollectPdfItem(message, text);
    return;
  }
  await runWorkerCommand(runtime, worker, message, command, { actorJid, viaAdmin, publicUser });
}

async function runWorkerCommand(runtime, worker, message, command, { actorJid, viaAdmin, publicUser = false }) {
  const jid = message.key.remoteJid;
  if (!workerCommandAllowed(worker, command.name)) {
    const exitHint = viaAdmin ? ' Keluar dari sesi worker dengan ,worker exit.' : '';
    await sendText(jid, botText(`Command ${COMMAND_PREFIX}${command.name} tidak tersedia untuk worker ini. Ketik ,help${exitHint}`));
    return;
  }
  if (!viaAdmin && !['end', 'cancel', 'confirm'].includes(command.name)) {
    const limitKey = `command:${actorJid}:${normalizeLookupText(getMessageText(message))}`;
    if (!runtime.limiter.allow(limitKey, WORKER_COMMAND_LIMIT, WORKER_COMMAND_WINDOW_MS)) return;
    await showWorkerTyping(jid, WORKER_COMMAND_DELAY_MS);
  }
  if (command.name === 'allow') {
    if (viaAdmin) throw new UserInputError('Atur akses worker dari nomor worker itu sendiri: ketik ,allow here on|off di chat yang ingin dibuka.');
    await handleWorkerAllow(worker, jid, command);
  } else if (command.name === 'cinta') {
    await handleCintaCommand(worker, jid, command, actorJid);
  } else if (command.name === 'test' && worker.service === 'audit') {
    await handleAuditCommand(worker, message);
  } else if (command.name === 'status') {
    await handleWorkerStatus(jid, worker);
  } else {
    await handleCommand(message, command, {
      actorJid, isOwner: false, isAdmin: false,
      publicOpen: publicUser, workerPublic: publicUser
    });
  }
}

async function handleWorkerStatus(jid, worker) {
  const online = workerRuntimes.get(worker.id)?.connection.connected;
  await sendText(jid, [
    `${online ? '🟢' : '🔴'} *Worker #${worker.id}* · ${online ? 'online' : 'offline'}`,
    `• Nomor: +${worker.phone}`,
    `• Terhubung sejak: ${worker.connectedAt ? formatWib(worker.connectedAt) : '-'}`,
    '',
    replyHint('Berhenti jadi worker: logout perangkat tertaut di WhatsApp.')
  ].join('\n'));
}

async function toPhoneJid(sock, jid) {
  if (!jid || !jid.endsWith('@lid')) return jid || null;
  try {
    return (await sock?.signalRepository?.lidMapping?.getPNForLID(jid)) || null;
  } catch {
    return null;
  }
}

// WhatsApp can address the same account by phone JID or LID, so a LID is converted to a phone JID before comparing.
async function isSameAccount(sock, left, right) {
  if (!left || !right) return false;
  if (sameActor(left, right)) return true;
  const [leftPhone, rightPhone] = await Promise.all([toPhoneJid(sock, left), toPhoneJid(sock, right)]);
  return Boolean(leftPhone && rightPhone && sameActor(leftPhone, rightPhone));
}

async function isWorkerDm(message, worker) {
  const chatJids = [message.key.remoteJid, message.key.remoteJidAlt].filter(Boolean);
  for (const workerJid of [worker.phoneJid, worker.lidJid].filter(Boolean)) {
    for (const chatJid of chatJids) {
      if (await isSameAccount(ownerState.sock, workerJid, chatJid)) return true;
    }
  }
  return false;
}

async function resolveAuditTarget(runtime, worker, message) {
  const chatJid = message.key.remoteJid;
  if (chatJid.endsWith('@g.us')) {
    try {
      await runtime.connection.sock.groupMetadata(chatJid);
    } catch {
      throw new UserInputError(`Worker #${worker.id} tidak berada di grup ini.`);
    }
    return chatJid;
  }
  if (await isWorkerDm(message, worker)) return ownUserJid();
  throw new UserInputError(`Worker #${worker.id} bukan peserta chat ini. Jalankan di DM dengan nomor worker atau di grup yang sama.`);
}

// The audit service answers from the worker's own account, so it only works where the worker is a participant.
async function handleAuditCommand(worker, message) {
  const runtime = workerRuntimes.get(worker.id);
  if (!runtime?.connection.connected) throw new UserInputError(`Worker #${worker.id} sedang offline.`);
  const targetJid = await resolveAuditTarget(runtime, worker, message);
  try {
    await workerScope.run(runtime.scope, () => sendText(targetJid, 'test'));
  } catch (error) {
    throw new UserInputError(`Worker #${worker.id} gagal mengirim ke chat ini: ${error.message}`);
  }
}

function createAdminSessionScope(worker) {
  const ownerSockView = { get sock() { return ownerState.sock; }, get connected() { return ownerState.connected; } };
  const scope = createWorkerScope(worker, ownerSockView);
  // Replies are sent by the owner account, so its own message ids must be ignored by the owner pipeline.
  scope.state.ignoredOwnMessageIds = ownerState.ignoredOwnMessageIds;
  scope.adminHeader = `*Admin sebagai Worker #${worker.id} - +${worker.phone}*`;
  return scope;
}

function adminSessionHasActiveSession() {
  return Boolean(adminWorkerSession && workerScope.run(adminWorkerSession.scope, () => hasAnyTempSession()));
}

async function startAdminWorkerSession(jid, worker) {
  if (worker.status === 'logged_out') throw new UserInputError(`Worker #${worker.id} sudah logout dan diarsipkan.`);
  if (adminSessionHasActiveSession()) throw new UserInputError(`Masih ada sesi aktif di worker #${adminWorkerSession.workerId}. Selesaikan dengan ,end atau batalkan dengan ,cancel dulu.`);
  const previous = adminWorkerSession?.workerId;
  adminWorkerSession = { workerId: worker.id, startedAt: Date.now(), scope: createAdminSessionScope(worker) };
  await sendText(jid, [
    previous && previous !== worker.id ? `Sesi worker #${previous} ditutup.` : null,
    `Masuk sesi worker #${worker.id} (${worker.name || worker.phone}).`,
    'Command di chat mana pun sekarang dijalankan sebagai worker ini, dan balasannya diberi tanda status di baris paling atas.',
    'Keluar: ,worker exit'
  ].filter(Boolean).join('\n'));
}

async function exitAdminWorkerSession(jid) {
  if (!adminWorkerSession) {
    await sendText(jid, botText('Tidak ada sesi worker yang aktif.'));
    return;
  }
  if (adminSessionHasActiveSession()) throw new UserInputError(`Masih ada sesi aktif di worker #${adminWorkerSession.workerId}. Selesaikan dengan ,end atau batalkan dengan ,cancel dulu, lalu ,worker exit.`);
  const workerId = adminWorkerSession.workerId;
  adminWorkerSession = null;
  await sendText(jid, botText(`Keluar dari sesi worker #${workerId}.`));
}

async function handleAdminSessionMessage(message, text, command) {
  const worker = state.workerStore.get(adminWorkerSession.workerId);
  if (!worker || worker.status === 'logged_out') {
    adminWorkerSession = null;
    return false;
  }
  if (command?.name === 'worker' || command?.name === 'jadibot' || command?.name === 'game') return false;
  return workerScope.run(adminWorkerSession.scope, async () => {
    if (!command && !activeSessionType(message.key.remoteJid)) return false;
    const runtime = workerRuntimes.get(worker.id) || { limiter: new ReplyLimiter() };
    await handleWorkerOperatorMessage(runtime, worker, message, text, true);
    return true;
  });
}

async function handleAdminSessionReaction(update) {
  return workerScope.run(adminWorkerSession.scope, () => handleReactionAction(update, { allowDelete: false }));
}

async function handleWorkerAdminCommand(message, command, context) {
  if (!context.isOwner) throw new UserInputError('Command ,worker hanya bisa dipakai akun admin utama.');
  const jid = message.key.remoteJid;
  const action = (command.args[0] || 'list').toLowerCase();
  if (action === 'list') {
    await sendText(jid, formatWorkerList(state.workerStore.list()));
  } else if (action === 'info') {
    await sendWorkerInfo(jid, state.workerStore.find(command.args[1]));
  } else if (action === 'session') {
    await startAdminWorkerSession(jid, state.workerStore.find(command.args[1]));
  } else if (action === 'exit') {
    await exitAdminWorkerSession(jid);
  } else if (action === 'service') {
    await handleWorkerServiceCommand(jid, command.args.slice(1));
  } else if (action === 'default') {
    await handleWorkerDefaultCommand(jid, command.args.slice(1));
  } else if (action === 'key') {
    await handleWorkerKeyCommand(jid, command.args.slice(1));
  } else if (['delete', 'hapus', 'remove', 'del'].includes(action)) {
    const worker = state.workerStore.find(command.args[1]);
    const removed = await removeWorkerCompletely(worker.id);
    await sendText(jid, card({
      icon: ICON.ok,
      title: `Worker #${removed.id} dihapus dari daftar`,
      lines: [
        `${removed.name || `+${removed.phone}`} (${waLink(removed)})`,
        'Sesi & folder dihapus. Nomor ini tidak lagi dianggap akun bot, jadi AI bisa membalasnya.'
      ]
    }));
  } else {
    throw new UserInputError(HELP_DETAILS.worker.join('\n'));
  }
}

async function sendWorkerInfo(jid, worker) {
  const dataDir = state.workerStore.dataDir(worker);
  const [notes, links] = await Promise.all([
    listNotes(path.join(dataDir, 'notes.json')),
    listLinks(path.join(dataDir, 'links.json'))
  ]);
  const caption = formatWorkerInfo(worker, {
    folder: path.relative(ROOT_DIR, state.workerStore.dirFor(worker)),
    notesCount: notes.length,
    linksCount: links.length,
    adminSession: adminWorkerSession?.workerId === worker.id
  });
  const profilePath = state.workerStore.profilePath(worker);
  if (worker.hasProfilePicture && await fileExists(profilePath)) {
    await sendBotMessage(jid, { image: { url: profilePath }, caption });
  } else {
    await sendText(jid, botText(`${caption}\nFoto profil: tidak tersedia`));
  }
}

async function handleWorkerServiceCommand(jid, args) {
  if (!args.length || args[0].toLowerCase() === 'list') {
    await sendText(jid, formatWorkerServiceList());
    return;
  }
  const worker = state.workerStore.find(args[0]);
  const serviceName = (args[1] || '').toLowerCase();
  if (!serviceName) throw new UserInputError('Format: ,worker service <id|nomor> <nama|off>');
  if (serviceName === 'off') {
    await state.workerStore.update(worker.id, { service: null });
    await syncImportantWeb();
    await sendText(jid, card({ icon: ICON.ok, title: `Service worker #${worker.id} dilepas`, lines: ['Worker kembali pakai command default.'] }));
    return;
  }
  const service = findWorkerService(serviceName);
  if (!service) throw new UserInputError(`Service "${serviceName}" tidak ada. Lihat ,worker service list`);
  await state.workerStore.update(worker.id, serviceChanges(service.name));
  await syncImportantWeb();
  if (recordsChats(service.name)) {
    await sendText(jid, card({
      icon: ICON.ok,
      title: `Worker #${worker.id} pakai service ${service.name}`,
      lines: [
        'Semua chat masuk & keluar dicatat terenkripsi.',
        ...importantUrls().map((url) => `• ${url}`)
      ],
      hint: `Key login: ${cmd(',worker key')}`
    }));
    return;
  }
  if (collectsOnlyStickers(service.name)) {
    await sendText(jid, card({
      icon: ICON.ok,
      title: `Worker #${worker.id} pakai service ${service.name}`,
      lines: [
        `Hanya stiker yang diterima yang dikumpulkan (${SECOND_STICKER_LIMIT} terbaru). Pesan lain diabaikan dan worker ini tidak punya command.`,
        'Notifikasi (trigger word akun lain, reminder, notifikasi bot) dikirim ke DM akun utama.',
        ...importantUrls().map((url) => `• ${url}`)
      ],
      hint: `Key login: ${cmd(',worker key')}`
    }));
    return;
  }
  await sendText(jid, card({
    icon: ICON.ok,
    title: `Worker #${worker.id} pakai service ${service.name}`,
    lines: [
      `Cara pakai: ${cmd(`,worker session ${worker.id}`)}, lalu ketik ${cmd(`,${service.commands[0]}`)} di chat mana pun.`,
      service.name === 'audit' ? 'Worker audit pasif: hanya membalas di DM dengan nomor worker atau di grup yang sama.' : null
    ]
  }));
}

async function handleWorkerDefaultCommand(jid, args) {
  const worker = state.workerStore.find(args[0]);
  const value = (args[1] || '').toLowerCase();
  if (!['on', 'off'].includes(value)) throw new UserInputError('Format: ,worker default <id|nomor> on|off');
  if (value === 'on' && collectsOnlyStickers(worker.service)) throw new UserInputError('Service second tidak punya command. Ganti service worker ini dulu.');
  await state.workerStore.update(worker.id, { allowDefaultCommands: value === 'on' });
  await sendText(jid, botText(`Command default worker #${worker.id} ${value === 'on' ? 'diaktifkan' : 'dinonaktifkan'}.${worker.service ? '' : ' Worker tanpa service selalu memakai command default.'}`));
}

// ---------- service "important": encrypted chat log + Web UI ----------
const IMPORTANT_RETENTION_DAYS = 7;

function importantWorkers() {
  return (state.workerStore?.list() || []).filter((worker) => recordsChats(worker.service) && worker.status !== 'logged_out');
}

// Connected "second" workers: no chat tab in the Web UI, only a sticker tab.
function stickerWorkers() {
  return (state.workerStore?.list() || []).filter((worker) => collectsOnlyStickers(worker.service) && worker.status !== 'logged_out');
}

// A "second" worker answers nobody, so it must not keep groups it opened with ,allow here on.
function serviceChanges(service) {
  return collectsOnlyStickers(service) ? { service, publicChats: [] } : { service };
}

function isImportantWorker(id) {
  return importantWorkers().some((worker) => worker.id === Number(id));
}

async function setupImportant() {
  let root = IMPORTANT_ROOT;
  try {
    root = await prepareLocalPath(IMPORTANT_ROOT);
  } catch (error) {
    await logger.error('Important storage unavailable', { root: IMPORTANT_ROOT, error: error.message });
  }
  const vault = await new ImportantVault(path.join(ROOT_DIR, 'data', 'important-secret.json')).load();
  const store = new ImportantStore(root, vault);
  store.on('warn', (meta) => logger.warn('Important store warning', meta).catch(() => {}));
  const auth = await new ImportantAuth(path.join(ROOT_DIR, 'data', 'important-auth.json')).load();
  // Library stickers carry the bot's own author/title (config sticker.defaultAuthor/defaultTitle).
  const stickers = new StickerLibrary(path.join(root, 'stickers'), vault, {
    limitFor: (account) => (collectsOnlyStickers(state.workerStore?.get(account)?.service) ? SECOND_STICKER_LIMIT : null),
    retag: (buffer) => applyStickerMetadata(buffer, { author: DEFAULT_STICKER_AUTHOR, title: DEFAULT_STICKER_TITLE }),
    tagStamp: () => JSON.stringify([DEFAULT_STICKER_AUTHOR, DEFAULT_STICKER_TITLE])
  });
  stickers.retagAll()
    .then((count) => { if (count) logger.info('Sticker library retagged', { count }).catch(() => {}); })
    .catch((error) => logger.warn('Sticker library retag failed', { error: error.message }).catch(() => {}));
  stickers.on('warn', (meta) => logger.warn('Sticker library warning', meta).catch(() => {}));
  // "Hapus semua data" for an account in the Web UI also clears its received stickers (favorites stay).
  store.on('purge', ({ workerId, all }) => { if (all) stickers.clearAccount(workerId).catch(() => {}); });
  const recorder = new ImportantRecorder({
    store,
    logger,
    onSticker: ({ workerId, buffer, ...meta }) => stickers.add(workerId, buffer, meta),
    downloadMedia: async (sock, message) => {
      const media = await downloadMessageMedia(sock, message, 'important');
      if (!media) return null;
      let sound = null;
      try {
        const result = { buffer: await fs.readFile(media.path), mimetype: media.mimetype };
        // Sound sticker: keep its audio too so the Web UI can play it.
        if (media.type === 'stickerMessage' && stickerAudioOf(media)) {
          sound = await downloadStickerAudio(sock, media, 'important-audio').catch(() => null);
          if (sound) result.audio = { buffer: await fs.readFile(sound.path), mimetype: sound.mimetype };
        }
        return result;
      } finally {
        await cleanupFiles([media.path, sound?.path]);
      }
    }
  });
  const web = new ImportantWeb({
    auth,
    store,
    stickers: {
      list: () => stickers.list(),
      limitOf: (account) => stickers.limitOf(account),
      read: (id) => stickers.read(id),
      favorite: (id, on) => stickers.setFavorite(id, on),
      remove: (account, id) => stickers.remove(account, id),
      onChange: (listener) => stickers.on('change', listener)
    },
    gifs: gifSearch,
    exportSticker: exportImportantSticker,
    logger,
    host: IMPORTANT_HOST,
    port: IMPORTANT_PORT,
    ai: {
      get: () => ({
        available: aiChatEnabled(),
        enabled: aiChat.isEnabled(),
        manual: aiChat.enabled,
        dmEnabled: aiChat.dmEnabled,
        stickerReplies: aiChat.stickerReplies,
        persona: aiChat.persona || '',
        groupMode: aiChat.groupMode || 'off',
        groupMin: aiChat.groupMin || 5,
        groupMax: aiChat.groupMax || 10,
        sleep: aiChat.sleep || null,
        sleeping: aiChat.isSleeping?.() || false,
        schedules: aiChat.schedules || [],
        scheduleActive: aiChat.scheduleActive,
        hasSchedule: (aiChat.schedules || []).length > 0
      }),
      update: async ({ enabled, dmEnabled, stickerReplies, persona, groupMode, groupMin, groupMax, sleep, schedules } = {}) => {
        if (typeof persona === 'string') await aiChat.setPersona(persona);
        if (typeof groupMode === 'string') await aiChat.setGroupMode(groupMode);
        if (groupMin !== undefined || groupMax !== undefined) {
          await aiChat.setGroupRange(groupMin ?? aiChat.groupMin, groupMax ?? aiChat.groupMax);
        }
        if (sleep !== undefined && sleep && typeof sleep === 'object') await aiChat.setSleep(sleep);
        if (typeof dmEnabled === 'boolean') await aiChat.setDmEnabled(dmEnabled);
        if (typeof stickerReplies === 'boolean') await aiChat.setStickerReplies(stickerReplies);
        if (Array.isArray(schedules)) await aiChat.setSchedules(schedules);
        if (typeof enabled === 'boolean') await aiChat.setEnabled(enabled);
      }
    },
    chat: {
      get: () => {
        const c = ollamaChat.config;
        return {
          enabled: c.enabled !== false,
          host: c.host,
          model: c.model,
          instruction: c.instruction || '',
          think: Boolean(c.think),
          num_predict: c.options?.num_predict ?? '',
          temperature: c.options?.temperature ?? '',
          options: Object.entries(c.options || {}).map(([k, v]) => `${k}=${v}`).join(';')
        };
      },
      update: async (body = {}) => {
        const flags = {};
        if (body.reset) flags.reset = true;
        if (typeof body.enabled === 'boolean') { if (body.enabled) flags.on = true; else flags.off = true; }
        if (typeof body.model === 'string' && body.model.trim()) flags.model = body.model.trim();
        if (typeof body.host === 'string' && body.host.trim()) flags.ip = body.host.trim();
        if (typeof body.instruction === 'string') flags.instruction = body.instruction.trim() ? body.instruction : 'default';
        if (body.num_predict !== undefined && body.num_predict !== '' && body.num_predict !== null) flags.num = body.num_predict;
        if (body.temperature !== undefined && body.temperature !== '' && body.temperature !== null) flags.temp = body.temperature;
        if (typeof body.think === 'boolean') flags.think = body.think ? 'on' : 'off';
        if (typeof body.options === 'string' && body.options.trim()) flags.opt = body.options;
        await ollamaChat.setConfig(flags);
      }
    },
    config: {
      list: () => configKeyList().map((def) => ({
        key: def.key,
        label: def.label,
        type: def.type,
        value: formatConfigValue(state.runtimeConfig.get(def.key)),
        editable: AI_WEB_EDITABLE_CONFIG.has(def.type)
      })),
      set: async (key, value) => {
        const def = configKeyList().find((item) => item.key === key);
        if (!def) throw new UserInputError('Config tidak dikenal.');
        if (!AI_WEB_EDITABLE_CONFIG.has(def.type)) throw new UserInputError('Config tujuan/penyimpanan diatur lewat ,setup di WhatsApp.');
        const saved = await state.runtimeConfig.set(key, value);
        applyBotRuntimeState();
        return formatConfigValue(saved);
      }
    },
    control: { restart: () => restartBotProcess('web') },
    compose: {
      send: (workerId, jid, payload) => composeFromWeb(workerId, jid, payload),
      sendSticker: (workerId, jid, payload) => sendStickerFromWeb(workerId, jid, payload),
      sendGif: (workerId, jid, payload) => sendGifFromWeb(workerId, jid, payload),
      deleteForEveryone: (workerId, jid, id) => deleteForEveryoneFromWeb(workerId, jid, id),
      getDeleteForMe: (workerId) => webDeleteForMeEnabled(workerId),
      setDeleteForMe: (workerId, enabled) => setWebDeleteForMe(workerId, enabled)
    },
    webhooks: webhookAdmin,
    backup: { get: () => backupSettings(), update: (body) => setBackupSettings(body) },
    status: { get: () => collectDashboardStatus(), action: (name) => dashboardAction(name) },
    saved: {
      list: async () => (await listSaved()).map((item) => ({
        id: item.id,
        title: item.title,
        count: visibleRecordedEntries(item.entries || []).length,
        updatedAt: item.updatedAt || null
      })),
      send: async (id) => {
        const item = await getSaved(String(id));
        if (!item) throw new UserInputError('Save tidak ditemukan.');
        await runAsOwner(() => sendSaved(state.sock, ownUserJid(), item));
        return item.title;
      },
      remove: async (id) => {
        const item = await deleteSaved(String(id));
        return item.title;
      },
      // What a save holds, for previews; media files are served one by one through entryFile.
      detail: async (id) => {
        const item = await getSaved(String(id));
        if (!item) return null;
        return {
          id: item.id,
          title: item.title,
          createdAt: item.createdAt || null,
          updatedAt: item.updatedAt || null,
          entries: visibleRecordedEntries(item.entries || []).map((entry, index) => ({
            index,
            kind: entry.kind,
            messageType: entry.messageType || null,
            mimetype: entry.mimetype || null,
            fileName: entry.fileName || null,
            caption: entry.caption || '',
            text: entry.kind === 'media' ? '' : String(entry.text || entry.data?.text || '').slice(0, 2000),
            animated: Boolean(entry.isAnimated),
            sound: Boolean(entry.audioPath),
            ptt: Boolean(entry.ptt)
          }))
        };
      },
      entryFile: async (id, index) => {
        const item = await getSaved(String(id));
        const entry = item ? visibleRecordedEntries(item.entries || [])[Number(index)] : null;
        if (!entry?.path) return null;
        // Only files inside the saved-media folder, whatever the index says.
        const resolved = path.resolve(entry.path);
        if (!resolved.startsWith(path.resolve(SAVED_MESSAGES_DIR) + path.sep)) return null;
        const buffer = await fs.readFile(resolved).catch(() => null);
        return buffer ? { buffer, mimetype: entry.mimetype || 'application/octet-stream', fileName: entry.fileName || path.basename(resolved) } : null;
      }
    },
    workers: {
      isImportant: (id) => id === 'me' || isImportantWorker(id),
      list: async () => [
        {
          id: 'me',
          name: 'Saya (akun utama)',
          // The account's WhatsApp name: labels its tab in the sticker library.
          pushName: state.sock?.user?.name || state.sock?.user?.notify || '',
          phone: (ownUserJid() || '').split('@')[0] || '',
          status: state.connected ? 'online' : 'offline',
          hasAvatar: false,
          self: true
        },
        ...importantWorkers().map((worker) => ({
          id: worker.id,
          name: worker.name || '',
          phone: worker.phone,
          status: worker.status,
          hasAvatar: Boolean(worker.hasProfilePicture)
        }))
      ],
      stickerAccounts: () => [
        { id: 'me', name: state.sock?.user?.name || state.sock?.user?.notify || 'Saya (akun utama)' },
        ...[...importantWorkers(), ...stickerWorkers()].sort((a, b) => a.id - b.id).map((worker) => ({ id: worker.id, name: worker.name || '' }))
      ],
      avatar: async (id) => {
        if (id === 'me') return null;
        const worker = state.workerStore.get(id);
        return worker ? fs.readFile(state.workerStore.profilePath(worker)).catch(() => null) : null;
      },
      retention: (id) => (id === 'me' ? false : Boolean(state.workerStore.get(id)?.serviceConfig?.important?.retention7d)),
      setRetention: (id, enabled) => (id === 'me' ? undefined : setImportantRetention(id, enabled)),
      // Service switcher in the Web UI settings: every connected worker, not only the important ones.
      services: () => ({
        services: WORKER_SERVICES.map(({ name, description }) => ({ name, description })),
        workers: (state.workerStore?.list() || []).filter((worker) => worker.status !== 'logged_out').map((worker) => ({
          id: worker.id,
          name: worker.name || '',
          phone: worker.phone,
          status: worker.status,
          service: worker.service || null,
          // A worker without a service always has its default commands.
          defaultCommands: !worker.service || (Boolean(worker.allowDefaultCommands) && !collectsOnlyStickers(worker.service))
        }))
      }),
      setDefaultCommands: async (id, enabled) => {
        const worker = state.workerStore.get(Number(id));
        if (!worker) throw new UserInputError('Worker tidak ditemukan.');
        if (enabled && collectsOnlyStickers(worker.service)) throw new UserInputError('Service second tidak punya command.');
        await state.workerStore.update(worker.id, { allowDefaultCommands: Boolean(enabled) });
        await logger.info('Worker default commands changed from Web UI', { workerId: worker.id, enabled: Boolean(enabled) });
        return { id: worker.id, defaultCommands: !worker.service || Boolean(enabled) };
      },
      setService: (id, name) => setWorkerServiceFromWeb(id, name),
      notifySettings: () => notifySettings(),
      setNotifySettings: (body) => setNotifySettings(body),
      remove: async (id) => {
        const worker = state.workerStore.get(Number(id));
        if (!worker) throw new UserInputError('Worker tidak ditemukan.');
        await removeWorkerCompletely(worker.id);
        await state.important?.web?.start().catch(() => {});
        return { id: worker.id };
      }
    }
  });
  state.important = { store, auth, recorder, web, stickers };
  await syncImportantWeb();
  setInterval(() => runImportantRetention().catch((error) => handleFailure(error)), 60 * 60 * 1000).unref();
  runImportantRetention().catch((error) => handleFailure(error));
}

// Web UI download of a stored sticker: sound sticker -> mp4 with its audio,
// animated -> gif, static -> png. Temp files are removed right away.
async function exportImportantSticker(sticker, audio) {
  const stickerPath = makeTempPath('important-sticker', '.webp');
  const audioPath = audio ? makeTempPath('important-sticker-audio', '.ogg') : null;
  try {
    await fs.writeFile(stickerPath, sticker);
    const media = { path: stickerPath, type: 'stickerMessage', mimetype: 'image/webp', fileName: 'sticker.webp' };
    if (audio && state.tools?.ffmpeg) {
      await fs.writeFile(audioPath, audio);
      const video = await stickerToAudioVideo(media, audioPath, state.tools);
      return { buffer: video.buffer, mimetype: 'video/mp4', ext: 'mp4' };
    }
    return await stickerToDownload(media, state.tools);
  } finally {
    await cleanupFiles([stickerPath, audioPath]);
  }
}

async function setImportantRetention(id, enabled) {
  const worker = state.workerStore.get(id);
  if (!worker) return;
  const serviceConfig = worker.serviceConfig || {};
  await state.workerStore.update(worker.id, {
    serviceConfig: { ...serviceConfig, important: { ...(serviceConfig.important || {}), retention7d: Boolean(enabled) } }
  });
}

// Discord-style webhooks: another service POSTs text to a private link and the bot relays it to
// WhatsApp. Managed on the Web UI dashboard (sending account and target per webhook); ,webhook on
// makes one for the chat it is typed in. The server listens on the VPN addresses only, and only
// while at least one webhook is switched on.
async function setupWebhook() {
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

async function syncWebhookServer() {
  const { webhook: server, webhookConfig: config } = ownerState;
  if (!config?.anyEnabled) await server?.stop();
  else if (!server.running) await server.start().catch((error) => logger.warn('Webhook start failed', { error: error.message }));
}

const webhookError = (message) => Object.assign(new Error(message), { status: 503 });

// The account a webhook sends from: { run } executes inside it. Null when it is not connected.
function webhookSender(sender) {
  if (sender === 'me') return ownerState.connected && ownerState.sock ? { run: (fn) => runAsOwner(fn) } : null;
  const worker = sender === 'second' ? null : ownerState.workerStore?.list().find((item) => item.phone === sender);
  const runtime = sender === 'second' ? secondRuntime() : worker && workerRuntimes.get(worker.id);
  const scope = runtime?.scope;
  return scope?.state?.connected && scope.state.sock ? { run: (fn) => workerScope.run(scope, fn) } : null;
}

// Relays one webhook payload. Throws with a .status so the HTTP side can answer.
async function deliverWebhookMessage(hook, { content, username }) {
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
    rememberSecondSent(messageId);
    return sendBotMessage(target, { text }, { messageId, plain: true });
  });
}

// ---------- Web UI webhook management ----------
function listWebhooks() {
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
const webhookGroupCache = new Map();
async function listWebhookGroups(sender) {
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

async function webhookFields({ name, sender, target, enabled } = {}, current = null) {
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

const webhookAdmin = {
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
function backupSettings() {
  const target = state.runtimeConfig.storageTarget('backup');
  const group = state.runtimeConfig.destination('backup');
  const root = state.runtimeConfig.get('storage.root') || '';
  return {
    mode: target.mode,
    path: target.mode === 'local' ? target.path || '' : '',
    defaultPath: root ? path.join(root, 'backup') : '',
    group: group && typeof group === 'object' ? group.savedName || group.jid : String(group || ''),
    authDir: state.runtimeConfig.get('backup.authDir') || '',
    defaultAuthDir: root ? path.join(root, 'auth-backup') : ''
  };
}

async function setBackupSettings({ mode, path: folder, authDir } = {}) {
  if (authDir !== undefined) await state.runtimeConfig.set('backup.authDir', String(authDir));
  if (mode === 'local') await state.runtimeConfig.setStorage('backup', 'local', String(folder || '').trim());
  else if (mode === 'group') {
    if (state.runtimeConfig.storageTarget('backup').mode !== 'group') await state.runtimeConfig.setStorage('backup', 'group', state.runtimeConfig.destination('backup'));
  }
  else if (mode !== undefined) throw new UserInputError('Pilih tujuan backup: folder server atau grup WhatsApp.');
  state.setupNotices.delete('backup');
  applyBotRuntimeState();
  await logger.info('Backup settings changed from Web UI', { mode });
  return backupSettings();
}

function webhookChatName(jid) {
  if (jid.endsWith('@g.us')) return state.groups.get(jid)?.subject || state.chatDirectory.nameFor(jid) || 'grup ini';
  return state.chatDirectory.nameFor(jid) || 'chat ini';
}

function webhookUrlLines(hook) {
  const urls = hook ? state.webhook.urls(hook.token) : [];
  if (!urls.length) return ['(belum ada alamat aktif: Tailscale atau NetBird belum siap)'];
  const label = { tailscale: 'Tailscale', netbird: 'NetBird' };
  return urls.map(({ kind, url }) => `• ${label[kind] || kind}: ${url}`);
}

const WEBHOOK_WEB_HINT = 'Webhook lain (pengirim dan tujuan bebas) diatur di Web UI → Dashboard → Webhook.';

function webhookStatusText() {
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

async function handleWebhookCommand(message, command) {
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

// The Web UI only runs while at least one worker uses the service.
// Web UI service switch. Leaving "important" only stops new recording: the stored log stays and
// recording resumes when the worker is set back to "important". The web server is kept running
// here (never stopped) so the page that made the change does not lose its connection.
async function setWorkerServiceFromWeb(id, name) {
  const worker = state.workerStore.get(Number(id));
  if (!worker || worker.status === 'logged_out') throw new UserInputError('Worker tidak ditemukan.');
  const key = String(name || '').trim().toLowerCase();
  const service = key && key !== 'off' ? findWorkerService(key) : null;
  if (key && key !== 'off' && !service) throw new UserInputError(`Service "${key}" tidak ada.`);
  await state.workerStore.update(worker.id, serviceChanges(service?.name || null));
  await state.important?.web?.start().catch(() => {});
  await logger.info('Worker service changed from Web UI', { workerId: worker.id, service: service?.name || null });
  return { id: worker.id, service: service?.name || null };
}

async function syncImportantWeb() {
  const web = state.important?.web;
  if (!web) return;
  // Jalankan web jika ada worker important/second ATAU fitur AI aktif (halaman /ai butuh server hidup).
  if (importantWorkers().length || stickerWorkers().length || aiChatEnabled()) await web.start().catch(() => {});
  else if (web.running) await web.stop();
}

async function runImportantRetention() {
  for (const worker of importantWorkers()) {
    if (!worker.serviceConfig?.important?.retention7d) continue;
    await state.important.store.purgeOlderThan(worker.id, IMPORTANT_RETENTION_DAYS);
  }
}

// Web UI dashboard buttons (the data itself comes from src/commands/system.js).
async function dashboardAction(action) {
  if (action === 'backup-auth') {
    const result = await runAuthBackup();
    return `Backup auth dibuat: ${result.name} (${formatBytes(result.size)}).`;
  }
  if (action === 'backup-data') {
    const files = await runConfiguredBackup();
    return `Backup data selesai: ${files.join(', ')}.`;
  }
  if (action === 'pause' || action === 'resume') {
    await ownerState.botState.setEnabled(action === 'resume');
    applyBotRuntimeState();
    return action === 'resume' ? 'Bot aktif kembali.' : 'Bot di-pause.';
  }
  throw new UserInputError('Aksi tidak dikenal.');
}

// ---------- Notifications: Web UI + the "second" worker ----------
// Mode per account: the main account in bot-state.json (default: every message), a worker on its
// own record (default: off). Trigger words are shared. See src/notifications.js.
const NOTIFY_MAX_AGE_MS = 5 * 60 * 1000;
const triggerLimiter = new NotifyLimiter(60_000);
// Ids of the messages the second worker sent to the main account: they arrive there as incoming
// messages, and their text contains the trigger word, so they must not trigger again.
const secondSentIds = new Set();
function rememberSecondSent(messageId) {
  secondSentIds.add(messageId);
  if (secondSentIds.size > 500) secondSentIds.delete(secondSentIds.values().next().value);
}

function notifyModeOf(workerId) {
  if (workerId === 'me') return ownerState.botState?.webNotifyMode?.() || 'all';
  const worker = ownerState.workerStore?.get(Number(workerId));
  if (!worker || !recordsChats(worker.service)) return 'off';
  return normalizeNotifyMode(worker.notifyMode, 'off');
}

function notifyTriggers() {
  return ownerState.botState?.notifyTriggers?.() || [];
}

async function notifySettings() {
  const accounts = [{ id: 'me', name: 'Saya (akun utama)', service: null, mode: notifyModeOf('me') }];
  for (const worker of importantWorkers()) {
    accounts.push({ id: worker.id, name: worker.name || worker.phone || `Worker ${worker.id}`, service: worker.service, mode: notifyModeOf(worker.id) });
  }
  const second = secondRuntime();
  return { accounts, triggers: notifyTriggers(), second: second ? { id: second.workerId } : null };
}

async function setNotifySettings({ accounts = null, triggers = null } = {}) {
  if (triggers != null) await ownerState.botState.setNotifyTriggers(triggers);
  for (const [id, value] of Object.entries(accounts || {})) {
    const mode = normalizeNotifyMode(value, '');
    if (!mode) throw new UserInputError('Mode notifikasi tidak dikenal.');
    if (id === 'me') {
      await ownerState.botState.setWebNotifyMode(mode);
      continue;
    }
    const worker = ownerState.workerStore.get(Number(id));
    if (!worker) throw new UserInputError('Worker tidak ditemukan.');
    await ownerState.workerStore.update(worker.id, { notifyMode: mode });
  }
  return notifySettings();
}

function queueIncomingNotify(workerId, event) {
  if (event?.type !== 'notify') return;
  if (notifyModeOf(workerId) === 'off') return;
  for (const message of event.messages || []) {
    handleIncomingNotify(workerId, message)
      .catch((error) => logger.warn('Incoming notify failed', { workerId, error: error?.message }).catch(() => {}));
  }
}

async function handleIncomingNotify(workerId, message) {
  if (!message?.message || message.key?.fromMe) return;
  if (workerId === 'me' && secondSentIds.has(message.key?.id)) return;
  const ts = Number(message.messageTimestamp) * 1000;
  if (ts && Date.now() - ts > NOTIFY_MAX_AGE_MS) return; // offline backlog after a reconnect
  const event = normalizeMessage(message);
  if (!event || event.t !== 'msg') return;
  const mode = notifyModeOf(workerId);
  const triggers = notifyTriggers();
  const { notify, trigger } = shouldNotify(mode, event.text, triggers);
  if (!notify) return;
  const chatName = await notifyChatName(workerId, event.chat, message);
  const senderName = event.pushName || displayPhoneFromJid(event.senderAlt || event.sender) || '';
  const preview = (event.text || KIND_LABELS[event.kind] || 'Pesan').replace(/\s+/g, ' ').trim();
  state.important?.web?.notify?.({
    workerId,
    chat: event.chat,
    chatName,
    sender: event.chat.endsWith('@g.us') ? senderName : '',
    preview: preview.slice(0, 140),
    trigger: trigger || null,
    ts: event.ts
  });
  // A trigger word also goes to WhatsApp, sent by the second worker so the phone rings.
  if (trigger && !isSecondWorkerChat(workerId, event.chat) && triggerLimiter.allow(`${workerId}|${event.chat}`)) {
    const account = workerId === 'me' ? 'akun utama' : `worker #${workerId}`;
    const lines = [
      `🔔 Trigger "${trigger}"`,
      `${chatName}${event.chat.endsWith('@g.us') && senderName ? ` · ${senderName}` : ''} (${account})`,
      '',
      preview.slice(0, 300)
    ];
    await notifyViaSecond(lines.join('\n'));
  }
}

const KIND_LABELS = { image: '📷 Foto', video: '🎥 Video', gif: 'GIF', audio: '🎵 Audio', voice: '🎤 Pesan suara', sticker: 'Stiker', document: '📄 Dokumen', location: '📍 Lokasi', contact: '👤 Kontak', poll: '📊 Polling' };

async function notifyChatName(workerId, jid, message) {
  const stored = await state.important?.store?.chat(workerId, jid).catch(() => null);
  if (stored?.name) return stored.name;
  if (jid.endsWith('@g.us')) return state.groups?.get(jid)?.subject || 'Grup';
  return message.pushName || state.chatDirectory?.nameFor?.(jid) || displayPhoneFromJid(message.key?.remoteJidAlt || jid) || 'Chat';
}

// The main account's chat with a second worker: its messages are our own notifications.
function isSecondWorkerChat(workerId, jid) {
  if (workerId !== 'me') return false;
  const plain = String(jid || '').split('@')[0].split(':')[0];
  for (const worker of ownerState.workerStore?.list() || []) {
    if (worker.service !== 'second') continue;
    const sock = workerRuntimes.get(worker.id)?.scope?.state?.sock;
    const lid = String(sock?.user?.lid || '').split('@')[0].split(':')[0];
    if (plain && (plain === String(worker.phone || '') || plain === lid)) return true;
  }
  return false;
}

// The connected worker with the "second" service (lowest id), if any.
function secondRuntime() {
  const workers = (ownerState.workerStore?.list() || [])
    .filter((worker) => worker.service === 'second' && worker.status !== 'logged_out')
    .sort((a, b) => a.id - b.id);
  for (const worker of workers) {
    const runtime = workerRuntimes.get(worker.id);
    if (runtime?.scope?.state?.connected && runtime.scope.state.sock) return runtime;
  }
  return null;
}

// Sends `text` from the second worker to the main account's own number, so the phone rings.
// Returns false (the caller falls back) when there is no connected second worker or sending fails.
async function notifyViaSecond(text) {
  const runtime = secondRuntime();
  if (!runtime) return false;
  const target = runAsOwner(() => (ownerState.sock ? ownUserJid() : null));
  if (!target || target === 'me') return false;
  try {
    await workerScope.run(runtime.scope, async () => {
      // The id is known before sending: the main account may receive the message before
      // sendMessage returns.
      const messageId = generateMessageIDV2(ownUserJid());
      rememberSecondSent(messageId);
      rememberOwnOutput({ key: { id: messageId } }); // the worker's own echo is not an operator command
      await state.sock.sendMessage(target, { text }, { messageId });
    });
    return true;
  } catch (error) {
    await logger.warn('Second worker notification failed', { workerId: runtime.workerId, error: error?.message });
    return false;
  }
}

// ---------- Web UI composer ----------
// "Delete for me" mode, kept per account: the main account in bot-state.json, a worker on its own
// record (so it follows the worker when ids are renumbered). While on, every message, media or
// sticker sent from the web composer is deleted for me right after it goes out: the chat partner
// still has it, this account's phone does not. The Important log keeps its copy.
function webDeleteForMeEnabled(workerId) {
  if (workerId === 'me') return ownerState.botState?.webDeleteForMe?.() === true;
  return ownerState.workerStore?.get(Number(workerId))?.webDeleteForMe === true;
}

async function setWebDeleteForMe(workerId, enabled) {
  if (workerId === 'me') return ownerState.botState.setWebDeleteForMe(enabled);
  const worker = ownerState.workerStore.get(Number(workerId));
  if (!worker) throw new UserInputError('Worker tidak ditemukan.');
  await ownerState.workerStore.update(worker.id, { webDeleteForMe: Boolean(enabled) });
  return Boolean(enabled);
}

// The archive keeps the message; the Web UI shows it with an orange bubble.
async function markDeletedForMe(workerId, jid, id) {
  const store = ownerState.important?.store;
  if (!store?.append) return;
  try {
    if (await store.isPaused(workerId, jid)) return;
    await store.append(workerId, { t: 'dfm', id, chat: jid, ts: Date.now() });
  } catch (error) {
    await logger.warn('Could not mark a message as deleted for me', { error: error.message });
  }
}

// Runs inside the sending account's scope. Failures are logged and reported, never thrown: the
// message itself was already sent.
async function deleteSentForMe(workerId, jid, sent) {
  const list = (Array.isArray(sent) ? sent : [sent]).filter((item) => item?.key?.id);
  let failed = 0;
  for (const item of list) {
    try {
      const timestamp = Number(item.messageTimestamp) || Math.floor(Date.now() / 1000);
      await state.sock.chatModify({ deleteForMe: { key: { ...item.key, fromMe: true }, timestamp, deleteMedia: false } }, jid);
      await markDeletedForMe(workerId, jid, item.key.id);
    } catch (error) {
      failed += 1;
      await logger.warn('Web delete-for-me failed', { jid, id: item.key.id, error: error.message });
    }
  }
  return failed ? `Terkirim, tapi ${failed} pesan gagal dihapus untuk saya.` : null;
}

// WhatsApp takes a "delete for everyone" for a bit over two days after sending; a later one is
// silently ignored by the receivers, so it is refused here instead of pretending it worked.
const REVOKE_MAX_AGE_MS = 60 * 60 * 60 * 1000;

// Deletes one of the account's own messages for everyone. The archive keeps it, marked deleted.
async function deleteForEveryoneFromWeb(workerId, chatJid, id) {
  const jid = String(chatJid || '');
  if (!/@(s\.whatsapp\.net|g\.us|lid)$/.test(jid)) throw new UserInputError('Chat tidak valid.');
  const runtime = workerId === 'me' ? null : workerRuntimes.get(Number(workerId));
  if (workerId !== 'me' && !runtime) throw new UserInputError('Worker tidak aktif.');
  const event = await findStoredMessage(workerId, jid, String(id || ''));
  if (!event) throw new UserInputError('Pesan tidak ditemukan di arsip.');
  if (!event.fromMe) throw new UserInputError('Hanya pesan dari akun ini yang bisa dihapus untuk semua orang.');
  if (event.deleted) throw new UserInputError('Pesan ini sudah dihapus.');
  if (Date.now() - event.ts > REVOKE_MAX_AGE_MS) throw new UserInputError('Pesan lebih dari 2 hari tidak bisa dihapus untuk semua orang (batas WhatsApp).');
  const revoke = async () => {
    if (!state.sock || !state.connected) throw new UserInputError('Akun ini sedang tidak terhubung ke WhatsApp.');
    await sendBotMessage(jid, { delete: { remoteJid: jid, id: event.id, fromMe: true } });
  };
  await (runtime ? workerScope.run(runtime.scope, revoke) : runAsOwner(revoke));
  const deleted = Date.now();
  await ownerState.important.store.append(workerId, { t: 'del', id: event.id, chat: jid, ts: deleted, sender: 'me', senderAlt: '', fromMe: true, pushName: '' });
  return { ok: true, deleted };
}

// payload: { text, quotedId, upload: { buffer, mimetype, fileName } }. Plain messages are sent from
// the chosen account; a command runs silently (see src/webCompose.js) and only its result is sent.
async function composeFromWeb(workerId, chatJid, { text = '', quotedId = null, upload = null } = {}) {
  const jid = String(chatJid || '');
  if (!/@(s\.whatsapp\.net|g\.us|lid)$/.test(jid)) throw new UserInputError('Chat tidak valid.');
  const body = String(text || '').trim();
  if (!body && !upload?.buffer?.length) throw new UserInputError('Pesan kosong.');
  if (upload?.buffer?.length > WEB_UPLOAD_MAX_BYTES) throw new UserInputError('File terlalu besar (maks 64 MB).');
  const runtime = workerId === 'me' ? null : workerRuntimes.get(Number(workerId));
  if (workerId !== 'me' && !runtime) throw new UserInputError('Worker tidak aktif.');
  const inAccount = (fn) => (runtime ? workerScope.run(runtime.scope, fn) : runAsOwner(fn));

  return inAccount(async () => {
    if (!state.sock || !state.connected) throw new UserInputError('Akun ini sedang tidak terhubung ke WhatsApp.');
    const quotedEvent = quotedId ? await findStoredMessage(workerId, jid, String(quotedId)) : null;
    if (quotedId && !quotedEvent) throw new UserInputError('Pesan yang dibalas tidak ditemukan di arsip.');
    const command = parseCommand(body);
    // During a session that takes bot input (the edited stimpa canvas, QR/video/PDF items, a restore
    // file) a plain message or upload from the web feeds that session instead of going out for real.
    const session = command ? null : activeSessionType(jid);
    const feedsSession = WEB_SESSION_INPUT.has(session);

    if (!command && !feedsSession) {
      const content = upload?.buffer?.length
        ? contentForUpload({ ...upload, caption: body })
        : { text: body };
      const quoted = quotedEvent ? { key: keyFromEvent(quotedEvent, jid, ownUserJid()), message: protoFromEvent(quotedEvent) } : undefined;
      const sent = await state.sock.sendMessage(jid, content, quoted ? { quoted } : {});
      const warning = webDeleteForMeEnabled(workerId) ? await deleteSentForMe(workerId, jid, sent) : null;
      return { ok: true, command: null, sent: sent?.key?.id ? [sent.key.id] : [], log: warning ? [warning] : [], errors: [], deletedForMe: webDeleteForMeEnabled(workerId) && !warning };
    }

    // The replied-to message, with its media served from the archive instead of WhatsApp.
    let quoted = null;
    if (quotedEvent) {
      const mediaRef = quotedEvent.media?.id ? await preloadArchiveMedia(workerId, quotedEvent.media.id) : null;
      if (quotedEvent.media && !mediaRef && !TEXT_RESULT_COMMANDS.has(command?.name)) {
        throw new UserInputError('Media pesan itu tidak tersimpan di arsip, jadi tidak bisa dipakai command dari web.');
      }
      const audioRef = quotedEvent.media?.audioId ? await preloadArchiveMedia(workerId, quotedEvent.media.audioId) : null;
      quoted = { key: keyFromEvent(quotedEvent, jid, ownUserJid()), message: protoFromEvent(quotedEvent, { mediaRef, audioRef }) };
    }
    const uploaded = upload?.buffer?.length ? uploadNode(upload, registerPreloadedMedia(upload.buffer)) : null;
    const syntheticId = newSyntheticId();
    const message = buildSyntheticMessage({ chatJid: jid, text: body, id: syntheticId, quoted, upload: uploaded });
    const ctx = {
      syntheticId,
      heldIds: new Set(),
      textResults: TEXT_RESULT_COMMANDS.has(command?.name),
      quotedTarget: quotedEvent ? { key: keyFromEvent(quotedEvent, jid, ownUserJid()), message: protoFromEvent(quotedEvent) } : null,
      log: [],
      media: [],
      errors: [],
      sent: []
    };
    const event = { type: 'notify', messages: [message], web: true };
    await webContext.run(ctx, () => (runtime ? onWorkerMessageUpsert(runtime, event) : onMessageUpsert(event)));
    return { ok: !ctx.errors.length, command: command?.name || null, session: feedsSession ? session : null, sent: ctx.sent, log: ctx.log, media: ctx.media, errors: ctx.errors };
  });
}

// A sticker from the Web UI sticker library, sent from the account of the open tab. Sending it
// moves it back to the top of the list it came from (`from`), so it is not trimmed away.
async function sendStickerFromWeb(workerId, chatJid, { sticker = '', from = null, quotedId = null } = {}) {
  const jid = String(chatJid || '');
  if (!/@(s\.whatsapp\.net|g\.us|lid)$/.test(jid)) throw new UserInputError('Chat tidak valid.');
  const library = state.important?.stickers;
  const item = library ? await library.readForSend(String(sticker)) : null;
  if (!item) throw new UserInputError('Stiker tidak ditemukan. Mungkin sudah tergeser stiker baru.');
  const runtime = workerId === 'me' ? null : workerRuntimes.get(Number(workerId));
  if (workerId !== 'me' && !runtime) throw new UserInputError('Worker tidak aktif.');
  const inAccount = (fn) => (runtime ? workerScope.run(runtime.scope, fn) : runAsOwner(fn));
  const sent = await inAccount(async () => {
    if (!state.sock || !state.connected) throw new UserInputError('Akun ini sedang tidak terhubung ke WhatsApp.');
    if (item.audio) {
      // Sound stickers go out through the sound-sticker path, which does not quote.
      const audioPath = makeTempPath('web-sticker-audio', '.ogg');
      try {
        await fs.writeFile(audioPath, item.audio);
        return await sendStickerResult(jid, item.buffer, { isAnimated: item.animated, audio: { path: audioPath, seconds: item.audioSeconds || undefined } });
      } finally {
        await cleanupFiles([audioPath]);
      }
    }
    const quotedEvent = quotedId ? await findStoredMessage(workerId, jid, String(quotedId)) : null;
    const quoted = quotedEvent ? { key: keyFromEvent(quotedEvent, jid, ownUserJid()), message: protoFromEvent(quotedEvent) } : undefined;
    return state.sock.sendMessage(jid, { sticker: item.buffer, isAnimated: item.animated || undefined }, quoted ? { quoted } : {});
  }).then(async (result) => {
    if (webDeleteForMeEnabled(workerId)) await inAccount(() => deleteSentForMe(workerId, jid, result));
    return result;
  });
  await library.use(from ?? workerId, item.id).catch(() => {});
  return { ok: true, sent: sent?.key?.id ? [sent.key.id] : [] };
}

const gifSearch = new GifSearch();

// A GIF found in the Web UI search, sent as a sticker or as a GIF from the account of the open tab.
async function sendGifFromWeb(workerId, chatJid, { id = '', as = 'sticker', quotedId = null } = {}, { gifs = gifSearch } = {}) {
  const jid = String(chatJid || '');
  if (!/@(s\.whatsapp\.net|g\.us|lid)$/.test(jid)) throw new UserInputError('Chat tidak valid.');
  const runtime = workerId === 'me' ? null : workerRuntimes.get(Number(workerId));
  if (workerId !== 'me' && !runtime) throw new UserInputError('Worker tidak aktif.');
  const inAccount = (fn) => (runtime ? workerScope.run(runtime.scope, fn) : runAsOwner(fn));
  return inAccount(async () => {
    if (!state.sock || !state.connected) throw new UserInputError('Akun ini sedang tidak terhubung ke WhatsApp.');
    const video = await gifs.video(id);
    if (!video) throw new UserInputError('GIF tidak ditemukan. Cari lagi.');
    let content = { video, mimetype: 'video/mp4', gifPlayback: true };
    if (as === 'sticker') {
      const media = await saveBufferToTemp(video, 'web-gif', '.mp4');
      try {
        content = {
          sticker: await makeSticker(media, { author: DEFAULT_STICKER_AUTHOR, title: DEFAULT_STICKER_TITLE, animated: true, tools: state.tools }),
          isAnimated: true
        };
      } finally {
        await cleanupFiles([media.path]);
      }
    }
    const quotedEvent = quotedId ? await findStoredMessage(workerId, jid, String(quotedId)) : null;
    const quoted = quotedEvent ? { key: keyFromEvent(quotedEvent, jid, ownUserJid()), message: protoFromEvent(quotedEvent) } : undefined;
    const sent = await state.sock.sendMessage(jid, content, quoted ? { quoted } : {});
    if (webDeleteForMeEnabled(workerId)) await deleteSentForMe(workerId, jid, sent);
    return { ok: true, sent: sent?.key?.id ? [sent.key.id] : [] };
  });
}

async function findStoredMessage(workerId, jid, id) {
  const store = state.important?.store;
  if (!store) return null;
  const [found] = await store.messages(workerId, jid, { matches: (message) => message.id === id, limit: 1 });
  return found || null;
}

async function preloadArchiveMedia(workerId, mediaId) {
  const buffer = await state.important?.store.readMedia(workerId, mediaId).catch(() => null);
  return buffer ? registerPreloadedMedia(buffer) : null;
}

function recordImportant(runtime, event) {
  const worker = state.workerStore?.get(runtime.workerId);
  if (!recordsChats(worker?.service) || !state.important) return;
  state.important.recorder.record(worker.id, runtime.connection?.sock, event);
}

function rememberImportantContacts(runtime, contacts) {
  if (!recordsChats(state.workerStore?.get(runtime.workerId)?.service) || !state.important) return;
  state.important.recorder.rememberContacts(runtime.workerId, contacts).catch(() => {});
}

// Links per VPN: Tailscale name, NetBird name, then the raw IPs as a fallback.
function importantUrls() {
  const hosts = state.important?.web?.hosts || [];
  const port = IMPORTANT_PORT;
  const urls = [];
  const tailscale = hosts.find((host) => host.kind === 'tailscale');
  const netbird = hosts.find((host) => host.kind === 'netbird');
  if (tailscale || !hosts.length) urls.push(`Tailscale: http://${TAILSCALE_HOSTNAME}:${port}`);
  if (netbird?.name) urls.push(`NetBird: http://${netbird.name}:${port}`);
  for (const host of hosts) urls.push(`${host.kind === 'netbird' ? 'NetBird' : host.kind === 'tailscale' ? 'Tailscale' : 'IP'} IP: http://${host.ip}:${port}`);
  return urls;
}

async function handleWorkerKeyCommand(jid, args) {
  const auth = state.important?.auth;
  if (!auth) throw new UserInputError('Web UI important belum siap. Coba lagi sebentar.');
  const action = (args[0] || '').toLowerCase();
  if (action && action !== 'reset') throw new UserInputError(`Format: ${cmd(',worker key')} atau ${cmd(',worker key reset')}`);
  const status = state.important.web.running
    ? '🟢 Web UI aktif (khusus Tailscale/NetBird)'
    : (importantWorkers().length || stickerWorkers().length ? '🟡 Web UI menunggu IP Tailscale/NetBird' : '⚪ Web UI mati: belum ada worker dengan service important');
  const links = importantUrls().map((url) => `• ${url}`);
  if (!action && auth.hasKey()) {
    await sendText(jid, card({
      icon: ICON.key,
      title: 'Key Web UI sudah ada',
      lines: ['Demi keamanan, key hanya ditampilkan sekali saat dibuat.', '', status, ...links],
      hint: `Lupa key? Ketik ${cmd(',worker key reset')}`
    }));
    return;
  }
  const key = await auth.createKey();
  state.important.web.dropSessions();
  await sendText(jid, card({
    icon: ICON.key,
    title: action === 'reset' ? 'Key baru dibuat' : 'Key Web UI',
    lines: [`${cmd(key)}`, '', status, ...links, action === 'reset' ? '\nSemua login lama sudah dikeluarkan.' : null],
    hint: 'Simpan baik-baik. Hapus pesan ini setelah dicatat.'
  }));
}

function currentWorker() {
  const scope = workerScope.getStore();
  return scope ? ownerState.workerStore.get(scope.workerId) : null;
}

async function sendCintaReply(jid, worker) {
  const { entries } = cintaConfig(worker);
  if (!entries.length) {
    await sendBotMessage(jid, { text: DEFAULT_CINTA_CAPTION }, { plain: true });
    return;
  }
  const plainSender = { sendMessage: (target, content, options) => sendBotMessage(target, content, { ...options, plain: true }) };
  await sendRecordedEntries(plainSender, jid, absoluteEntries(entries, state.workerStore.dataDir(worker)));
}

async function describeCintaCustomer(jid, altJid, name = '') {
  let phoneJid = [jid, altJid].find((item) => item?.endsWith('@s.whatsapp.net')) || null;
  if (!phoneJid && jid.endsWith('@lid')) {
    try {
      phoneJid = (await state.sock?.signalRepository?.lidMapping?.getPNForLID(jid)) || null;
    } catch {
      phoneJid = null;
    }
  }
  return {
    key: jidNormalizedUser(phoneJid || jid),
    phone: phoneJid ? displayPhoneFromJid(phoneJid) : null,
    name: name || state.chatDirectory.nameFor(jid)
  };
}

function reserveCintaReply(runtime, customerKey) {
  const numberKey = `cinta:${customerKey}`;
  const workerHasRoom = runtime.limiter.hasRoom(WORKER_REPLY_KEY, WORKER_REPLY_LIMIT, CINTA_REPLY_WINDOW_MS);
  const numberHasRoom = runtime.limiter.hasRoom(numberKey, CINTA_REPLY_LIMIT, CINTA_REPLY_WINDOW_MS);
  if (!workerHasRoom || !numberHasRoom) return false;
  runtime.limiter.allow(WORKER_REPLY_KEY, WORKER_REPLY_LIMIT, CINTA_REPLY_WINDOW_MS);
  runtime.limiter.allow(numberKey, CINTA_REPLY_LIMIT, CINTA_REPLY_WINDOW_MS);
  return true;
}

async function recordCintaUse(worker, customer, via, replied) {
  const logFile = path.join(state.workerStore.dataDir(worker), 'cinta-log.json');
  await cintaLogFor(logFile).record({ ...customer, via, replied });
}

async function countCintaReply(worker) {
  await state.workerStore.update(worker.id, {
    stats: { ...worker.stats, cintaReplies: (worker.stats?.cintaReplies || 0) + 1 },
    lastSeenAt: new Date().toISOString()
  });
}

function isPrivateChatJid(jid) {
  return Boolean(jid) && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'));
}

async function maybeReplyWorkerService(runtime, worker, message, text) {
  if (worker.service !== 'cinta') return;
  const jid = message.key.remoteJid;
  if (!isPrivateChatJid(jid)) return;
  if (Date.now() - timestampMs(message) > CINTA_MAX_MESSAGE_AGE_MS) return;
  const config = cintaConfig(worker);
  if (!matchCintaTrigger(text, config.triggers)) return;
  const customer = await describeCintaCustomer(jid, message.key.remoteJidAlt, message.pushName);
  const canReply = reserveCintaReply(runtime, customer.key);
  await recordCintaUse(worker, customer, 'teks', canReply);
  if (!canReply) return;

  if (config.reactionEmoji) await sendBotMessage(jid, { react: { text: config.reactionEmoji, key: message.key } });
  await state.sock.readMessages([message.key]).catch(() => {});
  await showWorkerTyping(jid, CINTA_DELAY_MS);
  await sendCintaReply(jid, worker);
  await countCintaReply(worker);
}

// The worker reacts to any message with a trigger emoji (for example chopsticks), so the automatic reply is sent to that chat.
async function maybeReplyCintaReaction(runtime, update) {
  const worker = state.workerStore.get(runtime.workerId);
  if (worker?.service !== 'cinta') return false;
  const config = cintaConfig(worker);
  if (!matchReactionTrigger(update.reaction?.text, config.reactionTriggers)) return false;
  if (isIgnoredOwnOutput({ key: update.reaction.key })) return true;
  const jid = update.key?.remoteJid;
  if (!isPrivateChatJid(jid)) return true;

  runtime.handledReactions ??= new Set();
  const reactionId = update.reaction.key?.id;
  if (reactionId) {
    if (runtime.handledReactions.has(reactionId)) return true;
    runtime.handledReactions.add(reactionId);
    setTimeout(() => runtime.handledReactions.delete(reactionId), 10 * 60 * 1000).unref?.();
  }

  const customer = await describeCintaCustomer(jid, update.key.remoteJidAlt);
  const canReply = reserveCintaReply(runtime, customer.key);
  await recordCintaUse(worker, customer, 'reaksi', canReply);
  if (!canReply) return true;
  await showWorkerTyping(jid, CINTA_DELAY_MS);
  await sendCintaReply(jid, worker);
  await countCintaReply(worker);
  return true;
}

function formatCintaConfig(worker) {
  const config = cintaConfig(worker);
  return [
    '*Pengaturan service cinta*',
    `Trigger: ${config.triggers.map((trigger) => `"${trigger}"`).join(', ')}`,
    `Emoji reaksi bot: ${config.reactionEmoji || 'tidak ada'}`,
    `Emoji pemicu (reaksi worker): ${config.reactionTriggers.length ? config.reactionTriggers.join(',') : 'nonaktif'}`,
    `Pesan otomatis: ${config.entries.length ? `${config.entries.length} item rekaman` : 'bawaan (teks Tako-Wae)'}`,
    '',
    ',cinta rekam pesan otomatis baru',
    ',cinta trigger <teks> (satu trigger per baris)',
    ',cinta emoji <emoji|->',
    ',cinta emojitrigger <emoji,emoji|->',
    ',cinta log',
    ',cinta test',
    ',cinta reset'
  ].join('\n');
}

async function updateCintaConfig(worker, changes) {
  const current = worker.serviceConfig?.cinta || {};
  const serviceConfig = { ...worker.serviceConfig, cinta: { ...current, ...changes } };
  return state.workerStore.update(worker.id, { serviceConfig });
}

async function handleCintaCommand(worker, jid, command, actorJid) {
  const action = (command.args[0] || '').toLowerCase();
  if (!action) {
    await startCintaRecording(jid, actorJid);
  } else if (action === 'info') {
    await sendText(jid, formatCintaConfig(worker));
  } else if (action === 'trigger') {
    const triggers = parseCintaTriggers(command.rawArgs.replace(/^\S+/, ''));
    await updateCintaConfig(worker, { triggers });
    await sendText(jid, botText(`Trigger tersimpan: ${triggers.map((trigger) => `"${trigger}"`).join(', ')}`));
  } else if (action === 'emoji') {
    const reactionEmoji = parseReactionEmoji(command.args[1]);
    await updateCintaConfig(worker, { reactionEmoji });
    await sendText(jid, reactionEmoji ? `Emoji reaksi diganti menjadi ${reactionEmoji}.` : 'Reaksi emoji dimatikan.');
  } else if (action === 'emojitrigger') {
    await handleCintaEmojiTrigger(worker, jid, command);
  } else if (action === 'log') {
    const logFile = path.join(state.workerStore.dataDir(worker), 'cinta-log.json');
    await sendText(jid, formatCintaLog(await cintaLogFor(logFile).snapshot()));
  } else if (action === 'test') {
    await sendCintaReply(jid, worker);
  } else if (action === 'reset') {
    await resetCintaConfig(worker, jid, actorJid);
  } else {
    throw new UserInputError(HELP_DETAILS.cinta.join('\n'));
  }
}

async function handleCintaEmojiTrigger(worker, jid, command) {
  const input = command.rawArgs.replace(/^\S+/, '').trim();
  if (!input) {
    const current = cintaConfig(worker).reactionTriggers;
    await sendText(jid, botText(`Emoji pemicu: ${current.length ? current.join(',') : 'nonaktif'}\nUbah: ,cinta emojitrigger <emoji,emoji> atau - untuk mematikan.`));
    return;
  }
  const reactionTriggers = parseReactionTriggers(input);
  await updateCintaConfig(worker, { reactionTriggers });
  await sendText(jid, reactionTriggers.length
    ? `Emoji pemicu tersimpan: ${reactionTriggers.join(',')}. Reaksi worker dengan emoji ini ke pesan di chat pribadi akan mengirim pesan otomatis.`
    : 'Emoji pemicu dimatikan.');
}

async function startCintaRecording(jid, actorJid) {
  assertNoActiveSession(jid);
  await state.cintaRecorder.start(jid, actorJid);
  const sent = await sendText(jid, botText('Mulai rekam pesan otomatis cinta. Kirim teks, gambar, atau media lain lalu ,end atau ✅ untuk simpan, ,cancel atau ❌ untuk batal. Rekaman baru menggantikan pesan otomatis lama.'));
  registerSessionPrompt(sent.key, jid, actorJid);
}

async function finishCintaByJid(jid, actorJid) {
  if (!state.cintaRecorder?.has(jid)) return false;
  const worker = currentWorker();
  const dataDir = state.workerStore.dataDir(worker);
  const previousEntries = cintaConfig(worker).entries;
  const entries = await state.cintaRecorder.finish(jid, actorJid, path.join(dataDir, 'cinta', `reply-${Date.now()}`));
  if (!entries) return false;
  await updateCintaConfig(worker, { entries: relativeEntries(entries, dataDir) });
  await removeStoredMedia(previousEntries, dataDir);
  await sendText(jid, botText(`Pesan otomatis cinta tersimpan (${entries.length} item). Ketik ,cinta test untuk mencoba.`));
  return true;
}

async function resetCintaConfig(worker, jid, actorJid) {
  const dataDir = state.workerStore.dataDir(worker);
  await requestConfirmation(jid, actorJid, {
    title: 'Reset pengaturan cinta',
    description: 'Trigger, emoji reaksi, dan pesan otomatis kembali ke bawaan.',
    execute: async () => {
      await removeStoredMedia(cintaConfig(worker).entries, dataDir);
      await state.workerStore.update(worker.id, { serviceConfig: { ...worker.serviceConfig, cinta: {} } });
      await sendText(jid, botText('Pengaturan cinta dikembalikan ke bawaan.'));
    }
  });
}

async function maybeLogSystemdTip() {
  if (process.platform !== 'linux' || process.env.INVOCATION_ID) return;
  const hasSystemctl = await fileExists('/bin/systemctl') || await fileExists('/usr/bin/systemctl');
  if (!hasSystemctl) return;
  const serviceName = UPDATE_SYSTEMD_SERVICE.endsWith('.service') ? UPDATE_SYSTEMD_SERVICE : `${UPDATE_SYSTEMD_SERVICE}.service`;
  const systemService = path.join('/etc/systemd/system', serviceName);
  const userService = path.join(os.homedir(), '.config', 'systemd', 'user', serviceName);
  if (await fileExists(systemService) || await fileExists(userService)) return;
  const tip = 'Tip: run npm run service:install agar bot auto-start setelah reboot/crash.';
  console.log(tip);
  await logger.info(tip);
}

async function main() {
  await ensureRuntimeDirs();
  await cleanupStartupTemp();
  await cleanupOldLogs();
  await maybeLogSystemdTip();
  state.commandAccess = new CommandAccessStore();
  await state.commandAccess.load();
  await aiChat.load();
  await ollamaChat.load();
  // Jadwal jam aktif otomatis: cek tiap menit, flip mode AI sesuai rentang.
  setInterval(() => aiChat.applySchedule(), 60_000).unref();
  state.botState = new BotStateStore();
  await state.botState.load();
  state.runtimeConfig = new RuntimeConfigStore();
  await state.runtimeConfig.load();
  state.changedMessages = new ChangedMessageStore();
  await state.changedMessages.load();
  state.statusSave = new StatusSaveStore();
  await state.statusSave.load();
  state.statusInbox = await new StatusInbox(path.join(ROOT_DIR, 'data', 'status-inbox.json')).load();
  try { state.contactNames = new Map(Object.entries(JSON.parse(await fs.readFile(path.join(ROOT_DIR, 'data', 'contact-names.json'), 'utf8')))); } catch (error) {
    if (error.code !== 'ENOENT') await logger.warn('contact-names.json unreadable; starting empty', { error: error.message });
  }
  for (const [jid, name] of state.contactNames) state.chatDirectory.remember(jid, name);
  state.errorReporter = new ErrorReporter(path.join(ROOT_DIR, 'data', 'error-outbox.json'));
  await state.errorReporter.load();
  setErrorSink((message, meta) => state.errorReporter.report(message, meta));
  state.errorReporter.send = async (text) => {
    if (!state.connected) throw new Error('WhatsApp disconnected');
    let jid; try { jid = destinationJid('errors'); } catch { await notifyMissingSetup('errors'); throw new Error('Error destination unavailable'); }
    await sendText(jid, text);
  };
  setInterval(() => state.errorReporter.flush().catch(() => {}), 30000).unref();
  for (const feature of STORAGE_FEATURES) {
    const target = state.runtimeConfig.storageTarget(feature);
    if (target.mode === 'local') {
      try { await prepareLocalPath(target.path); } catch (error) { await logger.error('Local storage unavailable', { feature, error: error.message }); }
    }
  }
  setInterval(() => expireListeningSessions().catch((error) => handleFailure(error)), 30000).unref();
  setInterval(() => state.statusInbox.serial(() => state.statusInbox.save()).catch((error) => handleFailure(error)), 60000).unref();
  try { state.reactionActions.prompts = new Set(JSON.parse(await fs.readFile(path.join(ROOT_DIR, 'data', 'prompt-keys.json'), 'utf8'))); } catch (error) {
    if (error.code !== 'ENOENT') await logger.warn('prompt-keys.json unreadable; starting empty', { error: error.message });
  }
  state.tools = await detectTools();
  await state.soundStickerCache.load();
  state.workerStore = await new WorkerStore().load();
  await setupImportant();
  await setupWebhook();
  state.pdfSessions = new PdfSessions(state.tools);
  state.toVideoSessions = new ToVideoSessions(state.tools);
  state.stimpaSessions = new StimpaSessions();
  state.qrSessions = new QrSessions();
  state.restoreSessions = new RestoreSessions();
  state.saveRecorder = new SaveRecorder();
  state.taskRecorder = new TaskRecorder();
  state.anticall = new AnticallStore();
  await state.anticall.load();
  state.typing = new TypingController({ logger });
  await state.typing.load();
  state.backupScheduler = new DailyBackupScheduler(
    logger,
    async () => {
      // Session archives go to local disk only, so they run even if the WhatsApp backup fails.
      const authTask = runAuthBackup().catch((error) => handleFailure(error));
      try { return await runConfiguredBackup(); } catch (error) { await handleFailure(error); throw error; } finally { await authTask; }
    },
    {
      shouldRun: () => state.connected && state.runtimeConfig.isBackupAutoDaily(),
      dailyTimeWib: () => state.runtimeConfig.dailyBackupTimeWib()
    }
  );
  if (isBotEnabled()) state.backupScheduler.start();
  await logger.info('Detected tools', state.tools);
  console.log('Tool check:', {
    ffmpeg: Boolean(state.tools.ffmpeg),
    ffprobe: Boolean(state.tools.ffprobe),
    office: Boolean(state.tools.office),
    pdftoppm: Boolean(state.tools.pdftoppm),
    magick: Boolean(state.tools.magick),
    ytdlp: Boolean(state.tools.ytdlp)
  });
  await connect();
  await startAllWorkers();
  setInterval(() => runWorkerHousekeeping().catch((error) => handleFailure(error)), 30000).unref();
  // Media jobs clean up after themselves; this only catches leftovers of crashed or killed jobs.
  const pruneTemp = () => pruneOldEntries(TEMP_DIR, 6 * 60 * 60 * 1000).catch(() => 0);
  pruneTemp();
  setInterval(pruneTemp, 60 * 60 * 1000).unref();
}

let shuttingDown = false;

// One orderly stop for every signal: stop timers, flush buffered stores, close every WhatsApp
// socket and HTTP server, then exit. A second signal (or a hang past 10 s) exits at once.
async function shutdown(reason, code = 0) {
  if (shuttingDown) process.exit(code);
  shuttingDown = true;
  setTimeout(() => process.exit(code), 10_000).unref();
  await logger.info(`${reason} received`).catch(() => {});
  const quietly = (task) => Promise.resolve().then(task).catch(() => {});
  ownerState.scheduler?.stop();
  ownerState.reminderScheduler?.stop();
  ownerState.backupScheduler?.stop();
  ownerState.typing?.detach();
  await Promise.all([
    quietly(() => ownerState.important?.store.flush()),
    quietly(() => ownerState.changedMessages?.flush()),
    quietly(() => ownerState.statusInbox?.save()),
    quietly(() => ownerState.errorReporter?.queue)
  ]);
  await Promise.all([
    quietly(() => ownerState.important?.web?.stop()),
    quietly(() => ownerState.webhook?.stop())
  ]);
  for (const runtime of workerRuntimes.values()) quietly(() => runtime.connection?.stop());
  quietly(() => ownerState.sock?.end?.(undefined));
  process.exit(code);
}

process.on('SIGINT', () => { shutdown('SIGINT'); });
process.on('SIGTERM', () => { shutdown('SIGTERM'); });

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled rejection', { error: reason?.message || String(reason) });
});

process.on('uncaughtException', (error) => {
  console.error(error);
  logger.error('Uncaught exception', { error: error?.message || String(error), stack: error?.stack })
    .finally(() => shutdown('uncaughtException', 1));
});

export { collectDashboardStatus, backupSettings, setBackupSettings, deleteForEveryoneFromWeb, deliverWebhookMessage, webhookAdmin, composeFromWeb, sendStickerFromWeb, sendGifFromWeb, state, workerRuntimes, workerScope, createWorkerScope, onWorkerMessageUpsert, onWorkerReactions, onGameMessagesArrived, onMessageUpsert, onMessagesReaction, onMessagesUpdate, handleSetup, handleFailure, storageTarget, archiveStatus, handleStatusBrowse, resolveErrorGroup, runConfiguredBackup, expireListeningSessions, rememberContacts };

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch(async (error) => {
  await logger.error('Fatal startup error', { error: error.message });
  console.error(error);
  process.exit(1);
});
