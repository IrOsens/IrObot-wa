import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import webp from 'node-webpmux';
import { UserInputError } from './errors.js';
import { cleanupFiles, downloadMessageMedia } from './media.js';
import { applyStickerMetadata, decodeStickerFrames, isAnimatedMedia, fitStickerDimensions } from './sticker.js';

const SESSION_MS = 30 * 60 * 1000;
const CANVAS = 512;
const MAX_BYTES = 950 * 1024;
const PRESETS = [
  { canvas: 512, quality: 90, stride: 1 },
  { canvas: 512, quality: 75, stride: 1 },
  { canvas: 448, quality: 65, stride: 1 },
  { canvas: 384, quality: 55, stride: 2 },
  { canvas: 320, quality: 45, stride: 3 }
];

export class StimpaSessions {
  constructor() {
    this.sessions = new Map();
  }
  has(jid) { return this.sessions.has(jid); }
  get(jid) { return this.sessions.get(jid) || null; }
  count() { return this.sessions.size; }
  isActor(jid, actorJid) { return !this.has(jid) || this.get(jid).actorJid === actorJid; }

  async start(jid, actorJid, media) {
    if (media?.type !== 'stickerMessage') throw new UserInputError('Reply stiker WhatsApp untuk memakai ,stimpa.');
    const decoded = await decodeStickerFrames(media.path);
    const animated = decoded.frames.length > 1 && await isAnimatedMedia(media);
    // Kanvas kerja mengikuti aspek stiker (sisi terpanjang 512), bukan dipaksa persegi.
    const { width, height } = fitStickerDimensions(decoded.width, decoded.height, CANVAS);
    const reference = await previewFrame(decoded.frames[0].data, decoded.width, decoded.height, width, height);
    const preview = await sharp(reference, { raw: { width, height, channels: 4 } }).png().toBuffer();
    const session = { jid, actorJid, media, animated, width, height, reference, edit: null, edits: [], audio: null, audioReplaced: false, effects: {}, files: [media.path], busy: false };
    this.sessions.set(jid, session);
    this.touch(session);
    return { session, preview };
  }

