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

const movetext = pgn => pgn.slice(pgn.indexOf('\n\n') + 2).replace(/\n/g, ' ');
const reload = game => G.fromPgn(G.toPgn(game)).game;

test('comments, eval tags and NAGs of the main line survive Copy PGN', () => {
  const { game } = G.fromPgn('1. e4 $1 $14 { [%eval 0.3] [%clk 0:03:00] } e5!? 2. Nf3 {Develops} *');
  assert.equal(movetext(G.toPgn(game)), '1. e4 $1 $14 {[%eval 0.3] [%clk 0:03:00]} e5 $5 2. Nf3 {Develops} *');
  assert.deepEqual(reload(game).moves, game.moves);
});

test('comments before the first move and several comments on one move are kept', () => {
  const pgn = '{Intro} {More} 1. {Still intro} e4 { [%eval 0.2] } { Best by test } e5 * {The end}';
  const { game } = G.fromPgn(pgn);
  assert.equal(movetext(G.toPgn(game)), '{Intro More Still intro} 1. e4 {[%eval 0.2] Best by test} e5 {The end} *');
});

test('variations and their comments are left out', () => {
  const { game } = G.fromPgn('1. e4 (1. d4 $2 {side} {again} (1. c4 ; deeper )\n) d5) {after} e5');
  assert.equal(movetext(G.toPgn(game)), '1. e4 {after} e5 *');
});

test('special characters and line breaks in comments', () => {
  const pgn = '[Event "{not} ; (a comment)"]\n\n1. e4 {two\nlines "q" (x) ; $3 1-0} e5 ; rest {of} line }\n2. Nf3';
  const { game, headers } = G.fromPgn(pgn);
  assert.equal(headers.Event, '{not} ; (a comment)');
  assert.deepEqual(game.moves.map(m => m.comment), ['two lines "q" (x) ; $3 1-0', 'rest {of] line ]', undefined]);
  assert.deepEqual(reload(game).moves, game.moves);
});

test('long comments are wrapped without changing them', () => {
  const comment = `${'word  '.repeat(40)}${'x'.repeat(100)} end`;
  const { game } = G.fromPgn(`1. e4 {${comment}} e5`);
  const pgn = G.toPgn(game);
  assert.ok(pgn.split('\n').every(line => line.length <= 80 || !line.trim().includes(' ')));
  assert.equal(G.fromPgn(pgn).game.moves[0].comment, comment);
});

test('annotated game from a position with Black to move, castling written with zeros', () => {
  const pgn = '[FEN "r3k3/8/8/8/8/8/8/4K2R b Kq - 0 7"]\n\n{Start} 7... 0-0-0 {long} 8. 0-0 $3';
  const { game } = G.fromPgn(pgn);
  assert.match(movetext(G.toPgn(game)), /^\{Start\} 7\. \.\.\. O-O-O \{long\} 8\. O-O \$3 \*$/);
});

test('a comment goes with its move when the move is replaced', () => {
  const { game } = G.fromPgn('{Intro} 1. e4 {one} e5 {two}');
  const back = G.goTo(game, 1);
  assert.match(G.toPgn(G.play(back, mv(back, 'e7e5'))), /\{two\}/);
  const branch = G.play(back, mv(back, 'c7c5'));
  assert.equal(movetext(G.toPgn(branch)), '{Intro} 1. e4 {one} c5 *');
});

test('stored games keep their annotations', () => {
  const { game } = G.fromPgn('{Intro} 1. e4 $1 {one} e5');
  const restored = G.sanitizeGame(JSON.parse(JSON.stringify(game)));
  assert.equal(G.toPgn(restored), G.toPgn(game));

  const bad = { ...game, comment: 5, moves: [{ uci: 'e2e4', comment: {}, nags: ['$1', 'x}', 2] }] };
  assert.equal(movetext(G.toPgn(G.sanitizeGame(bad))), '1. e4 $1 *');
});

test('games that differ only in annotations are told apart', () => {
  const key = pgn => G.notesKey(G.fromPgn(pgn).game);
  assert.notEqual(key('1. e4'), key('1. e4 {a}'));
  assert.notEqual(key('1. e4'), key('1. e4 $1'));
  assert.equal(key('1. e4 {a}'), key('1. e4 {a}'));
});

test('a result of several words does not count as a move', () => {
  const { game, headers } = G.fromPgn('[Result "1/2 - 1/2"]\n\n{Intro} 1. e4 {hi} e5');
  assert.equal(movetext(G.toPgn(game, headers)), '{Intro} 1. e4 {hi} e5 1/2 - 1/2');
});
