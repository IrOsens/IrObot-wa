import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { proto } from 'baileys';
import {
  STICKER_AUDIO_MIMETYPE, SoundStickerAudioCache, audioFromMedia, encodeSoundStickerWrapper, parseStickerAudioFlag, prepareStickerAudio, stickerAudioOf, stickerAudioProfile, trimStickerAudio
} from '../src/soundSticker.js';
import { detectTools, runTool } from '../src/tools.js';
import { TEMP_DIR } from '../src/config.js';
import { animatedStickerSeconds, decodeStickerFrames, makeSticker } from '../src/sticker.js';
import { MAX_EFFECT_LEVEL, parseEffectLevel, parseStickerEffects, probeStickerStream, stickerAudioFilters, STICKER_DURATION_SECONDS } from '../src/stickerEffects.js';

const tmp = (name) => path.join(os.tmpdir(), `sound-sticker-${process.pid}-${Math.random().toString(36).slice(2)}-${name}`);
async function tempWritable() {
  try { await fs.mkdir(TEMP_DIR, { recursive: true }); await fs.access(TEMP_DIR, fs.constants.W_OK); return true; } catch { return false; }
}

function soundSticker() {
  const audio = proto.Message.AudioMessage.create({
    url: 'https://mmg.whatsapp.net/a', mimetype: STICKER_AUDIO_MIMETYPE, mediaKey: Buffer.alloc(32, 1), directPath: '/v/a', seconds: 3
  });
  const sticker = proto.Message.StickerMessage.create({
    url: 'https://mmg.whatsapp.net/s', mimetype: 'image/webp', mediaKey: Buffer.alloc(32, 2), directPath: '/v/s', isAnimated: true
  });
  sticker.soundAudio = audio;
  return sticker;
}

test('sound sticker survives encode/decode through field 134', () => {
  const sticker = soundSticker();
  sticker.soundEmoji = '🎵';
  const message = proto.Message.create({ stickerMessage: sticker, messageContextInfo: { messageSecret: Buffer.alloc(32, 3) } });
  const bytes = proto.Message.encode(message).finish();
  assert.equal(bytes.includes(26 * 8 + 2) && Buffer.from(bytes).indexOf(Buffer.from([0xb2, 0x08])) >= 0, true);
  const decoded = proto.Message.decode(bytes);
  assert.equal(decoded.stickerMessage.isAnimated, true);
  assert.equal(decoded.stickerMessage.soundAudio.directPath, '/v/a');
  assert.equal(decoded.stickerMessage.soundAudio.mimetype, STICKER_AUDIO_MIMETYPE);
  assert.equal(decoded.stickerMessage.soundEmoji, '🎵');
  assert.ok(decoded.messageContextInfo.messageSecret.length);
  assert.ok(stickerAudioOf({ node: decoded.stickerMessage }));
});

test('nested deviceSentMessage keeps the sticker audio', () => {
  const message = proto.Message.create({ stickerMessage: soundSticker() });
  const bytes = proto.Message.encode({ deviceSentMessage: { destinationJid: 'x@s.whatsapp.net', message } }).finish();
  const decoded = proto.Message.decode(bytes);
  assert.equal(decoded.deviceSentMessage.message.stickerMessage.soundAudio.seconds, 3);
});

test('plain sticker encoding is unchanged', () => {
  const message = proto.Message.create({ stickerMessage: proto.Message.StickerMessage.create({ url: 'u', isAnimated: true }) });
  const bytes = Buffer.from(proto.Message.encode(message).finish());
  assert.equal(bytes.toString('hex'), Buffer.from([0xd2, 0x01, 0x05, 0x0a, 0x01, 0x75, 0x68, 0x01]).toString('hex'));
  assert.equal(proto.Message.decode(bytes).stickerMessage.soundAudio, undefined);
});

