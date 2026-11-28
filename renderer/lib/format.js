// Display helpers for scores, node counts and principal variations.
import { Chess } from '../vendor/chess.js';

/**
 * Stockfish reports a tablebase win as 20000 cp minus the distance in plies (a loss as the
 * negative). Ordinary evaluations stay below 100 pawns, so anything this large is a tablebase result.
 */
const TB_SCORE_MIN = 15000;

/** 1 for a tablebase win for White, -1 for a tablebase win for Black, 0 otherwise. */
export const tbResult = score => (score && score.mate == null && Math.abs(score.cp) >= TB_SCORE_MIN ? Math.sign(score.cp) : 0);

export function fmtScore(score) {
  if (!score) return '–';
  if (score.mate != null) {
    if (score.mate === 0) return '#';
    return (score.mate > 0 ? '+M' : '−M') + Math.abs(score.mate);
  }
  const tb = tbResult(score);
  if (tb) return tb > 0 ? '+TB' : '−TB';
  const v = score.cp / 100;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
}

export function fmtNodes(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return Math.round(n / 1e6) + 'M';
  return Math.round(n / 1e3) + 'k';
}

/** True when the score favours White (or is level). */
export const whiteAhead = score => (score.mate != null ? score.mate > 0 || (score.mate === 0 && score.mated === 'b') : score.cp >= 0);

/**
 * Converts a UCI principal variation into SAN tokens with move-number labels.
 * Returns [{ san, uci, label }] and stops at the first move that is not legal.
 */
export function pvToSan(fen, pv, max = 16) {
  let chess;
  try { chess = new Chess(fen); } catch { return []; }
  const out = [];
  for (const uci of pv.slice(0, max)) {
    const no = chess.moveNumber();
    const white = chess.turn() === 'w';
    let m;
    try { m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { break; }
    out.push({ san: m.san, uci, label: white ? `${no}.` : (out.length === 0 ? `${no}…` : '') });
  }
  return out;
}

/** Lines without gaps and without two lines starting with the same move. */
export function cleanLines(lines) {
  const seen = new Set();
  return lines.filter(l => l && l.pv && l.pv.length && !seen.has(l.pv[0]) && seen.add(l.pv[0]));
}

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = s => String(s).replace(/[&<>"']/g, c => HTML_ESCAPES[c]);
