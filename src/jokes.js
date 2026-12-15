import { createHash } from 'node:crypto';
import { UserInputError } from './errors.js';
import { RecentPicks, fetchBuffer } from './remoteMedia.js';

// Jokes bapak-bapak: the API answers with a picture. /api/ is a random one, /api/today the same
// one all day.
const HOST = 'jokesbapak2.reinaldyrafli.com';
const TRIES = 5;
const recent = new RecentPicks({ limit: 30 });

export async function randomJoke({ today = false, scope = '', fetchImpl = fetch } = {}) {
  try {
    for (let attempt = 1; ; attempt++) {
      const joke = await fetchBuffer(`https://${HOST}/api/${today ? 'today' : ''}`, { hosts: [HOST], maxBytes: 8 * 1024 * 1024, fetchImpl });
      if (!joke.mimetype.startsWith('image/')) throw new Error(`${HOST}: bukan gambar`);
      const hash = createHash('sha1').update(joke.buffer).digest('hex');
      if (!today && recent.has(scope, hash) && attempt < TRIES) continue;
      if (!today) recent.add(scope, hash);
      return joke;
    }
  } catch (error) {
    if (error instanceof UserInputError) throw error;
    throw new UserInputError(`Jokes gagal diambil (${error.message}). Coba lagi sebentar.`);
  }
}