test('hand-built wire layout from WhatsApp decodes as a sticker', () => {
  const sticker = proto.Message.StickerMessage.create({ url: 'w', mimetype: 'image/webp' });
  const audio = proto.Message.AudioMessage.create({ url: 'a', mediaKey: Buffer.alloc(32, 4), directPath: '/d' });
  const wrapper = encodeSoundStickerWrapper(sticker, audio, '😀');
  const context = Buffer.from(proto.Message.encode({ messageContextInfo: { messageSecret: Buffer.alloc(4) } }).finish());
  const bytes = Buffer.concat([context, Buffer.from([0xb2, 0x08]), Buffer.from([wrapper.length & 0x7f | (wrapper.length > 127 ? 0x80 : 0)]),
    ...(wrapper.length > 127 ? [Buffer.from([wrapper.length >> 7])] : []), wrapper]);
  const decoded = proto.Message.decode(bytes);
  assert.equal(decoded.stickerMessage.url, 'w');
  assert.equal(decoded.stickerMessage.soundAudio.directPath, '/d');
  assert.equal(decoded.stickerMessage.soundEmoji, '😀');
});

test('audioFromMedia rejects media without audio', async () => {
  await assert.rejects(audioFromMedia(null, {}, { type: 'documentMessage', mimetype: 'application/pdf' }), /Kirim audio/);
  await assert.rejects(audioFromMedia(null, {}, { type: 'stickerMessage', node: {} }), /tidak memiliki audio/);
});

test('parseStickerAudioFlag strips -a and --audio', () => {
  assert.deepEqual(parseStickerAudioFlag('-a judul,author q=80'), { audio: true, rest: 'judul,author q=80' });
  assert.deepEqual(parseStickerAudioFlag('judul --audio'), { audio: true, rest: 'judul' });
  assert.deepEqual(parseStickerAudioFlag('judul-a,b'), { audio: false, rest: 'judul-a,b' });
});

test('sticker effect flags leave URL, metadata and quality intact', () => {
  assert.deepEqual(parseStickerEffects('fx=DEEP Judul,IrO slow=2 https://example.com/x?q=80 q=55'), {
    settings: { effect: 'deep', speed: 0.5 }, rest: 'Judul,IrO https://example.com/x?q=80 q=55'
  });
  for (const value of ['fx=foo', 'speed=2 slow=2', 'slow=0', 'speed=5', 'fx=deep fx=off']) {
    assert.throws(() => parseStickerEffects(value));
  }
});

test('-speed accepts 0.25-4 and -slow 1-4 for audio commands too', async () => {
  const { audioSpeedFactor } = await import('../src/stickerEffects.js');
  assert.equal(audioSpeedFactor({}), 1);
  assert.equal(audioSpeedFactor({ speed: '0.5' }), 0.5);
  assert.equal(audioSpeedFactor({ speed: '2' }), 2);
  assert.equal(audioSpeedFactor({ slow: '2' }), 0.5);
  for (const flags of [{ speed: '0.1' }, { speed: '5' }, { slow: '0.5' }, { speed: '2', slow: '2' }, { speed: 'x' }]) {
    assert.throws(() => audioSpeedFactor(flags));
  }
});

test('fx levels scale the effect and normalise level 1 to the plain name', () => {
  // Level 1 (plain name or explicit "1") keeps the old token, higher levels keep their number.
  assert.equal(parseStickerEffects('fx=chipmunk').settings.effect, 'chipmunk');
  assert.equal(parseStickerEffects('fx=chipmunk1').settings.effect, 'chipmunk');
  assert.equal(parseStickerEffects('fx=chipmunk3').settings.effect, 'chipmunk3');
  assert.equal(parseStickerEffects('fx=DEEP4').settings.effect, 'deep4');
  assert.equal(parseStickerEffects('fx=off2').settings.effect, 'off');
  assert.deepEqual(parseEffectLevel('earrape5'), { name: 'earrape', level: 5 });
  assert.deepEqual(parseEffectLevel('bogus2'), { name: null, level: 1 });
  for (const value of [`fx=chipmunk${MAX_EFFECT_LEVEL + 1}`, 'fx=chipmunk0', 'fx=deep99']) {
    assert.throws(() => parseStickerEffects(value));
  }

  // A higher chipmunk level pitches higher; a higher earrape level is louder.
  const rateOf = (fx) => Number(stickerAudioFilters({ effect: fx }).find((f) => f.startsWith('asetrate=')).split('=')[1]);
  assert.ok(rateOf('chipmunk3') > rateOf('chipmunk'));
  assert.ok(Number(stickerAudioFilters({ effect: 'deep4' }).find((f) => f.startsWith('asetrate=')).split('=')[1]) < 48000);
  const volOf = (fx) => stickerAudioFilters({ effect: fx }).find((f) => f.startsWith('volume='));
  assert.equal(volOf('earrape'), 'volume=8');
  assert.equal(volOf('earrape3'), 'volume=16');
});

