import { test } from 'node:test';
import assert from 'node:assert/strict';
import { START_FEN, applyUci } from '../renderer/lib/position.js';
import * as G from '../renderer/lib/game.js';

const mv = (game, uci) => applyUci(G.currentFen(game), uci);

test('playing, navigating and branching', () => {
  let g = G.newGame();
  g = G.play(g, mv(g, 'e2e4'));
  g = G.play(g, mv(g, 'e7e5'));
  g = G.play(g, mv(g, 'g1f3'));
  assert.equal(g.moves.length, 3);
  assert.equal(g.ply, 3);

  const back = G.goTo(g, 1);
  assert.equal(G.currentFen(back), g.moves[0].fen);
  assert.equal(back.moves.length, 3, 'navigation keeps the line');

  // Replaying the next move of the line keeps the rest of it.
  const same = G.play(back, mv(back, 'e7e5'));
  assert.equal(same.moves.length, 3);
  assert.equal(same.ply, 2);

  // A different move cuts the old continuation.
  const branch = G.play(back, mv(back, 'c7c5'));
  assert.equal(branch.moves.length, 2);
  assert.equal(branch.moves[1].san, 'c5');

  assert.equal(G.goTo(g, 99).ply, 3);
  assert.equal(G.goTo(g, -4).ply, 0);
  assert.equal(G.fenAt(g, 0), START_FEN);
  assert.equal(G.moveAt(g, 0), null);
});

test('playLine stops at the first illegal move', () => {
  const g = G.playLine(G.newGame(), ['e2e4', 'e7e5', 'e1e3', 'g1f3']);
  assert.deepEqual(g.moves.map(m => m.san), ['e4', 'e5']);
});

test('move numbers when Black moves first', () => {
  const g = G.newGame('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
  assert.deepEqual(G.moveNumber(g, 0), { no: 1, black: true });
  assert.deepEqual(G.moveNumber(g, 1), { no: 2, black: false });
  const w = G.newGame(START_FEN);
  assert.deepEqual(G.moveNumber(w, 0), { no: 1, black: false });
  assert.deepEqual(G.moveNumber(w, 3), { no: 2, black: true });
});

test('PGN import and export round-trip', () => {
  const pgn = '[Event "Test"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 d5 5. exd5 Na5 *';
  const { game, headers } = G.fromPgn(pgn);
  assert.equal(headers.Event, 'Test');
  assert.equal(game.moves.length, 10);
  assert.equal(game.ply, 10);
  assert.equal(game.start, START_FEN);
  const again = G.fromPgn(G.toPgn(game, { Event: 'Again' })).game;
  assert.deepEqual(again.moves.map(m => m.uci), game.moves.map(m => m.uci));
});

test('PGN with a custom start position', () => {
  const start = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
  const g = G.playLine(G.newGame(start), ['e2e4', 'e8d7']);
  const pgn = G.toPgn(g);
  assert.match(pgn, /\[FEN "4k3\/8\/8\/8\/8\/8\/4P3\/4K3 w - - 0 1"\]/);
  const back = G.fromPgn(pgn).game;
  assert.equal(back.start, start);
  assert.deepEqual(back.moves.map(m => m.san), ['e4', 'Kd7']);
});

test('invalid PGN throws', () => {
  assert.throws(() => G.fromPgn('1. e4 e5 2. Ke3 Ke6 3. Qh5 Kxh5'));
});

test('sanitizeGame rebuilds stored games and drops bad data', () => {
  const g = G.playLine(G.newGame(), ['d2d4', 'g8f6', 'c2c4']);
  const stored = JSON.parse(JSON.stringify({ ...g, ply: 2 }));
  const restored = G.sanitizeGame(stored);
  assert.equal(restored.moves.length, 3);
  assert.equal(restored.ply, 2);

  stored.moves[1].uci = 'g8g1'; // illegal
  assert.equal(G.sanitizeGame(stored).moves.length, 1);
  assert.equal(G.sanitizeGame({ start: 'nope', moves: [] }), null);
  assert.equal(G.sanitizeGame(null), null);
});

test('castling wish survives in a new game', () => {
  const g = G.newGame('4k3/8/8/8/8/8/8/4K3 w - - 0 1', { K: true, Q: false, k: false, q: false });
  assert.equal(g.wish.K, true);
  assert.equal(G.newGame(START_FEN).wish.q, true);
});
