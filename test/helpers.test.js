import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import webp from 'node-webpmux';
import { addNamedItem, assertUniqueTitle, deleteNamedItem, readCollection } from '../src/namedStore.js';
import { defaultPdfBaseName, parsePdfSizeLimit, parsePdfStartArgs, PdfSessions, parsePdfOrderText } from '../src/pdf.js';
import { parseDurationMs } from '../src/reminders.js';
import { normalizeMac } from '../src/wol.js';
import { parseTaskArgs, parseTaskRecordingArgs } from '../src/tasks.js';
import { extractZipBuffer, zipDirectory } from '../src/zip.js';
import { PendingConfirmStore } from '../src/confirm.js';
import { extractQuotedViewOnceMessage } from '../src/media.js';
import { CommandAccessStore, parseAllowArgs } from '../src/commandAccess.js';
import { ReactionActionStore, reactionIntent } from '../src/reactionActions.js';
import { normalizePhoneNumber, normalizePhoneToJid } from '../src/phone.js';
import { handleLinkCommand, handleNoteCommand } from '../src/notes.js';
import { getMessageText } from '../src/text.js';
import { recordMessageEntry } from '../src/recordedMessages.js';
import {
  isAnimatedMedia,
  makeSmemeSticker,
  makeSticker,
  parseSmemeArgs,
  parseStickerArgs,
  parseStickerMeta,
  reverseSticker,
  splitSmemeTextRuns,
  detectBlackBars,
  parseCropDetect,
} from '../src/sticker.js';
import { detectTools, runTool } from '../src/tools.js';
import { AnticallStore, formatAnticallStatus } from '../src/anticall.js';
import { RuntimeConfigStore } from '../src/runtimeConfig.js';
import { ChangedMessageStore, messageIndexKey } from '../src/changedMessages.js';
import { StatusSaveStore } from '../src/statusSave.js';
import { formatServices, listOpenServices, parseSsOutput } from '../src/services.js';
import { deleteSaved, SaveRecorder, parseSaveUpdate, sendRecentSaved } from '../src/saved.js';
import {
  QrSessions,
  makeQrCode,
  parseQrArgs,
  qrForegroundForBackground,
  qrIconSupport
} from '../src/qr.js';

test('services parser classifies open web, SSH, and Samba ports', async () => {
  const sockets = parseSsOutput([
    'tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:*',
    'tcp LISTEN 0 128 192.168.1.108:8765 0.0.0.0:*',
    'tcp LISTEN 0 50 0.0.0.0:445 0.0.0.0:*',
    'udp UNCONN 0 0 0.0.0.0:41641 0.0.0.0:*'
  ].join('\n'));
  assert.deepEqual(sockets.map(({ protocol, port }) => [protocol, port]), [
    ['TCP', 22], ['TCP', 8765], ['TCP', 445], ['UDP', 41641]
  ]);
  const result = await listOpenServices({
    hostname: 'minipc.nyala-duck.ts.net',
    runner: async () => ({ stdout: 'tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:*\n' })
  });
  assert.equal(result.sockets[0].service, 'SSH');
  assert.match(result.sockets[0].access.join(' '), /ssh:\/\/minipc\.nyala-duck\.ts\.net:22/);
});

test('QR args support direct/session modes, styles, named colors, and hex backgrounds', () => {
  assert.deepEqual(parseQrArgs(''), {
    style: 'square',
    background: '#ffffff',
    text: ''
  });
  assert.deepEqual(parseQrArgs('style=dot bg=blue halo dunia'), {
    style: 'dot',
    background: '#0000ff',
    text: 'halo dunia'
  });
  assert.deepEqual(parseQrArgs('bg=#Aa22Ff style=rounded pesan style=dot'), {
    style: 'rounded',
    background: '#aa22ff',
    text: 'pesan style=dot'
  });
  assert.throws(() => parseQrArgs('style=diamond pesan'), /square, dot, rounded/);
  assert.throws(() => parseQrArgs('bg=cyan pesan'), /Background QR/);
  assert.throws(() => parseQrArgs('style=dot style=square pesan'), /satu kali/);
});

test('QR foreground automatically maximizes contrast', () => {
  assert.equal(qrForegroundForBackground('white'), '#000000');
  assert.equal(qrForegroundForBackground('yellow'), '#000000');
  assert.equal(qrForegroundForBackground('black'), '#ffffff');
  assert.equal(qrForegroundForBackground('blue'), '#ffffff');
});

