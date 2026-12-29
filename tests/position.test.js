import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  START_FEN, EMPTY_FEN, parseFen, toFen, normalizeFen, withPieces, withTurn, materialError, positionError,
  legalMoves, applyMove, applyUci, gameStatus, castleAllowed, kingSquare,
} from '../renderer/lib/position.js';

test('start position round-trips', () => {
  assert.equal(toFen(parseFen(START_FEN)), START_FEN);
  assert.equal(normalizeFen(EMPTY_FEN), EMPTY_FEN);
});

test('placement-only FEN gets defaults', () => {
  assert.equal(normalizeFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR'), 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1');
});

test('EPD operations are ignored when importing a position', () => {
  const epd = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq -';
  assert.equal(normalizeFen(epd + ' bm Nf6;'), epd + ' 0 1');
  assert.equal(normalizeFen(epd + ' bm Nf6; id "test position";'), epd + ' 0 1');
  assert.equal(normalizeFen(epd + ' c0;'), epd + ' 0 1');
  assert.equal(normalizeFen(epd + ' 14'), epd + ' 14 1');
  assert.equal(normalizeFen(epd + ' 14 20'), epd + ' 14 20');
  assert.throws(() => normalizeFen(epd + ' nope 20'), /bad move counters/);
  assert.throws(() => normalizeFen(epd + ' 14 nope'), /bad move counters/);
  assert.throws(() => normalizeFen(epd + ' 14 20 30'), /too many fields/);
  assert.throws(() => normalizeFen(epd + ' bm Nf6'), /bad move counters/);
  assert.throws(() => normalizeFen('8/8/8/8/8/8/8 w - - bm Nf6;'), /8 ranks/);
});

test('rejects malformed FENs', () => {
  assert.throws(() => parseFen('8/8/8/8/8/8/8'), /8 ranks/);
  assert.throws(() => parseFen('ppppppppp/7/8/8/8/8/8/8 w - - 0 1'), /8 squares/);
  assert.throws(() => parseFen('9/8/8/8/8/8/8/8 w - - 0 1'));
  assert.throws(() => parseFen('8/8/8/8/8/8/8/8 x - - 0 1'), /side to move/);
  assert.throws(() => parseFen('8/8/8/8/8/8/8/8 w KX - 0 1'), /castling/);
  assert.throws(() => parseFen('8/8/8/8/8/8/8/8 w - e5 0 1'), /en passant/);
  assert.throws(() => parseFen('hello world'));
});

test('castling rights need king and rook at home', () => {
  const pos = parseFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQ1BNR w KQkq - 0 1');
  assert.equal(castleAllowed(pos, 'K'), false);
  assert.equal(toFen(pos).split(' ')[2], 'kq');
});

test('en passant square kept only when a capture is possible', () => {
  // 1.e4: no black pawn can capture on e3
  assert.equal(normalizeFen('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1').split(' ')[3], '-');
  // black pawn on d4 can capture on e3
  assert.equal(normalizeFen('rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 3').split(' ')[3], 'e3');
  // wrong rank for the side to move
  assert.equal(normalizeFen('rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR w KQkq e3 0 3').split(' ')[3], '-');
});

