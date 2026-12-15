import { NEKOS_GENRES, NSFW_GENRES, PURR_GENRES, SFW_GENRES } from './animeGenres.js';
import { UserInputError } from './errors.js';
import { RecentPicks, fetchBuffer, fetchJson, isAllowedUrl } from './remoteMedia.js';

// Random anime pictures/GIFs by genre. nekos.best is asked first; purrbot.site is its backup and
// the only source for NSFW. Neither needs a key.
const HOSTS = ['nekos.best', 'cdn.purrbot.site'];
const RANDOM_WORDS = new Set(['', 'acak', 'random']);
const PURR_TRIES = 5;
const recent = new RecentPicks();

export function resolveGenre(input, { nsfw = false } = {}) {
  const genre = String(input || '').trim().toLowerCase();
  if (RANDOM_WORDS.has(genre)) return nsfw ? null : 'waifu';
  const genres = nsfw ? NSFW_GENRES : SFW_GENRES;
  if (genres.has(genre)) return genre;
  if (!nsfw && NSFW_GENRES.has(genre)) throw new UserInputError(`Genre "${genre}" hanya ada untuk -nsfw.`);
  throw new UserInputError(`Genre${nsfw ? ' NSFW' : ''} "${genre}" tidak ada. Lihat daftarnya dengan ,waifu -list.`);
}

async function fromNekos(genre, key, options) {
  const data = await fetchJson(`https://nekos.best/api/v2/${genre}?amount=20`, options);
  const urls = (data?.results || []).map((item) => item?.url).filter((url) => isAllowedUrl(url, HOSTS));
  if (!urls.length) throw new Error('nekos.best: hasil kosong');
  return recent.pick(key, urls);
}

async function fromPurr(genre, kind, key, options) {
  const formats = PURR_GENRES[kind][genre];
  const seen = [];
  for (let i = 0; i < PURR_TRIES; i++) {
    const format = formats[Math.floor(Math.random() * formats.length)];
    const url = (await fetchJson(`https://api.purrbot.site/v2/img/${kind}/${genre}/${format}`, options))?.link;
    if (!isAllowedUrl(url, HOSTS)) throw new Error('purrbot.site: hasil kosong');
    if (!recent.has(key, url)) return url;
    seen.push(url);
  }
  return recent.pick(key, seen);
}

// { buffer, mimetype, genre }. scope (the chat) keeps the picks of one chat from repeating.
export async function randomAnime({ genre: input = '', nsfw = false, scope = '', fetchImpl = fetch } = {}) {
  const genre = resolveGenre(input, { nsfw }) || [...NSFW_GENRES][Math.floor(Math.random() * NSFW_GENRES.size)];
  const kind = nsfw ? 'nsfw' : 'sfw';
  const key = `${scope}|${kind}|${genre}`;
  const options = { fetchImpl };
  const sources = [
    !nsfw && NEKOS_GENRES.has(genre) && (() => fromNekos(genre, key, options)),
    Object.hasOwn(PURR_GENRES[kind], genre) && (() => fromPurr(genre, kind, key, options))
  ].filter(Boolean);
  let failure;
  for (const source of sources) {
    try {
      const url = await source();
      const media = await fetchBuffer(url, { hosts: HOSTS, fetchImpl });
      recent.add(key, url);
      return { ...media, genre };
    } catch (error) {
      failure = error;
    }
  }
  if (failure instanceof UserInputError) throw failure;
  throw new UserInputError(`Gambar "${genre}" gagal diambil (${failure.message}). Coba lagi sebentar.`);
}