  touch(session) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => this.cancel(session.jid).catch(() => {}), SESSION_MS);
    session.timer.unref?.();
  }

  async add(sock, message) {
    const session = this.get(message.key.remoteJid);
    if (!session || session.busy) return null;
    const media = await downloadMessageMedia(sock, message, 'stimpa-edit');
    if (!media) return { ignored: true, reason: 'Kirim gambar kanvas yang sudah diedit.' };
    return this.addMedia(message.key.remoteJid, media);
  }

  async addMedia(jid, media) {
    const session = this.get(jid);
    if (!session || session.busy) { await cleanupFiles([media?.path]); return null; }
    try {
      const image = media.type === 'imageMessage' ||
        (media.type === 'documentMessage' && /^image\/(png|jpeg|webp)$/i.test(media.mimetype));
      if (!image) throw new UserInputError('Edit harus berupa gambar PNG, JPG, atau WebP.');
      const metadata = await sharp(media.path).metadata();
      const wantRatio = session.width / session.height;
      if (!metadata.width || !metadata.height || Math.abs(metadata.width / metadata.height - wantRatio) > 0.03) {
        throw new UserInputError('Kanvas edit harus sama ukuran/aspek dengan gambar yang dikirim bot, tanpa crop. Edit gambar itu lalu kirim kembali.');
      }
      const overlay = await extractOverlay(session.reference, media.path, session.width, session.height);
      session.edits.push({ media, overlay });
      session.edit = media;
      session.files.push(media.path);
      this.touch(session);
      return session;
    } catch (error) {
      await cleanupFiles([media.path]);
      if (error instanceof UserInputError) return { ignored: true, reason: error.message };
      throw error;
    }
  }

  // replaced=false marks the source sticker's own audio, which alone is not a change.
  async setAudio(jid, audio, { replaced = true } = {}) {
    const session = this.get(jid);
    if (!session || session.busy) { await cleanupFiles([audio?.path]); return null; }
    if (session.audio) await cleanupFiles([session.audio.path]);
    session.audio = audio;
    if (replaced) session.audioReplaced = true;
    session.files.push(audio.path);
    this.touch(session);
    return session;
  }

  setEffects(jid, settings) {
    const session = this.get(jid);
    if (!session || session.busy) return null;
    Object.assign(session.effects, settings);
    this.touch(session);
    return session;
  }

  hasChanges(session) {
    return Boolean(session.edit || session.audioReplaced ||
      (session.audio && session.effects.effect && session.effects.effect !== 'off') ||
      ((session.animated || session.audio) && session.effects.speed !== undefined && session.effects.speed !== 1));
  }

  async cancel(jid, actorJid = null) {
    const session = this.get(jid);
    if (!session || (actorJid && session.actorJid !== actorJid) || session.busy) return false;
    clearTimeout(session.timer);
    this.sessions.delete(jid);
    await cleanupFiles(session.files);
    return true;
  }

  async finish(jid, actorJid, onProgress, send) {
    const session = this.get(jid);
    if (!session || session.actorJid !== actorJid) return false;
    if (session.busy) return true;
    if (!this.hasChanges(session)) {
      throw new UserInputError('Kirim gambar edit, audio baru, atau pengaturan efek sebelum ,end.');
    }
    session.busy = true;
    clearTimeout(session.timer);
    try {
      await onProgress(5, session.edit ? 'Membaca gambar edit' : 'Menyiapkan stiker');
      if (!session.edit) {
        const result = await applyStickerMetadata(session.media.path);
        await onProgress(92, 'Mengirim stiker');
        await send(result, session.audio, { isAnimated: session.animated });
        await onProgress(100, 'Selesai');
        this.sessions.delete(jid);
        await cleanupFiles(session.files);
        return true;
      }
      const raw = { raw: { width: session.width, height: session.height, channels: 4 } };
      const layers = session.edits?.length
        ? session.edits.map((item) => item.overlay)
        : [await extractOverlay(session.reference, session.edit.path, session.width, session.height)];
      let overlay = layers[0];
      for (const layer of layers.slice(1)) {
        const png = await sharp(layer, raw).png().toBuffer();
        overlay = await sharp(overlay, raw).composite([{ input: png, left: 0, top: 0 }]).raw().toBuffer();
      }
      await onProgress(20, session.animated ? 'Menyiapkan frame animasi' : 'Menyiapkan gambar');
      const decoded = await decodeStickerFrames(session.media.path);
      const dims = { width: session.width, height: session.height };
      let result;
      for (const [index, preset] of PRESETS.entries()) {
        await onProgress(20 + Math.round(index * 13), `Membuat stiker (${preset.canvas}px)`);
        const rendered = session.animated
          ? await renderSticker(decoded, overlay, preset, dims)
          : await renderStaticSticker(decoded, overlay, preset, dims);
        if (rendered.length > MAX_BYTES) continue;
        result = await applyStickerMetadata(rendered);
        if (result.length <= MAX_BYTES) break;
      }
      if (!result || result.length > MAX_BYTES) throw new UserInputError('Stiker hasil masih terlalu besar untuk WhatsApp. Sederhanakan gambar edit lalu coba lagi.');
      await onProgress(92, 'Mengirim stiker');
      await send(result, session.audio, { isAnimated: session.animated });
      await onProgress(100, 'Selesai');
      this.sessions.delete(jid);
      await cleanupFiles(session.files);
      return true;
    } finally {
      session.busy = false;
      if (this.has(jid)) this.touch(session);
    }
  }
}

async function renderStaticSticker(decoded, overlay, preset, dims = { width: CANVAS, height: CANVAS }) {
  const [frame] = decoded.frames;
  const out = fitStickerDimensions(decoded.width, decoded.height, preset.canvas);
  const overlayPng = await sharp(overlay, { raw: { width: dims.width, height: dims.height, channels: 4 } })
    .resize(out.width, out.height, { fit: 'fill' }).png().toBuffer();
  return sharp(frame.data, { raw: { width: decoded.width, height: decoded.height, channels: 4 } })
    .resize(out.width, out.height, { fit: 'fill' })
    .composite([{ input: overlayPng, left: 0, top: 0 }])
    .webp({ quality: preset.quality, alphaQuality: 100, effort: 5 }).toBuffer();
}

