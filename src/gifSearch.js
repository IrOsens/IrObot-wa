import { UserInputError } from './errors.js';
import { fetchBuffer, fetchJson, isAllowedUrl } from './remoteMedia.js';

// One GIF search over KLIPY and GIPHY for the Web UI. The browser only ever sees ids: the media
// URLs stay here, so it cannot make the server download anything that was not a search result.
const HOSTS = ['static.klipy.com', 'i.giphy.com', /^media\d*\.giphy\.com$/];
const PER_PAGE = 24;
const SEARCH_TTL_MS = 10 * 60 * 1000;
const SEARCH_MAX = 200;
const ITEMS_MAX = 5000;

const firstAllowed = (...urls) => urls.find((url) => url && isAllowedUrl(url, HOSTS)) || null;

function klipyItems(data) {
  const page = data?.data;
  return {
    more: Boolean(page?.has_next),
    items: (Array.isArray(page?.data) ? page.data : []).filter((item) => item?.file).map(({ id, title, file }) => ({
      id: `k-${id}`, title, provider: 'KLIPY',
      preview: firstAllowed(file.sm?.webp?.url, file.sm?.gif?.url, file.xs?.gif?.url, file.md?.webp?.url),
      video: firstAllowed(file.hd?.mp4?.url, file.md?.mp4?.url, file.sm?.mp4?.url)
    }))
  };
}

function giphyItems(data) {
  const { offset = 0, count = 0, total_count: total = 0 } = data?.pagination || {};
  return {
    more: count > 0 && offset + count < total,
    items: (Array.isArray(data?.data) ? data.data : []).filter((item) => item?.images).map(({ id, title, images }) => ({
      id: `g-${id}`, title, provider: 'GIPHY',
      preview: firstAllowed(images.fixed_width?.webp, images.fixed_height?.webp, images.fixed_width?.url),
      video: firstAllowed(images.original?.mp4, images.fixed_height?.mp4, images.fixed_width?.mp4)
    }))
  };
}

const PROVIDERS = [
  {
    name: 'KLIPY',
    env: 'KLIPY_API_KEY',
    url: (key, query, page) => `https://api.klipy.com/api/v1/${encodeURIComponent(key)}/gifs/search?${new URLSearchParams({ q: query, page, per_page: PER_PAGE, customer_id: 'web', content_filter: 'high' })}`,
    parse: klipyItems
  },
  {
    name: 'GIPHY',
    env: 'GIPHY_API_KEY',
    url: (key, query, page) => `https://api.giphy.com/v1/gifs/search?${new URLSearchParams({ api_key: key, q: query, limit: PER_PAGE, offset: (page - 1) * PER_PAGE, rating: 'pg-13' })}`,
    parse: giphyItems
  }
];

export class GifSearch {
  constructor({ env = process.env, fetchImpl = fetch } = {}) {
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.searches = new Map();
    this.items = new Map();
  }

  providers() { return PROVIDERS.filter(({ env }) => String(this.env[env] || '').trim()); }

  // { items: [{ id, title, provider }], more, configured, failed: [provider names] }
  async search(query, page = 1) {
    const text = String(query || '').trim().slice(0, 100);
    const number = Math.min(50, Math.max(1, Math.trunc(Number(page)) || 1));
    const providers = this.providers();
    if (!providers.length) return { items: [], more: false, configured: false, failed: [] };
    if (!text) throw new UserInputError('Isi kata kunci dulu.');
    const cacheKey = `${number}|${text.toLowerCase()}`;
    const cached = this.searches.get(cacheKey);
    if (cached && Date.now() - cached.at < SEARCH_TTL_MS && cached.result.items.every(({ id }) => this.items.has(id))) return cached.result;

    const settled = await Promise.allSettled(providers.map(async ({ env, url, parse }) =>
      parse(await fetchJson(url(String(this.env[env]).trim(), text, number), { fetchImpl: this.fetchImpl }))));
    const found = settled.map(({ value }) => ({ more: value?.more || false, items: (value?.items || []).filter((item) => /^[kg]-[\w-]{1,64}$/.test(item.id) && item.preview && item.video) }));
    const failed = providers.filter((_, index) => settled[index].status === 'rejected').map(({ name }) => name);
    if (failed.length === providers.length) throw new UserInputError(`Pencarian GIF gagal (${settled.map(({ reason }) => reason.message).join(', ')}).`);

    // Taking turns, so both platforms show up in the first rows.
    const items = [];
    for (let i = 0; i < Math.max(...found.map((part) => part.items.length)); i++) {
      for (const part of found) if (part.items[i]) items.push(part.items[i]);
    }
    for (const item of items) {
      this.items.delete(item.id);
      this.items.set(item.id, item);
    }
    while (this.items.size > ITEMS_MAX) this.items.delete(this.items.keys().next().value);
    const result = {
      items: items.map(({ id, title, provider }) => ({ id, title: String(title || '').slice(0, 120), provider })),
      more: found.some((part) => part.more), configured: true, failed
    };
    if (!failed.length) {
      this.searches.delete(cacheKey);
      this.searches.set(cacheKey, { at: Date.now(), result });
      while (this.searches.size > SEARCH_MAX) this.searches.delete(this.searches.keys().next().value);
    }
    return result;
  }

  // The small picture for the grid, or null for an id that is not a (recent) search result.
  async preview(id) {
    const item = this.items.get(String(id));
    if (!item) return null;
    const media = await fetchBuffer(item.preview, { hosts: HOSTS, maxBytes: 8 * 1024 * 1024, fetchImpl: this.fetchImpl });
    if (!/^image\/(webp|gif|jpeg|png)$/.test(media.mimetype)) throw new Error('Pratinjau bukan gambar.');
    return media;
  }

  async video(id) {
    const item = this.items.get(String(id));
    if (!item) return null;
    return (await fetchBuffer(item.video, { hosts: HOSTS, fetchImpl: this.fetchImpl })).buffer;
  }
}