test('QR renderer creates 1024px PNG variants and a centered image icon', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'qr-render-test-'));
  const iconPath = path.join(work, 'icon.png');
  try {
    await sharp({ create: { width: 40, height: 24, channels: 3, background: '#ff00ff' } })
      .png()
      .toFile(iconPath);
    const square = await makeQrCode('IrOBot QR test', { style: 'square', background: 'white' });
    const dot = await makeQrCode('IrOBot QR test', { style: 'dot', background: 'blue' });
    const roundedWithIcon = await makeQrCode('IrOBot QR test', {
      style: 'rounded',
      background: '#ffaa00',
      iconMedia: { path: iconPath, type: 'imageMessage', mimetype: 'image/png' }
    });
    for (const output of [square, dot, roundedWithIcon]) {
      const metadata = await sharp(output).metadata();
      assert.equal(metadata.format, 'png');
      assert.equal(metadata.width, 1024);
      assert.equal(metadata.height, 1024);
    }
    assert.notDeepEqual(square, dot);
    assert.notDeepEqual(square, roundedWithIcon);
    await assert.rejects(() => makeQrCode('x'.repeat(20_000)), /terlalu panjang/i);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('QR renderer extracts the first frame from WhatsApp GIF playback video', async () => {
  const tools = await detectTools();
  if (!tools.ffmpeg) return;
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'qr-video-icon-test-'));
  const videoPath = path.join(work, 'gif-playback.mp4');
  try {
    await runTool(tools.ffmpeg, [
      '-y',
      '-f', 'lavfi',
      '-i', 'color=c=red:s=64x64:d=0.2',
      '-pix_fmt', 'yuv420p',
      videoPath
    ]);
    const output = await makeQrCode('QR dengan GIF', {
      iconMedia: { path: videoPath, type: 'videoMessage', mimetype: 'video/mp4' },
      tools
    });
    const metadata = await sharp(output).metadata();
    assert.equal(metadata.format, 'png');
    assert.equal(metadata.width, 1024);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('QR icon support accepts images and WhatsApp GIF playback but rejects regular video', () => {
  const wrap = (node) => ({ key: { remoteJid: 'chat@test' }, message: node });
  assert.equal(qrIconSupport(wrap({ imageMessage: { mimetype: 'image/jpeg' } })).supported, true);
  assert.equal(qrIconSupport(wrap({ videoMessage: { mimetype: 'video/mp4', gifPlayback: true } })).supported, true);
  assert.equal(qrIconSupport(wrap({ videoMessage: { mimetype: 'video/mp4' } })).supported, false);
  assert.equal(qrIconSupport(wrap({ conversation: 'teks' })).hasMedia, false);
});

test('QR sessions enforce actor ownership and clean temporary icons on cancel', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const iconPath = path.join(tempRoot, `qr-session-${Date.now()}.png`);
  await fs.writeFile(iconPath, Buffer.from('temporary'));
  const sessions = new QrSessions({ timeoutMs: 60_000 });
  const session = sessions.start('chat@test', {
    actorJid: 'actor-a@test',
    style: 'dot',
    background: 'red'
  });
  session.items.push({ text: 'satu', iconMedia: { path: iconPath } });
  assert.equal(sessions.isActor('chat@test', 'actor-a@test'), true);
  assert.equal(sessions.isActor('chat@test', 'actor-b@test'), false);
  assert.equal(await sessions.cancel('chat@test', 'actor-b@test'), false);
  assert.equal(await sessions.cancel('chat@test', 'actor-a@test'), true);
  await assert.rejects(() => fs.access(iconPath));
});

test('parseDurationMs supports compact countdown formats', () => {
  assert.equal(parseDurationMs('10s'), 10_000);
  assert.equal(parseDurationMs('5m'), 5 * 60_000);
  assert.equal(parseDurationMs('2h'), 2 * 60 * 60_000);
  assert.equal(parseDurationMs('1d'), 24 * 60 * 60_000);
  assert.equal(parseDurationMs('1h30m'), 90 * 60_000);
  assert.throws(() => parseDurationMs('soon'), /Format durasi/);
});

test('normalizeMac accepts common MAC separators', () => {
  assert.equal(normalizeMac('aa:bb:cc:dd:ee:ff'), 'AA:BB:CC:DD:EE:FF');
  assert.equal(normalizeMac('aa-bb-cc-dd-ee-ff'), 'AA:BB:CC:DD:EE:FF');
  assert.equal(normalizeMac('aabb.ccdd.eeff'), 'AA:BB:CC:DD:EE:FF');
  assert.throws(() => normalizeMac('aa:bb'), /MAC address/);
});

test('normalizePhoneNumber accepts Indonesian public formats', () => {
  assert.equal(normalizePhoneNumber('08123431212'), '628123431212');
  assert.equal(normalizePhoneNumber('+62 123-1234-1234'), '6212312341234');
  assert.equal(normalizePhoneToJid('+6212312341234'), '6212312341234@s.whatsapp.net');
  assert.equal(normalizePhoneToJid('+62 123-1234-1234-1234'), '62123123412341234@s.whatsapp.net');
  assert.equal(normalizePhoneToJid('+62123123412341234'), '62123123412341234@s.whatsapp.net');
});

test('assertUniqueTitle rejects case-insensitive duplicates', () => {
  const store = { items: [{ id: 1, title: 'Laporan' }] };
  assert.throws(() => assertUniqueTitle(store, 'laporan'), /sudah ada/);
  assert.doesNotThrow(() => assertUniqueTitle(store, 'Laporan Baru'));
  assert.doesNotThrow(() => assertUniqueTitle(store, 'laporan', 1));
});

test('deleteNamedItem renumbers remaining items', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const file = path.join(tempRoot, `named-${Date.now()}.json`);
  try {
    await addNamedItem(file, 'Satu', { text: '1' });
    await addNamedItem(file, 'Dua', { text: '2' });
    await addNamedItem(file, 'Tiga', { text: '3' });
    await deleteNamedItem(file, '2', 'Item');
    const store = await readCollection(file);
    assert.deepEqual(store.items.map((item) => [item.id, item.title]), [[1, 'Satu'], [2, 'Tiga']]);
    assert.equal(store.nextId, 3);
  } finally {
    await fs.rm(file, { force: true });
  }
});

