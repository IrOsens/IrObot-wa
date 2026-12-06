import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { instagramPostUrl, isSocialUrl, parseStartTime, startTimeFromArgs, withInstagramStickerMedia, withSocialAudio, withSocialDownload, withSocialClip, clipStartFromArgs, ensureYtdlp } from '../src/socialAudio.js';

test('isSocialUrl recognises social media hosts only', () => {
  assert.equal(isSocialUrl('https://vt.tiktok.com/ZS123/'), true);
  assert.equal(isSocialUrl('https://www.instagram.com/reel/abc/'), true);
  assert.equal(isSocialUrl('https://youtu.be/xyz'), true);
  assert.equal(isSocialUrl('https://x.com/a/status/1'), true);
  assert.equal(isSocialUrl('https://example.com/song.mp3'), false);
  assert.equal(isSocialUrl('https://nottiktok.com/x'), false);
  assert.equal(isSocialUrl('bukan url'), false);
});

test('start time parsing', () => {
  assert.equal(parseStartTime('1:05'), 65);
  assert.equal(parseStartTime('0:01:05'), 65);
  assert.equal(parseStartTime('90'), 90);
  assert.equal(parseStartTime('1m5s'), 65);
  assert.equal(parseStartTime('abc'), 0);
  assert.equal(startTimeFromArgs('https://youtu.be/x 1:30', 'https://youtu.be/x'), 90);
  assert.equal(startTimeFromArgs('https://youtu.be/x', 'https://youtu.be/x'), 0);
});

test('withSocialAudio removes the download folder after success and failure', async () => {
  let dir = null;
  const run = async (command, args) => {
    const output = args[args.indexOf('-o') + 1];
    dir = path.dirname(output);
    await fs.writeFile(output.replace('%(ext)s', 'm4a'), 'audio');
    await fs.writeFile(path.join(dir, 'leftover.part'), 'x');
    assert.ok(args.includes('--download-sections'));
    assert.equal(args.at(-1), 'https://vt.tiktok.com/x');
    return { stdout: '', stderr: '' };
  };
  const tools = { ytdlp: '/bin/yt-dlp', ffmpeg: '/bin/ffmpeg' };
  const result = await withSocialAudio(tools, 'https://vt.tiktok.com/x', { run, startSec: 5 }, async (media) => {
    assert.equal(path.extname(media.path), '.m4a');
    assert.equal(await fs.readFile(media.path, 'utf8'), 'audio');
    return 'ok';
  });
  assert.equal(result, 'ok');
  await assert.rejects(fs.access(dir));

  await assert.rejects(
    withSocialAudio(tools, 'https://vt.tiktok.com/x', { run }, async () => { throw new Error('convert gagal'); }),
    /convert gagal/
  );
  await assert.rejects(fs.access(dir));

  const failing = async (command, args) => {
    dir = path.dirname(args[args.indexOf('-o') + 1]);
    const invocation = 'yt-dlp --socket-timeout 20';
    throw Object.assign(new Error(`Command failed: ${invocation}`), {
      cmd: invocation, stderr: 'ERROR: Private video. Sign in'
    });
  };
  await assert.rejects(withSocialAudio(tools, 'https://vt.tiktok.com/x', { run: failing }, async () => {}), /privat/);
  await assert.rejects(fs.access(dir));
  const none = { find: async () => null, install: async () => null };
  await assert.rejects(withSocialAudio({}, 'https://vt.tiktok.com/x', { ytdlp: none }, async () => {}), /yt-dlp belum terpasang/);
  const later = {};
  await ensureYtdlp(later, { find: async () => '/home/x/.local/bin/yt-dlp', install: async () => null });
  assert.equal(later.ytdlp, '/home/x/.local/bin/yt-dlp', 'found after startup without restart');
  const installed = {};
  await ensureYtdlp(installed, { find: async () => null, install: async () => '/new/yt-dlp' });
  assert.equal(installed.ytdlp, '/new/yt-dlp');
});

test('withSocialDownload returns every photo/video with the title and cleans up', async () => {
  let dir = null;
  const run = async (command, args) => {
    const output = args[args.indexOf('-o') + 1];
    dir = path.dirname(output);
    await fs.writeFile(path.join(dir, '01.jpg'), 'a');
    await fs.writeFile(path.join(dir, '02.mp4'), 'b');
    await fs.writeFile(path.join(dir, '03.part'), 'c');
    return { stdout: 'kreator\tJudul video\n', stderr: '' };
  };
  const result = await withSocialDownload({ ytdlp: '/bin/yt-dlp' }, 'https://www.instagram.com/p/x/', { run }, async (data) => {
    assert.deepEqual(data.files.map((file) => file.kind), ['image', 'video']);
    return data;
  });
  assert.equal(result.title, 'Judul video');
  assert.equal(result.uploader, 'kreator');
  await assert.rejects(fs.access(dir));

  const empty = async (command, args) => { dir = path.dirname(args[args.indexOf('-o') + 1]); return { stdout: '' }; };
  await assert.rejects(withSocialDownload({ ytdlp: '/bin/yt-dlp' }, 'https://youtu.be/x', { run: empty }, async () => {}), /Tidak ada video/);
  await assert.rejects(fs.access(dir));
});