test('a long clip is capped to the duration limit by default, and audio filters alter pitch independently', async (t) => {
  const tools = await detectTools();
  if (!tools.ffmpeg || !tools.ffprobe || !await tempWritable()) return t.skip('FFmpeg and writable temp required');
  const input = tmp('long.mp4');
  const visual = tmp('long.webp');
  const files = [input, visual];
  try {
    await runTool(tools.ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=red:s=64x64:d=7',
      '-f', 'lavfi', '-i', 'color=green:s=64x64:d=8',
      '-f', 'lavfi', '-i', 'color=blue:s=64x64:d=3',
      '-f', 'lavfi', '-i', 'sine=f=440:d=18,volume=4',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-map', '3:a', input]);
    // No -full / no speed: the default takes the start of the clip up to the duration cap.
    const sticker = await makeSticker({ path: input, mimetype: 'video/mp4' }, { tools });
    await fs.writeFile(visual, sticker);
    const visualDuration = await animatedStickerSeconds({ path: visual, mimetype: 'image/webp' });
    assert.ok(visualDuration > STICKER_DURATION_SECONDS - 0.6 && visualDuration <= STICKER_DURATION_SECONDS + 0.2, `WebP duration: ${visualDuration}`);
    const frames = (await decodeStickerFrames(visual)).frames;
    assert.ok(frames[0].data[0] > 200 && frames[0].data[1] < 80, 'opens on the red segment');
    assert.ok(frames.at(-1).data[1] > 120 && frames.at(-1).data[0] < 120, 'ends on green at the cap; the blue tail past the limit is dropped');
    assert.ok(sticker.length <= 950 * 1024);

    for (const [effect, expectedHz] of [['chipmunk', 660], ['deep', 308], ['earrape', 440]]) {
      const audio = await prepareStickerAudio(tools, input, { effect, startSec: effect === 'deep' ? 16 : 0 });
      files.push(audio.path);
      const { stdout: pcm } = await runTool(tools.ffmpeg, ['-v', 'error', '-ss', '0.3', '-i', audio.path,
        '-t', '0.5', '-ar', '48000', '-c:a', 'pcm_s16le', '-f', 's16le', '-'], { encoding: 'buffer' });
      let crossings = 0;
      let peak = 0;
      for (let i = 2; i < pcm.length; i += 2) {
        const sample = pcm.readInt16LE(i);
        if (sample > 0 && pcm.readInt16LE(i - 2) <= 0) crossings++;
        peak = Math.max(peak, Math.abs(sample));
      }
      assert.ok(Math.abs(crossings * 2 - expectedHz) < 25, `${effect} pitch: ${crossings * 2}`);
      if (effect === 'earrape') assert.ok(peak < 30_000 && peak > 18_000, `distorted peak: ${peak}`);
    }
  } finally {
    await Promise.all(files.map((file) => fs.rm(file, { force: true })));
  }
});

test('trimStickerAudio cuts the sound to the sticker visual length so it stops on the last frame', async (t) => {
  const tools = await detectTools();
  if (!tools.ffmpeg || !tools.ffprobe || !await tempWritable()) return t.skip('FFmpeg and writable temp required');
  const input = tmp('trim.m4a');
  const files = [input];
  try {
    await runTool(tools.ffmpeg, ['-y', '-f', 'lavfi', '-i', 'sine=f=440:d=12', '-c:a', 'aac', input]);
    const audio = await prepareStickerAudio(tools, input);
    files.push(audio.path);
    const before = (await probeStickerStream(tools, audio.path, 'a:0')).seconds;
    assert.ok(before > 10, `audio before trim: ${before}`);
    await trimStickerAudio(tools, audio, 5);
    files.push(audio.path);
    const after = (await probeStickerStream(tools, audio.path, 'a:0')).seconds;
    assert.ok(after >= 4.6 && after <= 5.3, `audio after trim: ${after}`);
    // Trimming to a length the audio already fits under leaves it untouched.
    const prevPath = audio.path;
    await trimStickerAudio(tools, audio, 30);
    assert.equal(audio.path, prevPath);
  } finally {
    await Promise.all(files.map((file) => fs.rm(file, { force: true })));
  }
});

test('prepareStickerAudio makes a short audio-only opus file', async (t) => {
  const tools = await detectTools();
  if (!tools.ffmpeg || !tools.ffprobe) return t.skip('ffmpeg not installed');
  if (!(await tempWritable())) return t.skip('temp/ is not writable');
  const { runTool } = await import('../src/tools.js');
  const input = tmp('tone.mp4');
  await runTool(tools.ffmpeg, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=14', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=14', '-shortest', '-c:a', 'aac', '-c:v', 'libx264', input]);
  const audio = await prepareStickerAudio(tools, input);
  try {
    const info = JSON.parse((await runTool(tools.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', audio.path])).stdout);
    assert.deepEqual(info.streams.map((stream) => stream.codec_name), ['opus']);
    assert.ok(Number(info.format.duration) <= STICKER_DURATION_SECONDS + 0.1);
    assert.equal(info.streams[0].channels, 1);
  } finally {
    await fs.rm(input, { force: true });
    await fs.rm(audio.path, { force: true });
  }
});

test('sound sticker cache restores audio on a quoted sticker without sound', () => {
  const cache = new SoundStickerAudioCache();
  const audio = { url: 'https://x', directPath: '/a', mediaKey: Buffer.alloc(32, 1), mimetype: STICKER_AUDIO_MIMETYPE };
  const original = { key: { remoteJid: 'g@g.us', id: 'ABC', participant: 'p@s.whatsapp.net' } };
  assert.equal(cache.remember(original, { soundAudio: audio, soundEmoji: '🎵' }), true);
  assert.equal(cache.remember({ key: { remoteJid: 'g@g.us', id: 'SILENT' } }, {}), false);

  const quoted = { type: 'stickerMessage', node: {}, sourceMessage: { key: { remoteJid: 'g@g.us', id: 'ABC' } } };
  assert.equal(cache.attach(quoted), true);
  assert.equal(stickerAudioOf(quoted), audio);
  assert.equal(quoted.node.soundEmoji, '🎵');

  const other = { type: 'stickerMessage', node: {}, sourceMessage: { key: { remoteJid: 'g@g.us', id: 'NOPE' } } };
  assert.equal(cache.attach(other), false);
  assert.equal(stickerAudioOf(other), null);
});

test('sound sticker cache finds audio by the sticker image when the message key misses', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sound-cache-'));
  const file = path.join(dir, 'cache.json');
  try {
    const audio = { url: 'https://x', directPath: '/a', mediaKey: Buffer.alloc(32, 1), mimetype: STICKER_AUDIO_MIMETYPE };
    const sha = Buffer.alloc(32, 7);
    const cache = new SoundStickerAudioCache({ file });
    // Someone sends the sound sticker; remembered under its own message key.
    cache.remember({ key: { remoteJid: '628@lid', id: 'ABC' } }, { soundAudio: audio, fileSha256: sha });
    // A later reply quotes it in a chat whose jid/stanza id do not match, but the
    // quoted sticker keeps its fileSha256, so the audio is still found.
    const quoted = { type: 'stickerMessage', node: { fileSha256: sha }, sourceMessage: { key: { remoteJid: '628@s.whatsapp.net', id: 'ZZZ' } } };
    assert.equal(cache.attach(quoted), true);
    assert.equal(stickerAudioOf(quoted), audio);

    // A different sticker image is not matched.
    const unrelated = { type: 'stickerMessage', node: { fileSha256: Buffer.alloc(32, 9) }, sourceMessage: { key: { remoteJid: 'x', id: 'y' } } };
    assert.equal(cache.attach(unrelated), false);

    // The content index survives a restart too.
    await cache.save();
    const restarted = new SoundStickerAudioCache({ file });
    await restarted.load();
    const afterRestart = { type: 'stickerMessage', node: { fileSha256: sha }, sourceMessage: { key: { remoteJid: 'anything', id: 'else' } } };
    assert.equal(restarted.attach(afterRestart), true);
    assert.equal(stickerAudioOf(afterRestart).directPath, '/a');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('sound sticker cache content index does not resurrect evicted audio', () => {
  const cache = new SoundStickerAudioCache({ max: 1 });
  const sha = Buffer.alloc(32, 3);
  cache.remember({ key: { remoteJid: 'j', id: 'A' } }, { soundAudio: { directPath: '/a', mediaKey: Buffer.alloc(32, 1) }, fileSha256: sha });
  cache.remember({ key: { remoteJid: 'j', id: 'B' } }, { soundAudio: { directPath: '/b', mediaKey: Buffer.alloc(32, 2) }, fileSha256: Buffer.alloc(32, 4) });
  // 'A' was evicted past the limit, so its sticker image no longer resolves.
  const quoted = { type: 'stickerMessage', node: { fileSha256: sha }, sourceMessage: { key: { remoteJid: 'j', id: 'A' } } };
  assert.equal(cache.attach(quoted), false);
});

test('sound sticker cache drops the oldest entries past its limit', () => {
  const cache = new SoundStickerAudioCache({ max: 2 });
  const node = { soundAudio: { directPath: '/a', mediaKey: Buffer.alloc(32, 1) } };
  for (const id of ['A', 'B', 'C']) cache.remember({ key: { remoteJid: 'j', id } }, node);
  assert.equal(cache.find({ remoteJid: 'j', id: 'A' }), null);
  assert.ok(cache.find({ remoteJid: 'j', id: 'C' }));
});

test('sound sticker cache can restore quoted audio after a restart', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sound-cache-'));
  const file = path.join(dir, 'cache.json');
  try {
    const message = { key: { remoteJid: 'g@g.us', id: 'ABC' } };
    const cache = new SoundStickerAudioCache({ file });
    cache.remember(message, soundSticker());
    await cache.save();
    const restarted = new SoundStickerAudioCache({ file });
    await restarted.load();
    const quoted = { type: 'stickerMessage', node: {}, sourceMessage: message };
    assert.equal(restarted.attach(quoted), true);
    assert.equal(stickerAudioOf(quoted).directPath, '/v/a');
    assert.deepEqual(Buffer.from(stickerAudioOf(quoted).mediaKey), Buffer.alloc(32, 1));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('stickerAudioProfile lowers audio quality with the sticker q', () => {
  assert.equal(stickerAudioProfile(100).filter, null);
  assert.equal(stickerAudioProfile(100).bitrates[0], '64k');
  assert.equal(stickerAudioProfile(99).bitrates[0], '64k');
  assert.equal(stickerAudioProfile(99).filter, null);
  assert.ok(parseInt(stickerAudioProfile(50).bitrates[0], 10) < 30);
  assert.equal(stickerAudioProfile(50).filter, null);
  assert.match(stickerAudioProfile(20).filter, /acrusher=bits=5/);
  assert.deepEqual(stickerAudioProfile(1).bitrates, ['6k']);
  assert.match(stickerAudioProfile(1).filter, /aresample=3000,acrusher=bits=3/);
});
