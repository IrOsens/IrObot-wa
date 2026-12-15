import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PLAYERS, MODES, RAMP_WORDS, WordGame, WordIndex, answerWord, difficulty } from '../src/wordGame.js';

const letters = [...'abcdefghijklmnopqrstuvwxyz'];
// 52 made-up words per letter plus the real ones the tests type.
const words = ['air', 'rumah', 'harimau', 'uang', 'gajah', ...letters.flatMap((a) => letters.flatMap((b) => [`${a}${b}${a}${b}`, `${a}${b}${b}a`]))];
const index = new WordIndex(words);

function started(count = 2, options = {}) {
  const game = new WordGame({ mode: 'easy', random: () => 0, ...options });
  const players = Array.from({ length: count }, (_, i) => ({ jid: `p${i}` }));
  for (const player of players) assert.equal(game.join(player), 'ok');
  game.start(index);
  return { game, players };
}

test('turn length shrinks from the first to the last value of each mode', () => {
  assert.deepEqual(['easy', 'normal', 'hard'].map((mode) => [difficulty(mode, 0).seconds, difficulty(mode, RAMP_WORDS).seconds, difficulty(mode, 500).seconds]),
    [[30, 15, 15], [25, 10, 10], [20, 7, 7]]);
  for (const mode of Object.keys(MODES)) {
    assert.ok(difficulty(mode, RAMP_WORDS).chances[2] > difficulty(mode, 0).chances[2], `${mode}: three letters get more likely`);
  }
});

test('only a single plain word counts as an answer', () => {
  assert.equal(answerWord(' AIR '), 'air');
  assert.equal(answerWord('*Kupu-kupu*!'), 'kupu-kupu');
  for (const text of ['air minum', 'p', 'ok', '123', '😂', '', 'air2']) assert.equal(answerWord(text), null, text);
});

test('a lobby takes six players and no one joins a running game', () => {
  const game = new WordGame({ random: () => 0 });
  for (let i = 0; i < MAX_PLAYERS; i++) assert.equal(game.join({ jid: `p${i}` }), 'ok');
  assert.equal(game.join({ jid: 'late' }), 'full');
  game.leave(game.players[0]);
  assert.equal(game.players.length, MAX_PLAYERS - 1);
  game.start(index);
  assert.equal(game.join({ jid: 'late' }), 'started');
});

test('a correct word passes its ending to the next player and cannot be used again', () => {
  const { game, players } = started();
  assert.equal(game.turn.prefix, 'a');
  assert.deepEqual(game.answer('air'), { status: 'ok', player: players[0], freshPrefix: false });
  assert.equal(game.turn.player, players[1]);
  assert.equal(game.turn.prefix, 'r');
  assert.equal(game.answer('gajah').status, 'prefix');
  assert.equal(game.answer('rqwerty').status, 'unknown');
  game.answer('rumah');
  game.turn.prefix = 'a';
  assert.equal(game.answer('air').status, 'used');
});

test('wrong answers cost nothing; a timeout costs one life and passes the turn', () => {
  const { game, players } = started();
  for (let i = 0; i < 10; i++) game.answer('zzz');
  assert.equal(players[0].lives, 3);
  assert.equal(game.turn.player, players[0]);
  game.loseLife();
  assert.equal(players[0].lives, 2);
  assert.equal(game.turn.player, players[1]);
  game.loseLife();
  assert.equal(players[1].lives, 2);
  assert.equal(game.turn.player, players[0]);
});

test('eliminated players are skipped and ranked in the order they went out', () => {
  const { game, players } = started(3);
  const out = (player) => { while (!player.out) { if (game.turn.player === player) game.loseLife(); else game.nextTurn('a'); } };
  out(players[1]);
  assert.equal(game.phase, 'playing');
  game.nextTurn('a');
  assert.notEqual(game.turn.player, players[1]);
  out(players[0]);
  assert.equal(game.phase, 'over');
  assert.deepEqual(game.ranking(), [players[2], players[0], players[1]]);
});

test('leaving during your own turn moves the turn on; the last one standing wins', () => {
  const { game, players } = started(3);
  game.leave(players[0]);
  assert.equal(game.turn.player, players[1]);
  game.leave(players[2]);
  assert.equal(game.phase, 'over');
  assert.equal(game.ranking()[0], players[1]);
});

test('alone, the game goes on until every life is gone', () => {
  const { game, players } = started(1);
  game.answer('air');
  assert.equal(game.turn.player, players[0]);
  assert.equal(game.turn.prefix, 'r');
  game.loseLife();
  game.loseLife();
  assert.equal(game.phase, 'playing');
  game.loseLife();
  assert.equal(game.phase, 'over');
  assert.equal(players[0].words, 1);
});

test('a prefix always has enough unused words left, through a long game', () => {
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const big = new WordIndex(letters.flatMap((a) => letters.flatMap((b) => [...'abcdeghiklmnoprstu'].flatMap((c) => ['ka', 'nan', 'ri'].map((end) => a + b + c + end)))));
  for (const mode of Object.keys(MODES)) {
    const game = new WordGame({ mode, random });
    game.join({}); game.join({});
    game.start(big);
    const sizes = new Set();
    for (let i = 0; i < 300; i++) {
      const { prefix } = game.turn;
      const left = big.words.filter((word) => word.startsWith(prefix) && word.length > prefix.length && !game.used.has(word));
      assert.ok(left.length >= MODES[mode].minWords, `${mode} ${prefix}: ${left.length}`);
      sizes.add(prefix.length);
      assert.equal(game.answer(left[Math.floor(random() * left.length)]).status, 'ok');
    }
    assert.ok(sizes.size > 1, `${mode}: prefix length varies`);
  }
});
