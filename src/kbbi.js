import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { UserInputError } from './errors.js';
import { atomicWrite } from './storage.js';

// KBBI data: the word list behind ,game kata (downloaded once, then read from data/) and the
// dictionary lookup behind ,kbbi (unofficial public API, no key).
export const KBBI_WORDS_FILE = path.join(DATA_DIR, 'kbbi-words.txt');
export const KBBI_LIST_URL = 'https://raw.githubusercontent.com/damzaky/kumpulan-kata-bahasa-indonesia-KBBI/20762379ce5fc84ec23e1ec200b37a7af8de3f01/list_1.0.0.txt';
export const KBBI_LIST_SHA256 = '350843cc75ee916b1f882cd339352749d4d79ed0317e945d3926ebe9482a3258';
const KBBI_API_URL = 'https://kbbi.raf555.dev/api/v1/entry/';
const KBBI_SITE_URL = 'https://kbbi.kemendikdasmen.go.id/entri/';
const USER_AGENT = 'Mozilla/5.0 (compatible; kbbi-lookup/1.0)';
const LIST_TIMEOUT_MS = 60_000;
const LOOKUP_TIMEOUT_MS = 10_000;
// A cached file with fewer words than this is damaged and is downloaded again.
const MIN_LIST_WORDS = 50_000;
const MAX_DEFINITIONS = 8;

// Single lowercase words of three letters or more; "kupu-kupu" counts, phrases and affixes do not.
export function filterWords(text) {
  const words = new Set();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const word = raw.trim();
    if (word.length >= 3 && /^[a-z]+(?:-[a-z]+)*$/.test(word)) words.add(word);
  }
  return [...words];
}

export async function fetchWords({ file = KBBI_WORDS_FILE, fetchImpl = fetch, sha256 = KBBI_LIST_SHA256, minWords = MIN_LIST_WORDS } = {}) {
  try {
    const cached = filterWords(await fs.readFile(file, 'utf8'));
    if (cached.length >= minWords) return cached;
  } catch { /* not cached yet */ }
  const response = await fetchImpl(KBBI_LIST_URL, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`KBBI word list: HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(buffer).digest('hex') !== sha256) throw new Error('KBBI word list: checksum mismatch');
  const words = filterWords(buffer.toString('utf8'));
  await atomicWrite(file, words.join('\n'));
  return words;
}

let loading = null;
export function loadWords() {
  loading ??= fetchWords().catch((error) => { loading = null; throw error; });
  return loading;
}

export function parseKbbiQuery(input) {
  const query = String(input || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!query) throw new UserInputError('Format: ,kbbi <kata>');
  if (query.length > 60 || !/^[\p{L}\p{M}][\p{L}\p{M}\d' -]*$/u.test(query)) throw new UserInputError('Kirim satu kata atau istilah saja. Contoh: ,kbbi gembira');
  return query;
}

// null when KBBI has no such entry; throws when the API cannot be reached.
export async function lookupKbbi(query, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`${KBBI_API_URL}${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`KBBI API: HTTP ${response.status}`);
  const data = await response.json();
  return data?.entries?.length ? data : null;
}

export const kbbiLink = (query) => `${KBBI_SITE_URL}${encodeURIComponent(query)}`;

export function formatKbbi(data) {
  const lemma = String(data.lemma || '');
  // Examples write the entry as "--": "-- candu" under makan is "makan candu".
  const spell = (text) => String(text).replace(/--/g, lemma);
  const blocks = [`📖 *${lemma}*`];
  const total = data.entries.reduce((sum, entry) => sum + (entry.definitions?.length || 0), 0);
  let shown = 0;
  for (const entry of data.entries) {
    if (shown >= MAX_DEFINITIONS) break;
    const lines = [`*${entry.entry}*${entry.pronunciation ? ` /${entry.pronunciation}/` : ''}${entry.baseWord ? ` · dari _${entry.baseWord}_` : ''}`];
    for (const [index, item] of (entry.definitions || []).entries()) {
      if (shown >= MAX_DEFINITIONS) break;
      shown++;
      const labels = (item.labels || []).map((label) => label.name).filter(Boolean).join(', ');
      const meaning = item.definition || (item.referencedLemma ? `lihat ${item.referencedLemma}` : '-');
      lines.push(`${index + 1}. ${labels ? `_(${labels})_ ` : ''}${spell(meaning)}`);
      if (item.usageExamples?.length) lines.push(`    contoh: _${spell(item.usageExamples[0])}_`);
    }
    if (entry.nonStandardWords?.length) lines.push(`Bentuk tidak baku: ${entry.nonStandardWords.join(', ')}`);
    blocks.push(lines.join('\n'));
  }
  if (total > shown) blocks.push(`_+${total - shown} arti lain:_ ${kbbiLink(lemma)}`);
  return blocks.join('\n\n');
}
