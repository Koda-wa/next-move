// Game review maths, following the formulas lichess publishes for its analysis.

/**
 * Scores are from White's point of view: { cp } in centipawns, { mate } in moves
 * (positive: White mates), or { mate: 0, mated: 'w' | 'b' } for a finished checkmate.
 */

/** Chance (0-100) that White wins, from a White-POV score. */
export function winPercent(score) {
  if (!score) return 50;
  if (score.mate != null) {
    if (score.mate === 0) return score.mated === 'w' ? 0 : score.mated === 'b' ? 100 : 50;
    return score.mate > 0 ? 100 : 0;
  }
  const cp = Math.max(-1000, Math.min(1000, score.cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

/** Accuracy (0-100) of one move from the mover's win% before and after it. */
export function moveAccuracy(winBefore, winAfter) {
  const loss = Math.max(0, winBefore - winAfter);
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * loss) - 3.166924740191411 + 1;
  return Math.max(0, Math.min(100, raw));
}

/** Lichess judgement thresholds, in win% points lost by the mover. */
export function classify(loss, isBest) {
  if (isBest) return 'best';
  if (loss >= 15) return 'blunder';
  if (loss >= 10) return 'mistake';
  if (loss >= 5) return 'inaccuracy';
  return 'good';
}

// Lichess judges a forced mate that was lost or walked into by the centipawns around it,
// because the winning chances barely move in a position that is already decided.
const MATE_INACCURACY_ABOVE = 999;
const MATE_MISTAKE_ABOVE = 700;

/**
 * The judgement of a move that lost a forced mate or walked into one, otherwise null.
 * sign turns a White-POV score into the mover's; winBefore and winAfter are the mover's.
 */
function classifyMate({ sign, before, after, winBefore, winAfter }) {
  let margin; // how far ahead the mover still is, or was already behind
  if (winBefore === 100 && winAfter < 100) margin = after.mate == null ? sign * after.cp : -Infinity;
  else if (before.mate == null && winAfter === 0) margin = -sign * before.cp;
  else return null;
  if (margin > MATE_INACCURACY_ABOVE) return 'inaccuracy';
  if (margin > MATE_MISTAKE_ABOVE) return 'mistake';
  return 'blunder';
}

// Game accuracy counts a forced mate as 10 pawns, where the evaluation is capped anyway.
const MAX_GAME_WIN = winPercent({ cp: 1000 });
const gameWin = score => Math.max(100 - MAX_GAME_WIN, Math.min(MAX_GAME_WIN, winPercent(score)));

const sum = values => values.reduce((a, b) => a + b, 0);

function standardDeviation(values) {
  const mean = sum(values) / values.length;
  return Math.sqrt(sum(values.map(v => (v - mean) ** 2)) / values.length);
}

/**
 * Weight of every move: how much the winning chances vary in the sliding window around it.
 * @param {(number|null)[]} wins win% of every position of the line, null when not evaluated
 */
function moveWeights(wins) {
  const moves = wins.length - 1;
  const size = Math.max(2, Math.min(8, Math.floor(moves / 10)));
  return Array.from({ length: moves }, (_, i) => {
    const start = Math.max(0, i - size + 2); // the first moves share the first window
    const known = wins.slice(start, start + size).filter(w => w != null);
    return Math.max(0.5, Math.min(12, standardDeviation(known)));
  });
}

/** Average of the weighted mean and the harmonic mean, so a single blunder pulls the result down. */
export function gameAccuracy(moves) {
  if (!moves.length) return null;
  const weighted = sum(moves.map(m => m.accuracy * m.weight)) / sum(moves.map(m => m.weight));
  const harmonic = moves.length / sum(moves.map(m => 1 / Math.max(m.accuracy, 1)));
  return (weighted + harmonic) / 2;
}

/**
 * Judges every move whose positions before and after have been evaluated.
 * @param {{ turn: 'w'|'b', eval: { score: object, best: string|null } | null }[]} positions
 *   positions[i] is the position before move i; positions[n] is the final position.
 * @param {{ uci: string }[]} moves
 * @returns {{ marks: (null | { cls, loss, accuracy, best })[], sides: { w, b } }}
 */
export function judgeLine(positions, moves) {
  const marks = moves.map(() => null);
  const judged = { w: [], b: [] };
  const counts = { w: { inaccuracy: 0, mistake: 0, blunder: 0 }, b: { inaccuracy: 0, mistake: 0, blunder: 0 } };
  const gameWins = positions.map(p => (p.eval ? gameWin(p.eval.score) : null));
  const weights = moveWeights(gameWins);
  moves.forEach((move, i) => {
    const before = positions[i]?.eval;
    const after = positions[i + 1]?.eval;
    if (!before || !after) return;
    const mover = positions[i].turn;
    const pov = w => (mover === 'w' ? w : 100 - w);
    const winBefore = pov(winPercent(before.score));
    const winAfter = pov(winPercent(after.score));
    const loss = Math.max(0, winBefore - winAfter);
    const isBest = before.best != null && before.best === move.uci;
    const sign = mover === 'w' ? 1 : -1;
    const mate = isBest ? null : classifyMate({ sign, before: before.score, after: after.score, winBefore, winAfter });
    const cls = mate ?? classify(loss, isBest);
    const accuracy = moveAccuracy(winBefore, winAfter);
    marks[i] = { cls, loss, accuracy, best: before.best };
    judged[mover].push({ accuracy: moveAccuracy(pov(gameWins[i]), pov(gameWins[i + 1])), weight: weights[i] });
    if (cls in counts[mover]) counts[mover][cls]++;
  });
  const side = c => ({ accuracy: gameAccuracy(judged[c]), moves: judged[c].length, ...counts[c] });
  return { marks, sides: { w: side('w'), b: side('b') } };
}