test('withSocialClip downloads a small video section and always removes it', async () => {
  let dir = null;
  const run = async (command, args) => {
    const output = args[args.indexOf('-o') + 1];
    dir = path.dirname(output);
    await fs.writeFile(output.replace('%(ext)s', 'mp4'), 'video');
    assert.match(args[args.indexOf('-f') + 1], /height<=480/);
    assert.equal(args[args.indexOf('--download-sections') + 1], '*65-77');
    return { stdout: '', stderr: '' };
  };
  const result = await withSocialClip({ ytdlp: '/bin/yt-dlp' }, 'https://youtu.be/x', { run, startSec: 65 }, async (media) => {
    assert.equal(media.type, 'videoMessage');
    assert.equal(media.mimetype, 'video/mp4');
    return 'sticker';
  });
  assert.equal(result, 'sticker');
  await assert.rejects(fs.access(dir));
  const image = async (command, args) => { const output = args[args.indexOf('-o') + 1]; dir = path.dirname(output); await fs.writeFile(output.replace('%(ext)s', 'jpg'), 'x'); return {}; };
  await assert.rejects(withSocialClip({ ytdlp: '/bin/yt-dlp' }, 'https://youtu.be/x', { run: image }, async () => {}), /bukan video/);
  await assert.rejects(fs.access(dir));
});

test('clipStartFromArgs only takes clock-like times', () => {
  const url = 'https://youtu.be/x';
  assert.deepEqual(clipStartFromArgs(`${url} 1:05`, url), { startSec: 65, word: '1:05' });
  assert.deepEqual(clipStartFromArgs(`${url} 30s q=80`, url), { startSec: 30, word: '30s' });
  assert.deepEqual(clipStartFromArgs(`${url} Paket 2026`, url), { startSec: 0, word: '' });
});

test('Instagram sticker posts download photo and video items in carousel order', async () => {
  const post = instagramPostUrl('http://instagram.com/user/p/Ab-C/?img_index=2#cover');
  assert.deepEqual(post, { kind: 'p', url: 'https://www.instagram.com/p/Ab-C/' });
  assert.equal(instagramPostUrl('https://instagram.com.example/p/x/'), null);
  let dir;
  const run = async (command, args) => {
    assert.equal(command, 'yt-dlp');
    assert.equal(args.at(-1), post.url);
    assert.equal(args[args.indexOf('--playlist-items') + 1], '1-10');
    assert.ok(args.includes('--write-thumbnail'));
    assert.ok(!args.includes('--download-sections'));
    dir = path.dirname(args[args.indexOf('-o') + 1]);
    for (const name of ['10.jpg', '02.jpg', '02.mp4', '01.jpg', '03.jpg']) {
      await fs.writeFile(path.join(dir, name), 'media');
    }
    throw Object.assign(new Error('No video formats found!'), { code: 1, stdout: '1:photo\n2:h264\n3:h264\n10:photo\n' });
  };
  await withInstagramStickerMedia({ ytdlp: 'yt-dlp' }, post, { run, instagramCookies: '' }, async (files) => {
    assert.deepEqual(files.map(({ path: file }) => path.basename(file)), ['01.jpg', '02.mp4', '10.jpg']);
  });
  await assert.rejects(fs.access(dir));
});

test('Instagram Reel uses a native download and only retries download failures', async () => {
  const post = instagramPostUrl('https://www.instagram.com/reel/DhcJfoevxYF/?knvt=b2FiZTQxY2c4YnF0');
  assert.equal(post.url, 'https://www.instagram.com/reel/DhcJfoevxYF/');
  const calls = [];
  const run = async (command, args) => {
    calls.push(command);
    assert.equal(args.at(-1), post.url);
    if (command === 'yt-dlp') {
      assert.ok(!args.includes('--download-sections'));
      throw Object.assign(new Error('timeout'), { killed: true });
    }
    const dir = args[args.indexOf('--directory') + 1];
    await fs.writeFile(path.join(dir, '1.x.mp4'), 'video');
    return {};
  };
  const tools = { galleryDl: 'gallery-dl', ytdlp: 'yt-dlp' };
  const use = async (files) => assert.equal(files[0].kind, 'video');
  await withInstagramStickerMedia(tools, post, { run, instagramCookies: '' }, use);
  assert.deepEqual(calls, ['yt-dlp', 'gallery-dl']);
  calls.length = 0;
  await assert.rejects(withInstagramStickerMedia(tools, post, { run, instagramCookies: '' }, () => {
    throw new Error('failed after download');
  }), /failed after download/);
  assert.deepEqual(calls, ['yt-dlp', 'gallery-dl']);
});