test('PdfSessions rejects duplicate explicit order', () => {
  const sessions = new PdfSessions({});
  const session = sessions.start('jid@test', 'laporan');
  sessions.pushMedia(session, { path: 'a.jpg', mimetype: 'image/jpeg', fileName: 'a.jpg' }, 1);
  assert.throws(() => {
    sessions.pushMedia(session, { path: 'b.jpg', mimetype: 'image/jpeg', fileName: 'b.jpg' }, 1);
  }, /Urutan PDF #1/);
  assert.equal(parsePdfOrderText('2'), 2);
  assert.equal(parsePdfOrderText('bebas'), null);
  sessions.end('jid@test');
});

test('PDF start args support WIB default name, size limit, and unsupported skips', () => {
  assert.equal(defaultPdfBaseName(new Date('2026-05-23T04:57:00.000Z')), '23_5_2026_115700_IrOBot');
  assert.equal(parsePdfSizeLimit('1mb'), 1024 * 1024);
  assert.deepEqual(parsePdfStartArgs('Ini adalah nama pdf,1MB'), {
    fileName: 'Ini adalah nama pdf',
    maxSizeBytes: 1024 * 1024,
    split: false
  });
  assert.deepEqual(parsePdfStartArgs('tugas max 1MB'), {
    fileName: 'tugas',
    maxSizeBytes: 1024 * 1024,
    split: false
  });
  assert.deepEqual(parsePdfStartArgs('split scan max 1MB'), {
    fileName: 'scan',
    maxSizeBytes: 1024 * 1024,
    split: true
  });
  assert.deepEqual(parsePdfStartArgs('split'), { fileName: '', maxSizeBytes: null, split: true });

  const sessions = new PdfSessions({});
  const session = sessions.start('jid@test', '');
  const skipped = sessions.pushMedia(session, {
    path: 'voice.mp3',
    mimetype: 'audio/mpeg',
    fileName: 'voice.mp3',
    type: 'audioMessage'
  });
  assert.equal(skipped.skipped, true);
  assert.match(skipped.reason, /audio/);
  assert.equal(session.files.length, 0);
  sessions.end('jid@test');
});

test('parseTaskArgs supports explicit task actions and legacy schedule syntax', () => {
  assert.deepEqual(parseTaskArgs(['add', 'backup server', 'at', '23:00']), {
    loop: false,
    count: 1,
    text: 'backup server',
    hour: 23,
    minute: 0,
    second: 0,
    dateToken: null
  });
  assert.deepEqual(parseTaskArgs(['loop', 'cek koneksi', 'at', '08:05']), {
    loop: true,
    count: null,
    text: 'cek koneksi',
    hour: 8,
    minute: 5,
    second: 0,
    dateToken: null
  });
  assert.deepEqual(parseTaskArgs(['repeat', '3', 'ingatkan minum', 'at', '21:00', '12/12/2026']), {
    loop: false,
    count: 3,
    text: 'ingatkan minum',
    hour: 21,
    minute: 0,
    second: 0,
    dateToken: '12/12/2026'
  });
  assert.equal(parseTaskArgs(['2', 'legacy', '22', '30']).text, 'legacy');
  assert.throws(() => parseTaskArgs(['add', 'tanpa', 'jam']), /Format task/);
});

test('parseTaskRecordingArgs accepts a target number, contact, or group name', () => {
  assert.deepEqual(parseTaskRecordingArgs(['record', '08123431212', 'at', '20:30']), {
    loop: false,
    count: 1,
    targetInput: '08123431212',
    hour: 20,
    minute: 30,
    second: 0,
    dateToken: null
  });
  assert.deepEqual(parseTaskRecordingArgs(['record', 'loop', 'Tim', 'Produksi', 'at', '08:00', '12/12/2026']), {
    loop: true,
    count: null,
    targetInput: 'Tim Produksi',
    hour: 8,
    minute: 0,
    second: 0,
    dateToken: '12/12/2026'
  });
  assert.throws(() => parseTaskRecordingArgs(['record', '08123431212', 'besok']), /Format rekam task/);
});

test('PdfSessions split mode builds one PDF per media item', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'pdf-split-test-'));
  const first = path.join(work, 'first.png');
  const second = path.join(work, 'second.png');
  try {
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ff0000' } }).png().toFile(first);
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#0000ff' } }).png().toFile(second);
    const sessions = new PdfSessions({});
    const session = sessions.start('jid@test', { fileName: 'split', split: true });
    sessions.pushMedia(session, { path: first, mimetype: 'image/png', fileName: 'first.png' });
    sessions.pushMedia(session, { path: second, mimetype: 'image/png', fileName: 'second.png' });
    const files = await sessions.buildSplit(session);
    assert.equal(files.length, 2);
    assert.match(files[0].fileName, /first/i);
    assert.ok(files.every((file) => file.buffer.length > 0));
    sessions.end('jid@test');
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('extractQuotedViewOnceMessage only accepts quoted view-once media', () => {
  const reply = {
    key: { remoteJid: 'chat@test', id: 'reply-1' },
    message: {
      extendedTextMessage: {
        text: 'kirim ulang',
        contextInfo: {
          stanzaId: 'source-1',
          participant: 'owner@test',
          quotedMessage: {
            viewOnceMessageV2: {
              message: {
                imageMessage: { mimetype: 'image/jpeg', mediaKey: Buffer.from('key') }
              }
            }
          }
        }
      }
    }
  };
  assert.equal(extractQuotedViewOnceMessage(reply)?.key.id, 'source-1');
  reply.message.extendedTextMessage.contextInfo.quotedMessage = {
    imageMessage: { mimetype: 'image/jpeg' }
  };
  assert.equal(extractQuotedViewOnceMessage(reply), null);
});

test('PendingConfirmStore takes and expires pending actions', async () => {
  const store = new PendingConfirmStore({ ttlMs: 50 });
  const execute = async () => 'ok';
  store.set('jid@test', 'actor-a@s.whatsapp.net', { title: 'Test', execute });
  assert.equal(store.count(), 1);
  assert.equal(store.take('jid@test', 'actor-b@s.whatsapp.net'), null);
  assert.equal(store.take('jid@test', 'actor-a@s.whatsapp.net').title, 'Test');
  assert.equal(store.take('jid@test', 'actor-a@s.whatsapp.net'), null);

  store.set('jid@test', 'actor-a@s.whatsapp.net', { title: 'Expired', execute });
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(store.get('jid@test', 'actor-a@s.whatsapp.net'), null);
  assert.equal(store.count(), 0);
});

test('ReactionActionStore matches only the triggering actor and known emojis', () => {
  const store = new ReactionActionStore({ ttlMs: 1000 });
  const key = { remoteJid: 'chat@test', id: 'abc' };
  store.register(key, { actorJid: '62812@s.whatsapp.net', onCancel: async () => 'ok' });
  assert.equal(reactionIntent('✅'), 'confirm');
  assert.equal(reactionIntent('❌'), 'cancel');
  assert.equal(reactionIntent('🙂'), null);
  assert.equal(store.get(key, '62813@s.whatsapp.net'), null);
  assert.equal(store.get(key, '62812@s.whatsapp.net')?.key, 'chat@test:abc');
});

test('parseSmemeArgs supports position text and quality', () => {
  assert.deepEqual(parseSmemeArgs(['up', 'halo', 'dunia']), {
    top: 'halo dunia',
    bottom: '',
    quality: 100,
    canvasSize: 512
  });
  assert.equal(parseSmemeArgs(['down', 'halo', '50']).quality, 50);
  assert.equal(parseSmemeArgs(['down', 'halo', '50']).canvasSize, 512);
  assert.equal(parseSmemeArgs('-up ketika kamu -bottom lupa makan 2.5'.split(' ')).quality, 2.5);
  assert.deepEqual(parseSmemeArgs('-bottom bawah -top atas q=1'.split(' ')), {
    top: 'atas', bottom: 'bawah', quality: 1, canvasSize: 512
  });
  assert.equal(parseSmemeArgs(['-atas', 'up', 'itu', 'kata']).top, 'up itu kata');
  assert.throws(() => parseSmemeArgs(['middle', 'halo']), /Format/);
  assert.throws(() => parseSmemeArgs(['up', 'halo', '100']), /q=1-99/);
  assert.throws(() => parseSmemeArgs(['up', 'halo', 'q=0.5']), /q=1-99/);
  assert.throws(() => parseSmemeArgs(['up']), /wajib/);
  assert.throws(() => parseSmemeArgs(['-up', '-bottom']), /wajib/);
});

test('parseStickerMeta supports title comma author and URL media text', () => {
  assert.deepEqual(parseStickerMeta('', { defaultAuthor: 'Author', defaultTitle: 'Title' }), {
    author: 'Author',
    title: 'Title'
  });
  assert.deepEqual(parseStickerMeta('judul saya', { defaultAuthor: 'Author', defaultTitle: 'Title' }), {
    author: 'Author',
    title: 'judul saya'
  });
  assert.deepEqual(parseStickerMeta('judul saya,author saya', { defaultAuthor: 'Author', defaultTitle: 'Title' }), {
    author: 'author saya',
    title: 'judul saya'
  });
  assert.deepEqual(parseStickerMeta('judul dari url https://example.com/a.gif', { defaultAuthor: 'Author', defaultTitle: 'Title' }), {
    author: 'Author',
    title: 'judul dari url'
  });
});

test('parseStickerArgs supports explicit quality without changing pack metadata or URL', () => {
  assert.deepEqual(parseStickerArgs('', { defaultAuthor: 'Author', defaultTitle: 'Title' }), {
    author: 'Author',
    title: 'Title',
    quality: 100
  });
  assert.deepEqual(parseStickerArgs('judul saya,author saya q=80 https://example.com/a.png', {
    defaultAuthor: 'Author',
    defaultTitle: 'Title'
  }), {
    author: 'author saya',
    title: 'judul saya',
    quality: 80
  });
  assert.throws(() => parseStickerArgs('q=0'), /q=1-99/);
  assert.throws(() => parseStickerArgs('q=0.5'), /q=1-99/);
  assert.throws(() => parseStickerArgs('q=100'), /q=1-99/);
  assert.throws(() => parseStickerArgs('q=tinggi'), /q=1-99/);
  assert.equal(parseStickerArgs('q=1').quality, 1);
  assert.equal(parseStickerArgs('q=2.5').quality, 2.5);
  assert.throws(() => parseStickerArgs('q=80 q=70'), /satu kali/);
});

test('makeSticker enlarges small images to 512px and preserves transparent pixels', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'static-sticker-test-'));
  const source = path.join(work, 'source.png');
  try {
    const pixels = Buffer.alloc(16 * 16 * 4);
    for (let y = 4; y < 12; y += 1) {
      for (let x = 4; x < 12; x += 1) {
        const offset = (y * 16 + x) * 4;
        pixels[offset] = 255;
        pixels[offset + 3] = 255;
      }
    }
    await sharp(pixels, { raw: { width: 16, height: 16, channels: 4 } }).png().toFile(source);
    const sticker = await makeSticker({
      path: source,
      mimetype: 'image/png',
      fileName: 'source.png',
      node: {}
    }, { author: 'A', title: 'T', quality: 100, tools: {} });
    const rendered = sharp(sticker);
    const metadata = await rendered.metadata();
    const { data, info } = await rendered.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(metadata.width, 512);
    assert.equal(metadata.height, 512);
    assert.equal(metadata.hasAlpha, true);
    assert.equal(data[3], 0);
    const center = ((Math.floor(info.height / 2) * info.width) + Math.floor(info.width / 2)) * 4;
    assert.equal(data[center + 3], 255);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('makeSticker defaults the title to :3 and preserves an explicit title', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'sticker-title-test-'));
  try {
    const source = path.join(work, 'source.png');
    await sharp({ create: { width: 32, height: 32, channels: 3, background: 'white' } }).png().toFile(source);
    const media = { path: source, mimetype: 'image/png' };
    for (const [args, expected] of [['q=80', ':3'], ['q=1', ':3'], ['Judul manual,Author', 'Judul manual']]) {
      const options = parseStickerArgs(args, { defaultAuthor: 'IrO', defaultTitle: null });
      const sticker = await makeSticker(media, { ...options, tools: {} });
      const image = new webp.Image();
      await image.load(sticker);
      const metadata = JSON.parse(image.exif.subarray(22).toString());
      assert.equal(metadata['sticker-pack-name'], expected);
      assert.equal(metadata['sticker-pack-publisher'], options.author);
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('makeSticker ffmpeg path keeps transparent animated-media pixels', async () => {
  const tools = await detectTools();
  if (!tools.ffmpeg) return;
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'animated-alpha-test-'));
  const source = path.join(work, 'source.gif');
  try {
    const pixels = Buffer.alloc(16 * 16 * 4);
    for (let y = 4; y < 12; y += 1) {
      for (let x = 4; x < 12; x += 1) {
        const offset = (y * 16 + x) * 4;
        pixels[offset + 1] = 255;
        pixels[offset + 3] = 255;
      }
    }
    await sharp(pixels, { raw: { width: 16, height: 16, channels: 4 } }).gif().toFile(source);
    const sticker = await makeSticker({
      path: source,
      mimetype: 'image/gif',
      fileName: 'source.gif',
      node: {}
    }, { author: 'A', title: 'T', quality: 100, tools });
    const { data, info } = await sharp(sticker).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 512);
    assert.equal(info.height, 512);
    assert.equal(data[3], 0);
    const center = ((Math.floor(info.height / 2) * info.width) + Math.floor(info.width / 2)) * 4;
    assert.equal(data[center + 3], 255);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('SaveRecorder update appends entries under the same ID and preserves earlier content', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'saved-update-test-'));
  const file = path.join(work, 'saved.json');
  const mediaDir = path.join(work, 'media');
  const recorder = new SaveRecorder({ file, mediaDir });
  try {
    recorder.start('chat@test', 'Satu', 'isi lama', 'owner@test');
    const first = await recorder.finish('chat@test', 'owner@test');
    recorder.start('chat@test', 'Dua', 'isi kedua', 'owner@test');
    await recorder.finish('chat@test', 'owner@test');

    const session = recorder.startUpdate('chat@test', first, 'Satu Baru', 'owner@test');
    session.entries.push({ kind: 'text', text: 'isi baru' });
    const updated = await recorder.finish('chat@test', 'owner@test');
    const store = JSON.parse(await fs.readFile(file, 'utf8'));

    assert.equal(updated.id, first.id);
    assert.equal(updated.appendedCount, 1);
    assert.deepEqual(store.items.map((item) => [item.id, item.title]), [[1, 'Satu Baru'], [2, 'Dua']]);
    assert.deepEqual(store.items[0].entries.map((entry) => entry.text), ['isi lama', 'isi baru']);
    assert.equal(store.items[0].createdAt, first.createdAt);
    assert.ok(store.items[0].updatedAt);
    assert.equal(store.nextId, 3);
    const again = recorder.startUpdate('chat@test', updated, 'Satu Baru', 'owner@test');
    again.entries.push({ kind: 'text', text: 'isi ketiga' });
    await recorder.finish('chat@test', 'owner@test');
    const final = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual(final.items[0].entries.map((entry) => entry.text), ['isi lama', 'isi baru', 'isi ketiga']);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('save update keeps old media and cancellation leaves the original untouched', async () => {
  const work = await fs.mkdtemp(path.join(process.cwd(), 'saved-media-test-'));
  const file = path.join(work, 'saved.json');
  const recorder = new SaveRecorder({ file, mediaDir: path.join(work, 'media') });
  try {
    const oldFile = path.join(work, 'old.png');
    const newFile = path.join(work, 'new.png');
    await fs.writeFile(oldFile, 'old bytes');
    await fs.writeFile(newFile, 'new bytes');
    const initial = recorder.start('chat@test', 'Gambar', '', 'owner@test');
    initial.entries.push({ kind: 'media', tempPath: oldFile, fileName: 'old.png', messageType: 'imageMessage' });
    const first = await recorder.finish('chat@test', 'owner@test');
    const oldPath = first.entries[0].path;
    const cancelled = recorder.startUpdate('chat@test', first, 'Gambar', 'owner@test');
    cancelled.entries.push({ kind: 'text', text: 'batal' });
    await recorder.cancel('chat@test', 'owner@test');
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).items[0].entries, JSON.parse(JSON.stringify(first.entries)));
    const session = recorder.startUpdate('chat@test', first, 'Gambar', 'owner@test');
    session.entries.push({ kind: 'media', tempPath: newFile, fileName: 'new.png', messageType: 'imageMessage' });
    const updated = await recorder.finish('chat@test', 'owner@test');
    assert.equal(updated.id, first.id);
    assert.equal(updated.entries.length, 2);
    assert.equal(await fs.readFile(oldPath, 'utf8'), 'old bytes');
    assert.equal(await fs.readFile(updated.entries[1].path, 'utf8'), 'new bytes');
    assert.notEqual(updated.entries[0].path, updated.entries[1].path);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('deleted saves keep remaining IDs stable and do not reuse media IDs', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'saved-delete-id-test-'));
  const file = path.join(work, 'saved.json');
  const recorder = new SaveRecorder({ file, mediaDir: path.join(work, 'media') });
  try {
    recorder.start('chat@test', 'Satu', 'isi satu', 'owner@test');
    await recorder.finish('chat@test', 'owner@test');
    recorder.start('chat@test', 'Dua', 'isi dua', 'owner@test');
    await recorder.finish('chat@test', 'owner@test');
    await deleteSaved('1', { file });
    recorder.start('chat@test', 'Tiga', 'isi tiga', 'owner@test');
    const third = await recorder.finish('chat@test', 'owner@test');
    const store = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(third.id, 3);
    assert.deepEqual(store.items.map((item) => [item.id, item.title]), [[2, 'Dua'], [3, 'Tiga']]);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('parseSaveUpdate supports an optional replacement title', () => {
  assert.equal(parseSaveUpdate({ args: ['laporan'], rawArgs: 'laporan' }), null);
  assert.deepEqual(parseSaveUpdate({ args: ['update', '2'], rawArgs: 'update 2' }), {
    query: '2',
    newTitle: ''
  });
  assert.deepEqual(parseSaveUpdate({ args: ['update', 'judul lama', 'judul', 'baru'] }), {
    query: 'judul lama',
    newTitle: 'judul baru'
  });
  assert.throws(() => parseSaveUpdate({ args: ['update'] }), /Format/);
});

test('save update preview replays only the last two visible entries in order', async () => {
  const sent = [];
  const sock = { sendMessage: async (_jid, payload) => sent.push(payload) };
  const saved = { entries: [
    { kind: 'text', text: 'awal' },
    { kind: 'text', text: 'Direkam (2 item).' },
    { kind: 'text', text: 'kedua' },
    { kind: 'text', text: 'terakhir' }
  ] };
  assert.equal(await sendRecentSaved(sock, 'chat@test', saved), 2);
  assert.deepEqual(sent, [{ text: 'kedua' }, { text: 'terakhir' }]);
});

test('save update preview handles an item with only one entry', async () => {
  const sent = [];
  const sock = { sendMessage: async (_jid, payload) => sent.push(payload) };
  assert.equal(await sendRecentSaved(sock, 'chat@test', { entries: [{ kind: 'text', text: 'satu' }] }), 1);
  assert.deepEqual(sent, [{ text: 'satu' }]);
});

test('save update preview replays recent media with its native type', async () => {
  const dir = await fs.mkdtemp(path.join(process.cwd(), 'save-preview-'));
  try {
    const mediaPath = path.join(dir, 'photo.png');
    await fs.writeFile(mediaPath, Buffer.from('sample image bytes'));
    const sent = [];
    const sock = { sendMessage: async (_jid, payload) => sent.push(payload) };
    const saved = { entries: [
      { kind: 'text', text: 'lama' },
      { kind: 'media', path: mediaPath, mimetype: 'image/png', messageType: 'imageMessage', caption: 'foto baru' },
      { kind: 'text', text: 'teks baru' }
    ] };
    assert.equal(await sendRecentSaved(sock, 'chat@test', saved), 2);
    assert.deepEqual(sent.map((payload) => payload.text || payload.caption), ['foto baru', 'teks baru']);
    assert.deepEqual(sent[0].image, Buffer.from('sample image bytes'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

const hasImpact = await fs.access(new URL('../data/fonts/impact.ttf', import.meta.url))
  .then(() => true, () => false);

test('smeme separates colored emoji from text', () => {
  assert.deepEqual(splitSmemeTextRuns('halo 🐫 ok').map((run) => run.type), ['text', 'emoji', 'text']);
  assert.equal(splitSmemeTextRuns('halo 🐫 ok')[1].codepoint, '1f42b');
});

test('smeme centers outlined captions inside photos and transparent stickers', {
  skip: hasImpact ? false : 'Impact belum dipasang'
}, async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'smeme-test-'));
  try {
    const photo = path.join(work, 'photo.png');
    await sharp({ create: { width: 512, height: 200, channels: 3, background: '#305db7' } }).png().toFile(photo);
    const sticker = path.join(work, 'sticker.webp');
    await sharp({
      create: { width: 260, height: 380, channels: 4, background: '#305db7' }
    }).extend({ left: 40, right: 212, top: 80, bottom: 52, background: '#00000000' })
      .webp({ lossless: true }).toFile(sticker);
    const animated = path.join(work, 'animated.webp');
    const buffer = await fs.readFile(sticker);
    const frames = await Promise.all([80, 120].map((delay) => (
      webp.Image.generateFrame({ buffer, delay, blend: false })
    )));
    await webp.Image.save(animated, { width: 512, height: 512, frames });
    const stickerBounds = { left: 40, top: 80, width: 260, height: 380 };
    const sources = [
      { path: photo, mimetype: 'image/png', bounds: { left: 0, top: 0, width: 512, height: 200 } },
      { path: sticker, mimetype: 'image/webp', bounds: stickerBounds },
      { path: animated, mimetype: 'image/webp', bounds: stickerBounds, animated: true }
    ];
    for (const source of sources) {
      for (const position of ['up', 'down']) {
        const output = await makeSmemeSticker(source, {
          smeme: parseSmemeArgs([position, 'teks panjang yang tetap di tengah 🐫'])
        });
        await assertSmemeCaption(output, source.bounds, position);
        if (source.animated) await assertSmemeCaption(output, source.bounds, position, 1);
      }
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('smeme renders top and bottom captions in one sticker', {
  skip: hasImpact ? false : 'Impact belum dipasang'
}, async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'smeme-both-test-'));
  try {
    const photo = path.join(work, 'photo.png');
    await sharp({ create: { width: 512, height: 512, channels: 3, background: '#305db7' } }).png().toFile(photo);
    const output = await makeSmemeSticker({ path: photo, mimetype: 'image/png' }, {
      smeme: parseSmemeArgs('-up atas -bottom bawah'.split(' '))
    });
    const { data, info } = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const whiteRows = new Set();
    for (let y = 0; y < info.height; y += 1) {
      for (let x = 0; x < info.width; x += 1) {
        const o = (y * info.width + x) * 4;
        if (data[o] > 210 && data[o + 1] > 210 && data[o + 2] > 210) { whiteRows.add(y); break; }
      }
    }
    const rows = [...whiteRows];
    assert.ok(rows.some((y) => y < info.height * 0.3), 'top caption present');
    assert.ok(rows.some((y) => y > info.height * 0.7), 'bottom caption present');
    assert.ok(!rows.some((y) => y > info.height * 0.4 && y < info.height * 0.6), 'middle stays clear');
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('makeSticker low q lowers bitrate but keeps it 512px', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'sticker-lowq-test-'));
  try {
    const source = path.join(work, 'gradient.png');
    const raw = Buffer.alloc(256 * 256 * 3);
    for (let i = 0; i < 256 * 256; i += 1) { raw[i * 3] = i % 256; raw[i * 3 + 1] = Math.floor(i / 256); raw[i * 3 + 2] = 128; }
    await sharp(raw, { raw: { width: 256, height: 256, channels: 3 } }).png().toFile(source);
    const render = async (q) => sharp(await makeSticker({ path: source, mimetype: 'image/png' }, { ...parseStickerArgs(`q=${q}`), tools: {} }))
      .raw().toBuffer({ resolveWithObject: true });
    const clean = await sharp(await makeSticker({ path: source, mimetype: 'image/png' }, { ...parseStickerArgs(''), tools: {} }))
      .raw().toBuffer({ resolveWithObject: true });
    const best = await render(99);
    const worst = await render(1);
    // Resolution stays 512: only the bitrate drops.
    assert.equal(worst.info.width, 512);
    assert.equal(worst.info.height, 512);
    const error = (img) => {
      let sum = 0;
      for (let i = 0; i < img.data.length; i += 1) sum += Math.abs(img.data[i] - clean.data[i]);
      return sum / img.data.length;
    };
    assert.ok(error(worst) > error(best) * 3, `q=1 error ${error(worst)} vs q=99 ${error(best)}`);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('makeSticker -q is relative: re-crushing an already-crushed sticker degrades it further', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'sticker-relq-test-'));
  try {
    const source = path.join(work, 'gradient.png');
    const raw = Buffer.alloc(256 * 256 * 3);
    for (let i = 0; i < 256 * 256; i += 1) { raw[i * 3] = i % 256; raw[i * 3 + 1] = Math.floor(i / 256); raw[i * 3 + 2] = (i * 7) % 256; }
    await sharp(raw, { raw: { width: 256, height: 256, channels: 3 } }).png().toFile(source);

    const crush = async (input, q) => makeSticker({ path: input, mimetype: input.endsWith('.png') ? 'image/png' : 'image/webp' },
      { ...parseStickerArgs(`q=${q}`), tools: {} });
    const rgb = async (buf) => sharp(buf).resize(512, 512, { fit: 'fill' }).removeAlpha().raw().toBuffer();
    const mse = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 1) { const d = a[i] - b[i]; s += d * d; } return s / a.length; };

    const clean = await rgb(await crush(source, 99));
    const once = path.join(work, 'once.webp');
    await fs.writeFile(once, await crush(source, 30));
    const twice = await crush(once, 30);

    const r1 = await rgb(await fs.readFile(once));
    const r2 = await rgb(twice);
    // Re-feeding at -q 30 must produce a different, MORE degraded image — not the same one back.
    assert.ok(mse(r1, r2) > 1, `second crush must change the image (change ${mse(r1, r2)})`);
    assert.ok(mse(r2, clean) > mse(r1, clean), `second crush must be further from clean (${mse(r2, clean)} > ${mse(r1, clean)})`);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('makeSticker renders a still even when a webp only carries the isAnimated flag (static sound sticker)', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'sticker-flagonly-test-'));
  try {
    const src = path.join(work, 'static.webp');
    const raw = Buffer.alloc(64 * 64 * 4);
    for (let i = 0; i < 64 * 64; i += 1) { raw[i * 4] = (i * 7) % 256; raw[i * 4 + 1] = i % 256; raw[i * 4 + 2] = 120; raw[i * 4 + 3] = 255; }
    await sharp(raw, { raw: { width: 64, height: 64, channels: 4 } }).webp().toFile(src);
    // node.isAnimated is set like a sound sticker, but the webp itself is a single still frame.
    const media = { path: src, mimetype: 'image/webp', type: 'stickerMessage', node: { isAnimated: true } };
    const tools = await detectTools();
    for (const args of ['-blur 1', '-q 1', '-px 1']) {
      const out = await makeSticker(media, { ...parseStickerArgs(args), animated: true, tools });
      const image = new webp.Image();
      await image.load(out);
      // Must succeed and stay a still, so sendStickerResult never trims the sticker's audio away.
      assert.equal(image.hasAnim, false, `${args} should render a still, not an animation`);
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('makeSticker -px pixelates relative to source and keeps compounding toward one pixel', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'sticker-px-test-'));
  try {
    const source = path.join(work, 'checker.png');
    const W = 256; const raw = Buffer.alloc(W * W * 3);
    for (let y = 0; y < W; y += 1) for (let x = 0; x < W; x += 1) {
      const v = ((x >> 4) + (y >> 4)) % 2 ? 230 : 20; const i = (y * W + x) * 3;
      raw[i] = v; raw[i + 1] = v; raw[i + 2] = v;
    }
    await sharp(raw, { raw: { width: W, height: W, channels: 3 } }).png().toFile(source);
    const crush = (input, px) => makeSticker({ path: input, mimetype: input.endsWith('.png') ? 'image/png' : 'image/webp' },
      { ...parseStickerArgs(''), px, tools: {} });
    // Count distinct colour blocks along the middle row as a proxy for effective resolution.
    const blocks = async (buf) => {
      const b = await sharp(buf).resize(512, 512, { fit: 'fill' }).removeAlpha().greyscale().raw().toBuffer();
      let n = 1; const row = 256 * 512;
      for (let x = 1; x < 512; x += 1) if (Math.abs(b[row + x] - b[row + x - 1]) > 30) n += 1;
      return n;
    };
    let cur = source; const counts = [];
    for (let g = 0; g < 3; g += 1) {
      const out = await crush(cur, 1);
      counts.push(await blocks(out));
      const p = path.join(work, `px${g}.webp`); await fs.writeFile(p, out); cur = p;
    }
    // Each -px 1 pass measures the now-coarser source and shrinks it further, never larger.
    assert.ok(counts[1] <= counts[0] && counts[2] <= counts[1], `px should not grow detail: ${counts}`);
    assert.ok(counts.at(-1) <= 3, `repeated -px 1 should collapse toward a single block (got ${counts})`);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('parseCropDetect returns the letterbox crop only when it is worth cutting', () => {
  const head = '  Stream #0:0: Video: h264 (High), yuv420p, 1280x720, 30 fps\n';
  assert.equal(parseCropDetect(`${head}[Parsed_cropdetect_1] x1:280 crop=720:720:280:0\n`), '720:720:280:0');
  assert.equal(parseCropDetect(`${head}crop=1280:712:0:4\n`), null);
  assert.equal(parseCropDetect('crop=720:720:280:0'), null);
  assert.equal(parseCropDetect(`${head}`), null);
});

test('detectBlackBars finds the black letterbox of a square video in 16:9', async () => {
  const tools = await detectTools();
  if (!tools.ffmpeg) return;
  const work = await fs.mkdtemp(path.join(process.cwd(), 'letterbox-test-'));
  try {
    const video = path.join(work, 'letterbox.mp4');
    await runTool(tools.ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=360x360:rate=10:duration=2',
      '-vf', 'pad=640:360:140:0:black', '-pix_fmt', 'yuv420p', video
    ]);
    const crop = await detectBlackBars(tools, video);
    assert.ok(crop, 'crop detected');
    const [w, h, x] = crop.split(':').map(Number);
    assert.ok(Math.abs(w - 360) <= 4 && Math.abs(h - 360) <= 4 && Math.abs(x - 140) <= 4, crop);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

async function assertSmemeCaption(output, bounds, position, page = 0) {
  const { data, info } = await sharp(output, { page }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let left = info.width;
  let top = info.height;
  let right = -1;
  let bottom = -1;
  let hasWhite = false;
  let hasBlack = false;
  let hasEmoji = false;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const offset = (y * info.width + x) * 4;
      if (data[offset + 3] < 200) continue;
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];
      const white = r > 210 && g > 210 && b > 210;
      const black = r < 30 && g < 30 && b < 30;
      const emoji = r > 130 && g > 65 && b < 115 && r > b + 50;
      if (!(white || black || emoji)) continue;
      hasWhite ||= white;
      hasBlack ||= black;
      hasEmoji ||= emoji;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }

  assert.ok(hasWhite && hasBlack, 'caption has white fill and a black outline');
  assert.ok(hasEmoji, 'caption renders the emoji in color');
  assert.ok(left > bounds.left && right < bounds.left + bounds.width);
  assert.ok(Math.abs((left + right) / 2 - (bounds.left + bounds.width / 2)) <= 3);
  const edgeGap = position === 'up' ? top - bounds.top : bounds.top + bounds.height - 1 - bottom;
  const expectedGap = 0.06 * Math.min(bounds.width, bounds.height);
  assert.ok(Math.abs(edgeGap - expectedGap) <= 4, `expected a caption inset near ${expectedGap}, got ${edgeGap}`);
  assert.ok(top > bounds.top && bottom < bounds.top + bounds.height);
}

test('recordMessageEntry ignores WhatsApp reactions', async () => {
  const result = await recordMessageEntry(null, {
    key: { remoteJid: '120363239168440883@g.us', id: 'reaction-1' },
    message: { reactionMessage: { text: '👍', key: { id: 'target-message' } } }
  });
  assert.equal(result, null);
});

test('getMessageText reads button replies as commands', () => {
  assert.equal(getMessageText({
    message: {
      buttonsResponseMessage: {
        selectedButtonId: ',help',
        selectedDisplayText: 'help'
      }
    }
  }), ',help');
});

test('CommandAccessStore gates public commands', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const file = path.join(tempRoot, `command-access-${Date.now()}.json`);
  const store = new CommandAccessStore(file);
  try {
    await store.load();
    assert.equal(store.canUse('s', 'chat-a'), false);
    assert.deepEqual(parseAllowArgs(['here', 'on']), { scope: 'here', enabled: true });
    assert.deepEqual(parseAllowArgs(['all', 'false']), { scope: 'all', enabled: false });

    await store.setHere('chat-a', true);
    assert.equal(store.canUse('s', 'chat-a'), true);
    assert.equal(store.canUse('smeme', 'chat-a'), true);
    assert.equal(store.canUse('help', 'chat-a'), true);
    assert.equal(store.canUse('resend', 'chat-a'), true);
    assert.equal(store.canUse('qr', 'chat-a'), true);
    assert.equal(store.canUseAs('save', 'chat-a', '628111@s.whatsapp.net'), false);
    assert.equal(store.canUse('s', 'chat-b'), false);

    await store.setAll(true);
    assert.equal(store.canUse('rs', 'chat-b'), true);
    const admin = await store.addAdmin('08123431212');
    assert.equal(admin.jid, '628123431212@s.whatsapp.net');
    assert.equal(store.canUseAs('save', 'chat-b', admin.jid), true);
    assert.equal(store.canUseAs('status', 'chat-b', admin.jid), true);
    assert.equal(store.canUseAs('wol', 'chat-b', admin.jid), true);
    assert.equal(store.canUseAs('backup', 'chat-b', admin.jid), false);
    assert.equal(store.canUseAs('pause', 'chat-b', admin.jid), false);
    assert.equal(store.canUseAs('worker', 'chat-b', admin.jid), false);
    assert.equal(store.canUseAs('anticall', 'chat-b', admin.jid), false);
    const deleted = await store.deleteAdmin('08123431212');
    assert.equal(deleted.id, 1);
    assert.equal(store.snapshot().adminCount, 0);

    await store.setAll(false);
    assert.equal(store.canUse('s', 'chat-a'), false);
    assert.equal(store.snapshot().chatCount, 0);
  } finally {
    await fs.rm(file, { force: true });
  }
});

test('RuntimeConfigStore validates safe keys and destination objects', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const file = path.join(tempRoot, `runtime-config-${Date.now()}.json`);
  const store = new RuntimeConfigStore(file);
  try {
    await store.load();
    await store.set('backup.autoDaily', 'off');
    assert.equal(store.get('backup.autoDaily'), false);
    await store.set('backup.dailyTimeWib', '7:05');
    assert.equal(store.get('backup.dailyTimeWib'), '07:05');
    const destination = await store.setDestination('dest.changedmsg', {
      jid: '120363123456@g.us',
      savedName: 'changedmsg',
      input: 'changedmsg'
    });
    assert.equal(destination.jid, '120363123456@g.us');
    assert.match(String(store.backupPartSizeBytes()), /^\d+$/);
    await assert.rejects(() => store.set('update.branch', 'dev'), /tidak bisa diubah/);
  } finally {
    await fs.rm(file, { force: true });
  }
});

test('ChangedMessageStore stores group JID allowlist and reloads small index', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const file = path.join(tempRoot, `changed-${Date.now()}.json`);
  const store = new ChangedMessageStore(file);
  try {
    await store.load();
    const allowed = await store.addAllowed({
      jid: '120363123456@g.us',
      savedName: 'logs dev',
      addedBy: '6281@s.whatsapp.net'
    });
    assert.equal(allowed.jid, '120363123456@g.us');
    assert.equal(store.isAllowedGroup('120363123456@g.us'), true);
    const key = { remoteJid: '6282@s.whatsapp.net', id: 'ABC' };
    await store.upsertIndex({
      key: messageIndexKey(key),
      messageKey: key,
      id: 'ABC',
      remoteJid: key.remoteJid,
      actorJid: key.remoteJid,
      type: 'conversation',
      text: 'lama',
      latestText: 'lama',
      logJid: '120363logs@g.us',
      logMessageId: 'LOG1'
    }, 10);
    await store.flush();

    const reloaded = new ChangedMessageStore(file);
    await reloaded.load();
    assert.equal(reloaded.findByKey(key).latestText, 'lama');
    await reloaded.markEdited(key, { latestText: 'baru' });
    assert.equal(reloaded.findByKey(key).latestText, 'baru');
    await reloaded.markDeleted(key);
    assert.ok(reloaded.findByKey(key).deletedAt);
    assert.equal(JSON.stringify(reloaded.snapshot()).includes('buffer'), false);
  } finally {
    await fs.rm(file, { force: true });
  }
});

test('StatusSaveStore normalizes watched status numbers and renumbers delete', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const file = path.join(tempRoot, `status-save-${Date.now()}.json`);
  const store = new StatusSaveStore(file);
  try {
    await store.load();
    const first = await store.add('08123431212');
    assert.equal(first.jid, '628123431212@s.whatsapp.net');
    await store.add('+62 123-1234-1234');
    assert.equal(store.isWatched('6212312341234@s.whatsapp.net'), true);
    const deleted = await store.delete('1');
    assert.equal(deleted.id, 1);
    assert.deepEqual(store.list().map((item) => [item.id, item.title]), [[1, '6212312341234']]);
  } finally {
    await fs.rm(file, { force: true });
  }
});

test('note and link commands support explicit actions and legacy rename syntax', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'rename-test-'));
  const notesFile = path.join(work, 'notes.json');
  const linksFile = path.join(work, 'links.json');
  try {
    await fs.writeFile(notesFile, JSON.stringify({ nextId: 1, items: [] }, null, 2));
    await fs.writeFile(linksFile, JSON.stringify({ nextId: 1, items: [] }, null, 2));
    assert.match(await handleNoteCommand({ args: ['add', 'lama', 'isi'], rawArgs: 'add lama isi' }, notesFile), /tersimpan/);
    assert.match(await handleNoteCommand({ args: ['get', 'lama'], rawArgs: 'get lama' }, notesFile), /isi/);
    assert.match(await handleNoteCommand({ args: ['rename', 'lama', 'baru'], rawArgs: 'rename lama baru' }, notesFile), /baru/);
    await handleNoteCommand({ args: ['lain', 'isi'], rawArgs: 'lain isi' }, notesFile);
    await assert.rejects(() => handleNoteCommand({ args: ['change', 'lain', 'baru'], rawArgs: 'change lain baru' }, notesFile), /sudah ada/);
    assert.match(await handleLinkCommand({ args: ['add', 'old', 'https://example.com'], rawArgs: 'add old https://example.com' }, linksFile), /tersimpan/);
    assert.match(await handleLinkCommand({ args: ['get', 'old'], rawArgs: 'get old' }, linksFile), /example/);
    assert.match(await handleLinkCommand({ args: ['rename', 'old', 'new'], rawArgs: 'rename old new' }, linksFile), /new/);
    await assert.rejects(() => handleNoteCommand({ args: ['baru2'], rawArgs: 'baru2' }, notesFile), /tidak ditemukan/);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('AnticallStore defaults, enable gating, and replacement session safety', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'anticall-test-'));
  const store = new AnticallStore(path.join(work, 'anticall.json'), path.join(work, 'media'));
  try {
    await store.load();
    assert.deepEqual(store.snapshot(), {
      enabled: false,
      hasMessage: false,
      entryCount: 0,
      exceptionCount: 0,
      exceptions: [],
      updatedAt: null,
      createdAt: null
    });
    await assert.rejects(() => store.setEnabled(true), /belum ada/);

    store.store.entries = [{ kind: 'text', text: 'lagi gak bisa telepon' }];
    await store.save();
    assert.match(formatAnticallStatus(store.snapshot()), /1 item/);
    assert.equal((await store.setEnabled(true)).enabled, true);

    await store.start('jid@test');
    store.sessions.get('jid@test').entries.push({ kind: 'text', text: 'pesan baru' });
    await store.cancel('jid@test');
    assert.equal(store.store.entries[0].text, 'lagi gak bisa telepon');

    await store.start('jid@test');
    store.sessions.get('jid@test').entries.push({ kind: 'text', text: 'pesan baru' });
    const snapshot = await store.finish('jid@test');
    assert.equal(snapshot.enabled, true);
    assert.equal(snapshot.entryCount, 1);
    assert.equal(store.store.entries[0].text, 'pesan baru');

    const exception = await store.addException('+62 123-1234-1234');
    assert.equal(exception.jid, '6212312341234@s.whatsapp.net');
    assert.equal(store.isException('6212312341234@s.whatsapp.net'), true);
    await store.addException('08123431212');
    const deleted = await store.deleteException('1');
    assert.equal(deleted.id, 1);
    assert.deepEqual(store.listExceptions().map((item) => [item.id, item.title]), [[1, '628123431212']]);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('animated WebP stickers convert without ffmpeg decoder support', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'animated-webp-test-'));
  const source = path.join(work, 'source.webp');
  try {
    await writeTinyAnimatedWebp(source);
    const media = {
      path: source,
      mimetype: 'image/webp',
      fileName: 'source.webp',
      node: { isAnimated: true }
    };
    assert.equal(await isAnimatedMedia(media), true);

    const sticker = await makeSticker(media, { author: 'A', title: 'T', tools: {} });
    const stickerImage = new webp.Image();
    await stickerImage.load(sticker);
    assert.equal(stickerImage.hasAnim, true);
    assert.equal(stickerImage.frames.length, 2);

    if (hasImpact) {
      const smeme = await makeSmemeSticker(media, {
        author: 'A',
        title: 'T',
        tools: {},
        smeme: parseSmemeArgs(['up', 'halo'])
      });
      const smemeImage = new webp.Image();
      await smemeImage.load(smeme);
      assert.equal(smemeImage.hasAnim, true);
      assert.equal(smemeImage.frames.length, 2);
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('reverseSticker returns inline gif playback video for animated stickers when ffmpeg exists', async () => {
  const tools = await detectTools();
  if (!tools.ffmpeg) return;

  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'reverse-webp-test-'));
  const source = path.join(work, 'source.webp');
  try {
    await writeTinyAnimatedWebp(source);
    const converted = await reverseSticker({
      path: source,
      mimetype: 'image/webp',
      fileName: 'source.webp',
      node: { isAnimated: true }
    }, tools);
    assert.equal(converted.mimetype, 'video/mp4');
    assert.equal(converted.fileName, 'sticker.mp4');
    assert.equal(converted.gifPlayback, true);
    assert.ok(converted.buffer.length > 0);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

async function writeTinyAnimatedWebp(filePath) {
  const red = await sharp({
    create: {
      width: 16,
      height: 16,
      channels: 4,
      background: { r: 255, g: 0, b: 0, alpha: 1 }
    }
  }).webp().toBuffer();
  const blue = await sharp({
    create: {
      width: 16,
      height: 16,
      channels: 4,
      background: { r: 0, g: 0, b: 255, alpha: 1 }
    }
  }).webp().toBuffer();
  const frames = [
    await webp.Image.generateFrame({ buffer: red, delay: 80, blend: false, dispose: false }),
    await webp.Image.generateFrame({ buffer: blue, delay: 120, blend: false, dispose: false })
  ];
  await webp.Image.save(filePath, {
    width: 16,
    height: 16,
    frames,
    bgColor: [0, 0, 0, 0],
    loops: 0
  });
}

test('zipDirectory and extractZipBuffer round trip nested data', async () => {
  const tempRoot = path.join(process.cwd(), 'temp');
  await fs.mkdir(tempRoot, { recursive: true });
  const work = await fs.mkdtemp(path.join(tempRoot, 'zip-test-'));
  const source = path.join(work, 'source');
  const out = path.join(work, 'out');
  try {
    await fs.mkdir(path.join(source, 'nested'), { recursive: true });
    await fs.writeFile(path.join(source, 'nested', 'file.txt'), 'hello zip');
    const zip = await zipDirectory(source);
    const count = await extractZipBuffer(zip, out);
    assert.equal(count, 1);
    assert.equal(await fs.readFile(path.join(out, 'nested', 'file.txt'), 'utf8'), 'hello zip');
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
});

test('sticker q=1-99 maps to JPEG quality and video bitrate', async () => {
  const { stickerJpegQuality, stickerVideoKbps, normalizeStickerQuality } = await import('../src/sticker.js');
  assert.equal(normalizeStickerQuality('1'), 1);
  assert.throws(() => normalizeStickerQuality('0.5'), /q=1-99/);
  const { extractQualityArg } = await import('../src/sticker.js');
  assert.deepEqual(extractQualityArg('https://x.y/a q=30 1:05'), { quality: 30, rest: 'https://x.y/a 1:05' });
  assert.deepEqual(extractQualityArg(''), { quality: 100, rest: '' });
  assert.throws(() => extractQualityArg('q=0'), /q=1-99/);
  assert.equal(stickerJpegQuality(99), 99);
  assert.equal(stickerJpegQuality(50), 50);
  assert.equal(stickerJpegQuality(1), 1);
  assert.equal(stickerVideoKbps(1), 4);
  assert.ok(stickerVideoKbps(50) > 80 && stickerVideoKbps(50) < 200);
  assert.ok(stickerVideoKbps(99) >= 3900);
});