async function previewFrame(data, srcWidth, srcHeight, outWidth = CANVAS, outHeight = CANVAS) {
  return sharp(data, { raw: { width: srcWidth, height: srcHeight, channels: 4 } })
    .resize(outWidth, outHeight, { fit: 'fill' })
    .flatten({ background: '#ffffff' })
    .ensureAlpha().raw().toBuffer();
}

export async function extractOverlay(reference, editPath, width = CANVAS, height = CANVAS) {
  const edited = await sharp(editPath).rotate().resize(width, height, { fit: 'fill' })
    .flatten({ background: '#ffffff' }).ensureAlpha().raw().toBuffer();
  const rawInfo = { raw: { width, height, channels: 4 } };
  const [softReference, softEdited] = await Promise.all([
    sharp(reference, rawInfo).blur(0.8).raw().toBuffer(),
    sharp(edited, rawInfo).blur(0.8).raw().toBuffer()
  ]);
  const overlay = Buffer.alloc(width * height * 4);
  let changed = 0;
  let referenceFeatures = 0;
  let matchingFeatures = 0;
  const pixels = width * height;
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const i = pixel * 4;
    const red = Math.abs(softEdited[i] - softReference[i]);
    const green = Math.abs(softEdited[i + 1] - softReference[i + 1]);
    const blue = Math.abs(softEdited[i + 2] - softReference[i + 2]);
    if (Math.min(softReference[i], softReference[i + 1], softReference[i + 2]) < 225) {
      referenceFeatures += 1;
      if (Math.max(red, green, blue) < 42) matchingFeatures += 1;
    }
    // WhatsApp commonly re-encodes edited images as JPEG. Ignore small color
    // differences around the reference art so compression is not a new layer.
    if (Math.max(red, green, blue) < 42 || red + green + blue < 70) continue;
    edited.copy(overlay, i, i, i + 3);
    overlay[i + 3] = 255;
    changed += 1;
  }
  if ((referenceFeatures > 100 && matchingFeatures < referenceFeatures * 0.2) || changed > pixels * 0.65) {
    throw new UserInputError('Gambar tidak cocok dengan kanvas sesi ini; gambar dilewati.');
  }
  if (changed < 4) throw new UserInputError('Tidak ada perubahan yang terlihat pada gambar edit. Tambahkan teks, coretan, atau gambar lalu kirim lagi.');
  return overlay;
}

async function renderSticker(decoded, overlay, preset, dims = { width: CANVAS, height: CANVAS }) {
  const out = fitStickerDimensions(decoded.width, decoded.height, preset.canvas);
  const overlayPng = await sharp(overlay, {
    raw: { width: dims.width, height: dims.height, channels: 4 }
  }).resize(out.width, out.height, { fit: 'fill' }).png().toBuffer();
  const frames = [];
  const stride = Math.min(preset.stride, decoded.frames.length - 1);
  for (let index = 0; index < decoded.frames.length; index += stride) {
    const source = decoded.frames[index];
    const delay = decoded.frames.slice(index, index + stride).reduce((sum, frame) => sum + frame.delay, 0);
    const image = await sharp(source.data, { raw: { width: decoded.width, height: decoded.height, channels: 4 } })
      .resize(out.width, out.height, { fit: 'fill' })
      .composite([{ input: overlayPng, left: 0, top: 0 }])
      .webp({ quality: preset.quality, alphaQuality: 100, effort: 5 }).toBuffer();
    frames.push(await webp.Image.generateFrame({ buffer: image, delay, x: 0, y: 0, blend: false, dispose: false }));
  }
  if (frames.length < 2) throw new UserInputError('Animasi sumber terlalu pendek untuk dibuat menjadi stiker bergerak.');
  return webp.Image.save(null, { width: out.width, height: out.height, frames, bgColor: [0, 0, 0, 0], loops: 0 });
}
