// Sambung kata: the rules only. No WhatsApp, no timers; src/commands/game.js sends the messages and
// keeps the clock.

export const MAX_PLAYERS = 6;
export const MIN_PLAYERS = 1;
export const START_LIVES = 3;
// Correct answers until a game has reached its hardest setting.
export const RAMP_WORDS = 30;

// seconds: turn length, first -> last. chances: weight of a 1/2/3 letter prefix, first -> last.
// minWords: how many unused words a prefix must still have before a player is given it.
export const MODES = {
  easy: { label: 'Easy', seconds: [30, 15], chances: [[90, 10, 0], [40, 50, 10]], minWords: 30 },
  normal: { label: 'Normal', seconds: [25, 10], chances: [[70, 28, 2], [15, 50, 35]], minWords: 15 },
  hard: { label: 'Hard', seconds: [20, 7], chances: [[30, 50, 20], [0, 35, 65]], minWords: 5 }
};

export function difficulty(mode, correctWords) {
  const { seconds, chances } = MODES[mode];
  const progress = Math.min(1, correctWords / RAMP_WORDS);
  const between = (from, to) => from + (to - from) * progress;
  return {
    seconds: Math.round(between(...seconds)),
    chances: chances[0].map((from, index) => between(from, chances[1][index]))
  };
}

// The word typed as an answer, or null when the message is chat (several words, numbers, emoji, "p").
export function answerWord(text) {
  const word = String(text || '').trim().replace(/^[*_~"'`]+|[*_~"'`.,!?]+$/g, '').toLowerCase();
  return word.length >= 3 && word.length <= 40 && /^[a-z]+(?:-[a-z]+)*$/.test(word) ? word : null;
}

export class WordIndex {
  constructor(words) {
    this.words = [...words];
    this.set = new Set(this.words);
    this.counts = new Map();
    for (const word of this.words) for (const prefix of prefixesOf(word)) this.counts.set(prefix, (this.counts.get(prefix) || 0) + 1);
  }

  has(word) { return this.set.has(word); }
}

// The prefixes a word can answer: it must be longer than the prefix itself.
function prefixesOf(word) {
  return [1, 2, 3].filter((size) => word.length > size).map((size) => word.slice(0, size)).filter((prefix) => !prefix.includes('-'));
}

export class WordGame {
  constructor({ mode = 'normal', random = Math.random } = {}) {
    this.mode = mode;
    this.random = random;
    this.phase = 'lobby';
    this.players = [];
    this.used = new Set();
    this.usedCounts = new Map();
    this.turn = null;
    this.outCount = 0;
  }

  alive() { return this.players.filter((player) => !player.out); }

  // player: { jid, ... }; the caller decides whether this person already joined.
  join(player) {
    if (this.phase !== 'lobby') return 'started';
    if (this.players.length >= MAX_PLAYERS) return 'full';
    this.players.push(Object.assign(player, { lives: START_LIVES, words: 0, longest: '', out: 0 }));
    return 'ok';
  }

  // In the lobby the player is dropped; in a running game they lose their place like any other loser.
  leave(player) {
    if (this.phase === 'lobby') {
      this.players = this.players.filter((item) => item !== player);
      return;
    }
    if (this.phase !== 'playing' || player.out) return;
    this.eliminate(player);
    if (this.phase === 'playing' && this.turn.player === player) this.nextTurn(this.randomPrefix());
  }

  start(index) {
    this.index = index;
    // Alone, the game runs until the lives are gone; otherwise until one player is left.
    this.solo = this.players.length === 1;
    this.phase = 'playing';
    this.setTurn(this.players[0], this.randomPrefix(1));
  }

  // 'ok' | 'prefix' | 'used' | 'unknown'. A wrong answer costs nothing: only the clock takes lives.
  answer(word) {
    const { turn } = this;
    const status = !word.startsWith(turn.prefix) ? 'prefix'
      : this.used.has(word) ? 'used'
        : word.length <= turn.prefix.length || !this.index.has(word) ? 'unknown' : 'ok';
    if (status !== 'ok') return { status, player: turn.player };
    const { player } = turn;
    this.used.add(word);
    for (const prefix of prefixesOf(word)) this.usedCounts.set(prefix, (this.usedCounts.get(prefix) || 0) + 1);
    player.words++;
    if (word.length > player.longest.length) player.longest = word;
    const suffix = this.suffixOf(word);
    this.nextTurn(suffix || this.randomPrefix());
    return { status, player, freshPrefix: !suffix };
  }

  loseLife() {
    const { player } = this.turn;
    player.lives--;
    if (player.lives <= 0) this.eliminate(player);
    // A fresh prefix: one nobody can answer must not knock out the whole group.
    if (this.phase === 'playing') this.nextTurn(this.randomPrefix());
    return player;
  }

  eliminate(player) {
    player.out = ++this.outCount;
    if (this.alive().length <= (this.solo ? 0 : 1)) this.phase = 'over';
  }

  // Winner first, then everyone else from the last one out to the first.
  ranking() {
    return [...this.players].sort((a, b) => (b.out || Infinity) - (a.out || Infinity));
  }

  nextTurn(prefix) {
    const from = this.players.indexOf(this.turn.player);
    for (let step = 1; step <= this.players.length; step++) {
      const player = this.players[(from + step) % this.players.length];
      if (!player.out) return this.setTurn(player, prefix);
    }
    return null;
  }

  setTurn(player, prefix) {
    this.turn = { player, prefix, seconds: difficulty(this.mode, this.used.size).seconds };
    return this.turn;
  }

  unused(prefix) { return (this.index.counts.get(prefix) || 0) - (this.usedCounts.get(prefix) || 0); }

  playable(prefix) { return !prefix.includes('-') && this.unused(prefix) >= MODES[this.mode].minWords; }

  prefixSize() {
    const { chances } = difficulty(this.mode, this.used.size);
    let roll = this.random() * chances.reduce((sum, chance) => sum + chance, 0);
    for (const [index, chance] of chances.entries()) {
      if (roll < chance) return index + 1;
      roll -= chance;
    }
    return chances.length;
  }

  // The end of the word that the next player continues, shortened while too few words are left for it.
  suffixOf(word) {
    for (let size = this.prefixSize(); size >= 1; size--) {
      const suffix = word.slice(-size);
      if (this.playable(suffix)) return suffix;
    }
    return null;
  }

  randomPrefix(maxSize = this.prefixSize()) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const word = this.index.words[Math.floor(this.random() * this.index.words.length)];
      for (let size = maxSize; size >= 1; size--) if (this.playable(word.slice(0, size))) return word.slice(0, size);
    }
    return [...this.index.counts.keys()].filter((prefix) => prefix.length === 1)
      .reduce((best, prefix) => (this.unused(prefix) > this.unused(best) ? prefix : best));
  }
}
