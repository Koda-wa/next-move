// A game is a start position, one line of moves, and a cursor (ply) into that line.
// Games are immutable: every function returns a new object.
import { Chess } from '../vendor/chess.js';
import { readAnnotations, writeAnnotations } from './annotations.js';
import { START_FEN, applyUci, normalizeFen, rightsOf } from './position.js';

/**
 * @typedef {{ uci: string, san: string, fen: string, from: string, to: string, comment?: string, nags?: string[] }} Move
 * @typedef {{ start: string, moves: Move[], ply: number, wish: Record<string, boolean>, comment?: string }} Game
 * A game's `comment` is the one before its first move.
 * `wish` remembers the castling rights the user asked for while setting up a position,
 * so moving a king or rook away and back during setup does not lose them.
 */

export function newGame(start = START_FEN, wish) {
  return { start, moves: [], ply: 0, wish: { ...(wish ?? rightsOf(start)) } };
}

export const fenAt = (game, ply = game.ply) => (ply <= 0 ? game.start : game.moves[ply - 1].fen);
export const currentFen = game => fenAt(game);
/** The move that led to the given ply (null at the start). */
export const moveAt = (game, ply = game.ply) => (ply > 0 ? game.moves[ply - 1] : null);
export const lineKey = game => `${game.start}|${game.moves.map(m => m.uci).join(' ')}`;
export const notesKey = game => JSON.stringify([game.comment, ...game.moves.map(m => [m.comment, m.nags])]);

/** Plays a move at the cursor. Replaying the next move of the line keeps the rest of the line. */
export function play(game, move) {
  const next = game.moves[game.ply];
  if (next && next.uci === move.uci) return { ...game, ply: game.ply + 1 };
  return { ...game, moves: [...game.moves.slice(0, game.ply), move], ply: game.ply + 1 };
}

/** Plays a sequence of UCI moves from the cursor, stopping at the first illegal one. */
export function playLine(game, ucis) {
  let g = game;
  for (const uci of ucis) {
    const move = applyUci(currentFen(g), uci);
    if (!move) break;
    g = play(g, move);
  }
  return g;
}

export function goTo(game, ply) {
  const clamped = Math.max(0, Math.min(game.moves.length, ply));
  return clamped === game.ply ? game : { ...game, ply: clamped };
}

/** Move number and colour of the i-th move (0-based) of the line. */
export function moveNumber(game, i) {
  const [, turn, , , , full] = game.start.split(' ');
  const offset = turn === 'b' ? 1 : 0;
  return { no: Number(full || 1) + Math.floor((i + offset) / 2), black: (i + offset) % 2 === 1 };
}

/** Builds a game from PGN text (the cursor ends on the last move). Throws on invalid PGN. */
export function fromPgn(text) {
  const { text: bare, intro, notes } = readAnnotations(text);
  const chess = new Chess();
  chess.loadPgn(bare);
  const history = chess.history({ verbose: true });
  const start = history.length ? history[0].before : chess.fen();
  const moves = history.map((m, i) => ({ uci: m.lan, san: m.san, fen: m.after, from: m.from, to: m.to, ...notes[i] }));
  const game = { ...newGame(start), moves, ply: moves.length, ...(intro && { comment: intro }) };
  return { game, headers: chess.getHeaders() };
}

/** Writes the whole line as PGN. */
export function toPgn(game, headers = {}) {
  const chess = new Chess();
  try {
    chess.load(game.start);
  } catch {
    chess.load(game.start, { skipValidation: true });
  }
  for (const [key, value] of Object.entries(headers)) chess.setHeader(key, value);
  for (const m of game.moves) chess.move({ from: m.from, to: m.to, promotion: m.uci[4] });
  const annotated = game.comment || game.moves.some(m => m.comment || m.nags);
  return annotated ? writeAnnotations(chess.pgn(), game.comment, game.moves) : chess.pgn({ maxWidth: 80 });
}

/** The annotations of stored data that are safe to write into a PGN. */
function storedNotes({ comment, nags }) {
  const notes = {};
  if (typeof comment === 'string' && comment && !comment.includes('}')) notes.comment = comment;
  const marks = Array.isArray(nags) ? nags.filter(n => /^\$\d+$/.test(n)) : [];
  if (marks.length) notes.nags = marks;
  return notes;
}

/**
 * Rebuilds a stored game by replaying its moves, so corrupted or outdated data cannot
 * put the board into an impossible state. Returns null when nothing usable is left.
 */
export function sanitizeGame(data) {
  if (!data || typeof data.start !== 'string' || !Array.isArray(data.moves)) return null;
  let start;
  try { start = normalizeFen(data.start); } catch { return null; }
  let game = newGame(start, data.wish && typeof data.wish === 'object' ? data.wish : undefined);
  const { comment } = storedNotes(data);
  if (comment) game = { ...game, comment };
  for (const m of data.moves) {
    if (!m || typeof m.uci !== 'string') break;
    const move = applyUci(currentFen(game), m.uci);
    if (!move) break;
    game = play(game, { ...move, ...storedNotes(m) });
  }
  const ply = Number.isInteger(data.ply) ? data.ply : game.moves.length;
  return goTo(game, ply);
}
