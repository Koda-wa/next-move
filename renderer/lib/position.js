// Board positions: FEN parsing and writing, validation, and legal-move helpers.
import { Chess, validateFen } from '../vendor/chess.js';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const EMPTY_FEN = '8/8/8/8/8/8/8/8 w - - 0 1';
export const FILES = 'abcdefgh';
export const RIGHTS = ['K', 'Q', 'k', 'q'];

export const squareIndex = sq => (8 - Number(sq[1])) * 8 + FILES.indexOf(sq[0]);
export const squareName = i => FILES[i % 8] + (8 - Math.floor(i / 8));

const PIECES = 'pnbrqkPNBRQK';

/**
 * Parses a FEN or EPD into { board, turn, castle, ep, half, full }.
 * board holds 64 entries (a8 first) such as 'wK', 'bP' or null.
 * Only the piece placement is required; missing fields get their usual defaults.
 */
export function parseFen(text) {
  const parts = String(text).trim().split(/\s+/);
  // EPD has the same first four fields, followed by semicolon-terminated operations.
  const operations = parts.slice(4).join(' ');
  if (/^[A-Za-z][A-Za-z0-9_]*(?:\s|;)/.test(operations) && operations.endsWith(';')) parts.length = 4;
  if (parts.length > 6) throw new Error('Invalid FEN: too many fields');
  const [placement = '', turn = 'w', castle = '-', ep = '-', half = '0', full = '1'] = parts;
  const rows = placement.split('/');
  if (rows.length !== 8) throw new Error('Invalid FEN: it needs 8 ranks');
  const board = [];
  for (const row of rows) {
    let width = 0;
    for (const ch of row) {
      if (ch >= '1' && ch <= '8') {
        for (let k = 0; k < Number(ch); k++) board.push(null);
        width += Number(ch);
      } else if (PIECES.includes(ch)) {
        board.push((ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase());
        width++;
      } else {
        throw new Error(`Invalid FEN: unexpected "${ch}"`);
      }
    }
    if (width !== 8) throw new Error('Invalid FEN: every rank needs exactly 8 squares');
  }
  if (turn !== 'w' && turn !== 'b') throw new Error('Invalid FEN: side to move must be w or b');
  if (!/^(-|[KQkq]{1,4})$/.test(castle)) throw new Error('Invalid FEN: bad castling field');
  if (!/^(-|[a-h][36])$/.test(ep)) throw new Error('Invalid FEN: bad en passant square');
  if (!/^\d+$/.test(half) || !/^\d+$/.test(full)) throw new Error('Invalid FEN: bad move counters');
  const rights = {};
  for (const r of RIGHTS) rights[r] = castle.includes(r);
  return { board, turn, castle: rights, ep, half: Number(half), full: Math.max(1, Number(full)) };
}

export const pieceAt = (pos, sq) => pos.board[squareIndex(sq)];

/** True when the king and rook needed for a castling right are on their home squares. */
export function castleAllowed(pos, right) {
  const need = {
    K: [['e1', 'wK'], ['h1', 'wR']], Q: [['e1', 'wK'], ['a1', 'wR']],
    k: [['e8', 'bK'], ['h8', 'bR']], q: [['e8', 'bK'], ['a8', 'bR']],
  }[right];
  return need.every(([sq, p]) => pieceAt(pos, sq) === p);
}

/** Keeps the en passant square only when a capture onto it is actually possible. */
function epSquare(pos, turn) {
  const ep = pos.ep;
  if (!ep || ep === '-') return '-';
  const file = ep[0];
  const [epRank, pawnRank, fromRank, enemy, own] = turn === 'w'
    ? ['6', '5', '7', 'bP', 'wP'] : ['3', '4', '2', 'wP', 'bP'];
  if (ep[1] !== epRank) return '-';
  if (pieceAt(pos, file + pawnRank) !== enemy) return '-';
  if (pieceAt(pos, ep) || pieceAt(pos, file + fromRank)) return '-';
  const f = FILES.indexOf(file);
  const capturer = [f - 1, f + 1].some(c => c >= 0 && c < 8 && pieceAt(pos, FILES[c] + pawnRank) === own);
  return capturer ? ep : '-';
}

/** Writes a FEN. Castling rights that the pieces no longer allow are dropped. */
export function toFen(pos, turn = pos.turn) {
  let placement = '';
  for (let r = 0; r < 8; r++) {
    let empty = 0;
    for (let c = 0; c < 8; c++) {
      const p = pos.board[r * 8 + c];
      if (!p) { empty++; continue; }
      if (empty) { placement += empty; empty = 0; }
      placement += p[0] === 'w' ? p[1] : p[1].toLowerCase();
    }
    if (empty) placement += empty;
    if (r < 7) placement += '/';
  }
  const castle = RIGHTS.filter(r => pos.castle[r] && castleAllowed(pos, r)).join('') || '-';
  return `${placement} ${turn} ${castle} ${epSquare(pos, turn)} ${pos.half} ${pos.full}`;
}

/** Normalises any FEN text (fills defaults, drops impossible rights). Throws on bad input. */
export const normalizeFen = text => toFen(parseFen(text));

export const rightsOf = fen => parseFen(fen).castle;

/** Returns a copy of the position with some squares changed: { e4: 'wQ', d2: null }. */
export function withPieces(pos, changes) {
  const board = pos.board.slice();
  for (const [sq, piece] of Object.entries(changes)) board[squareIndex(sq)] = piece;
  return { ...pos, board, castle: { ...pos.castle }, ep: '-', half: 0 };
}

/** Returns a position with a different side to move. */
export function withTurn(pos, turn) {
  return { ...pos, turn, ep: '-', half: 0 };
}

/** Material that cannot occur in a real game (Stockfish refuses such positions). */
export function materialError(pos) {
  for (const color of ['w', 'b']) {
    const count = t => pos.board.filter(p => p === color + t).length;
    const total = pos.board.filter(p => p && p[0] === color).length;
    const pawns = count('P');
    const promoted = Math.max(0, count('Q') - 1) + Math.max(0, count('R') - 2)
      + Math.max(0, count('B') - 2) + Math.max(0, count('N') - 2);
    const side = color === 'w' ? 'White' : 'Black';
    if (total > 16) return `${side} has more than 16 pieces`;
    if (pawns > 8) return `${side} has more than 8 pawns`;
    if (promoted > 8 - pawns) return `${side} has too many extra pieces for its missing pawns`;
  }
  return null;
}

/** Explains why a position cannot be analysed, or returns null when it is fine. */
export function positionError(pos) {
  const material = materialError(pos);
  if (material) return material;
  const result = validateFen(toFen(pos));
  if (!result.ok) {
    const msg = result.error.replace(/^Invalid FEN: /, '');
    return msg.charAt(0).toUpperCase() + msg.slice(1);
  }
  const other = new Chess();
  other.load(toFen(pos, pos.turn === 'w' ? 'b' : 'w'), { skipValidation: true });
  if (other.inCheck()) {
    const [mover, waiting] = pos.turn === 'w' ? ['White', 'Black'] : ['Black', 'White'];
    return `${waiting} is in check, but it is ${mover} to move`;
  }
  return null;
}

/** Legal moves (chess.js verbose moves) of a valid FEN; [] for invalid ones. */
export function legalMoves(fen, square) {
  try {
    const chess = new Chess(fen);
    return chess.moves(square ? { square, verbose: true } : { verbose: true });
  } catch {
    return [];
  }
}

/**
 * Plays one move. Returns { uci, san, fen, from, to, promotion, captured } or null when illegal.
 * `promotion` must be given for pawn moves to the last rank.
 */
export function applyMove(fen, { from, to, promotion }) {
  let chess;
  try { chess = new Chess(fen); } catch { return null; }
  try {
    const m = chess.move({ from, to, promotion });
    return { uci: m.lan, san: m.san, fen: m.after, from: m.from, to: m.to, promotion: m.promotion, captured: m.captured };
  } catch {
    return null;
  }
}

const uciMove = uci => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });

export const applyUci = (fen, uci) => applyMove(fen, uciMove(uci));

/**
 * Checkmate / stalemate / check and draw information for the position reached from a valid FEN.
 * `moves` (legal UCI moves played from it) is the history that repetitions are counted in.
 * Repetition and the fifty-move rule are draws to claim, so they do not set `over`.
 */
export function gameStatus(fen, moves = []) {
  let chess;
  try { chess = new Chess(fen); } catch { return { valid: false, over: false }; }
  for (const uci of moves) chess.move(uciMove(uci));
  const checkmate = chess.isCheckmate();
  const stalemate = chess.isStalemate();
  return {
    valid: true, turn: chess.turn(), inCheck: chess.inCheck(), checkmate, stalemate,
    insufficient: chess.isInsufficientMaterial(), repetition: chess.isThreefoldRepetition(),
    fiftyMoves: chess.isDrawByFiftyMoves(), over: checkmate || stalemate,
  };
}

/** Square of the king of the side to move (or null). */
export function kingSquare(pos, color) {
  const i = pos.board.indexOf(color + 'K');
  return i < 0 ? null : squareName(i);
}