test('withPieces copies and clears en passant', () => {
  const pos = parseFen(START_FEN);
  const next = withPieces(pos, { e2: null, e4: 'wP' });
  assert.equal(pos.board[52], 'wP', 'original untouched');
  assert.equal(toFen(next), 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1');
});

test('editing pieces resets the fifty-move counter', () => {
  const pos = parseFen('4k3/8/8/8/8/8/3R4/4K3 w - - 92 60');
  const next = withPieces(pos, { d2: 'wQ' });
  assert.equal(pos.half, 92, 'original untouched');
  assert.equal(toFen(next), '4k3/8/8/8/8/8/3Q4/4K3 w - - 0 60');
});

test('switching sides resets the fifty-move counter but keeps the move number', () => {
  const fen = '4k3/8/8/8/8/8/3R4/4K3 w - - 92 60';
  const pos = parseFen(fen);
  const next = withTurn(pos, 'b');
  assert.equal(toFen(pos), fen, 'original untouched');
  assert.equal(toFen(next), '4k3/8/8/8/8/8/3R4/4K3 b - - 0 60');
});

test('material limits match what Stockfish accepts', () => {
  const seventeen = parseFen('rnbqkbnr/pppppppp/8/8/Q7/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  assert.match(materialError(seventeen), /more than 16 pieces/);
  const extraQueen = parseFen('rnbqkbnr/pppppppp/8/8/Q7/8/PPPPPPPP/R1BQKBNR w KQkq - 0 1');
  assert.match(materialError(extraQueen), /too many extra pieces/);
  const promoted = parseFen('rnbqkbnr/pppppppp/8/8/Q7/8/1PPPPPPP/RNBQKBNR w KQkq - 0 1');
  assert.equal(materialError(promoted), null);
  const ninePawns = parseFen('rnbqkbnr/pppppppp/8/8/P7/8/PPPPPPPP/R1BQKBNR w KQkq - 0 1');
  assert.match(materialError(ninePawns), /more than 8 pawns/);
});

test('position errors', () => {
  assert.equal(positionError(parseFen(START_FEN)), null);
  assert.match(positionError(parseFen(EMPTY_FEN)), /king/i);
  // Black king in check while White is to move
  assert.match(positionError(parseFen('4k3/4R3/8/8/8/8/8/4K3 w - - 0 1')), /Black is in check/);
  assert.match(positionError(parseFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNP w - - 0 1')), /./);
});

test('legal moves and move application', () => {
  assert.equal(legalMoves(START_FEN).length, 20);
  assert.equal(legalMoves(START_FEN, 'g1').length, 2);
  assert.deepEqual(legalMoves('not a fen'), []);
  const e4 = applyMove(START_FEN, { from: 'e2', to: 'e4' });
  assert.equal(e4.san, 'e4');
  assert.equal(e4.uci, 'e2e4');
  assert.equal(applyMove(START_FEN, { from: 'e2', to: 'e5' }), null);
  const promo = applyUci('8/P6k/8/8/8/8/8/K7 w - - 0 1', 'a7a8n');
  assert.equal(promo.san, 'a8=N');
  assert.equal(promo.uci, 'a7a8n');
});

test('game status', () => {
  const mate = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
  assert.equal(gameStatus(mate).checkmate, true);
  assert.equal(gameStatus('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').stalemate, true);
  assert.equal(gameStatus(START_FEN).over, false);
  assert.equal(gameStatus('garbage').valid, false);
  assert.equal(kingSquare(parseFen(START_FEN), 'b'), 'e8');
});

const SHUFFLE = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];

test('threefold repetition needs the moves of the game', () => {
  const twice = gameStatus(START_FEN, SHUFFLE);
  assert.equal(twice.repetition, false);
  const thrice = gameStatus(START_FEN, [...SHUFFLE, ...SHUFFLE]);
  assert.equal(thrice.repetition, true);
  assert.equal(thrice.turn, 'w');
  assert.equal(thrice.over, false, 'a draw that has to be claimed does not end the game');
  assert.equal(gameStatus(START_FEN, [...SHUFFLE, ...SHUFFLE, 'e2e4']).repetition, false);
});

test('fifty-move rule counts the halfmove clock of the start position', () => {
  const fen = '4k3/8/8/8/8/8/4P3/R3K3 w - - 99 80';
  assert.equal(gameStatus(fen).fiftyMoves, false);
  assert.equal(gameStatus(fen, ['a1a2']).fiftyMoves, true);
  assert.equal(gameStatus(fen, ['e2e4']).fiftyMoves, false, 'a pawn move resets the clock');
  assert.equal(gameStatus(fen, ['a1a2']).over, false);
});

test('status after the moves is that of the reached position', () => {
  const mated = gameStatus(START_FEN, ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
  assert.equal(mated.checkmate, true);
  assert.equal(gameStatus('8/P6k/8/8/8/8/8/4K3 w - - 0 1', ['a7a8n']).insufficient, true);
});
