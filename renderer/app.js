// Next Move: position editor, game navigation, live analysis and game review.
import { connectEngine, toggleFullscreen } from './bridge.js';
import { UciEngine } from './lib/uci.js';
import {
  START_FEN, EMPTY_FEN, RIGHTS, squareIndex, squareName, parseFen, toFen, normalizeFen, rightsOf,
  withPieces, withTurn, positionError, legalMoves, applyMove, applyUci, gameStatus, kingSquare, castleAllowed,
} from './lib/position.js';
import {
  newGame, currentFen, fenAt, moveAt, lineKey, play, playLine, goTo, moveNumber, fromPgn, toPgn, sanitizeGame, notesKey,
} from './lib/game.js';
import { winPercent, judgeLine } from './lib/review.js';
import { fmtScore, fmtNodes, whiteAhead, tbResult, pvToSan, cleanLines, escapeHtml } from './lib/format.js';

/* ---------- constants, preferences, state ---------- */

const ui = {};
for (const node of document.querySelectorAll('[id]')) ui[node.id] = node;

const PREFS_KEY = 'nm.prefs.v2';
const GAME_KEY = 'nm.game.v2';
const EVALS_KEY = 'nm.evals.v2';
const CHOICES = {
  movetime: [1000, 3000, 5000, 10000, 0],
  multipv: [1, 2, 3, 5],
  hash: [256, 1024, 2048, 4096],
  reviewTime: [300, 1000, 3000],
};
const NAMES = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' };
const PALETTE = ['K', 'Q', 'R', 'B', 'N', 'P'];
const MARKS = { inaccuracy: '?!', mistake: '?', blunder: '??' };
const MARK_NAMES = { inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder' };
const BEST_COLOR = '#d8a24a';
const ALT_COLOR = '#3f6d8f';
const ILLEGAL_HINT = 'Not a legal move here. Hold Alt while dragging to move pieces freely.';
const FEN_SHAPE = /^[^\s/]+(\/[^\s/]+){7}(\s|$)/;

const prefs = loadPrefs();

const S = {
  game: newGame(),
  undo: [],
  redo: [],
  selected: null,      // square picked for click-to-move
  armed: null,         // palette piece ('wQ') or eraser ('x') stamped by clicking squares
  drag: null,
  promo: null,         // open promotion picker: { done(piece | null) }
  hoverLine: -1,
  job: null,           // interactive search
  jobKey: '',
  review: null,        // running game review
  reviewJob: null,
  hint: null,          // temporary status message
  crashed: new Set(),  // positions the engine crashed on; not analysed automatically again
  shownLines: null,    // the lines as displayed, so clicks map to the right line
  boardKey: '',
  paletteKey: '',
  gameKey: '',
  claim: { key: '', text: '' },
  scrolledPly: -1,
  scrolledLen: -1,
  altHintShown: false,
};

const analyses = new Map(); // fen -> analysis snapshot shown when the position is revisited
const evals = new Map();    // fen -> { score, best, depth, elapsed, terminal } used for the review
let evalsVersion = 0;

let engine = null;
let conn = null;
let connectError = null;
let cpuCount = 1;
let threads = 1;

/* ---------- preferences and the saved game ---------- */

function loadPrefs() {
  const read = key => {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
  };
  const saved = read(PREFS_KEY);
  const old = saved ? null : read('nm.prefs');
  const src = saved ?? (old ? { movetime: old.time, auto: old.auto, threads: old.threads, hash: old.hash } : {});
  const pick = (key, fallback) => (CHOICES[key].includes(src[key]) ? src[key] : fallback);
  return {
    movetime: pick('movetime', 3000),
    multipv: pick('multipv', 1),
    hash: pick('hash', 1024),
    reviewTime: pick('reviewTime', 1000),
    auto: typeof src.auto === 'boolean' ? src.auto : true,
    threads: Number.isInteger(src.threads) && src.threads > 0 ? src.threads : 0, // 0: every core
    flipped: src.flipped === true,
  };
}

function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
}

function saveGame() {
  const g = S.game;
  const moves = g.moves.map(({ uci, comment, nags }) => ({ uci, comment, nags }));
  const data = { start: g.start, comment: g.comment, moves, ply: g.ply, wish: g.wish, headers: g.headers ?? null };
  try { localStorage.setItem(GAME_KEY, JSON.stringify(data)); } catch { /* storage unavailable */ }
  // The stored evaluations follow the stored line, so undoing back to a reviewed game keeps its marks.
  saveEvalsSoon();
}

function restoreGame() {
  try {
    const data = JSON.parse(localStorage.getItem(GAME_KEY) || 'null');
    if (data && Array.isArray(data.moves)) {
      // Games stored by earlier versions list each move as a bare UCI string.
      const moves = data.moves.map(m => (typeof m === 'string' ? { uci: m } : m));
      const game = sanitizeGame({ ...data, moves });
      if (game) {
        const headers = cleanHeaders(data.headers);
        S.game = headers ? { ...game, headers } : game;
        return;
      }
    }
    const fen = localStorage.getItem('nm.fen');
    if (fen) S.game = newGame(normalizeFen(fen));
  } catch { /* keep the initial position */ }
}

let evalSaveTimer = 0;

/** Keeps the evaluations of the current line, so review marks survive a restart. */
function saveEvalsSoon() {
  clearTimeout(evalSaveTimer);
  evalSaveTimer = setTimeout(() => {
    const g = S.game;
    const stored = {};
    for (const fen of [g.start, ...g.moves.map(m => m.fen)]) {
      const e = evals.get(fen);
      if (e && !e.terminal) stored[fen] = { score: e.score, best: e.best, depth: e.depth, elapsed: e.elapsed };
    }
    try { localStorage.setItem(EVALS_KEY, JSON.stringify(stored)); } catch { /* storage unavailable */ }
  }, 1000);
}

function restoreEvals() {
  try {
    const data = JSON.parse(localStorage.getItem(EVALS_KEY) || 'null');
    if (!data || typeof data !== 'object') return;
    for (const [fen, e] of Object.entries(data)) {
      const score = e?.score;
      const scoreOk = score && (Number.isFinite(score.cp) || Number.isFinite(score.mate));
      if (!scoreOk || !Number.isFinite(e.depth) || !Number.isFinite(e.elapsed)) continue;
      const best = typeof e.best === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(e.best) ? e.best : null;
      const clean = score.mate != null ? { mate: score.mate } : { cp: score.cp };
      evals.set(fen, { score: clean, best, depth: e.depth, elapsed: e.elapsed });
    }
    evalsVersion++;
  } catch { /* ignore unreadable data */ }
}

function cleanHeaders(headers) {
  if (!headers || typeof headers !== 'object') return null;
  const out = Object.fromEntries(Object.entries(headers).filter(([k, v]) => /^\w+$/.test(k) && typeof v === 'string'));
  return Object.keys(out).length ? out : null;
}

/* ---------- small helpers ---------- */

function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}

const turnOf = fen => fen.split(' ')[1];
const pieceOn = sq => parseFen(currentFen(S.game)).board[squareIndex(sq)];
const pieceName = code => `${code[0] === 'w' ? 'white' : 'black'} ${NAMES[code[1]]}`;
const hashSize = () => (conn?.kind === 'web' ? Math.min(prefs.hash, 128) : prefs.hash);
const hashLabel = mb => (mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`);

/** Everything the UI needs to know about a position. */
function inspect(fen) {
  let pos;
  try {
    pos = parseFen(fen);
  } catch (err) {
    return { fen, pos: parseFen(EMPTY_FEN), error: err.message, status: null, over: false };
  }
  const error = positionError(pos);
  const status = error ? null : gameStatus(fen);
  return { fen, pos, error, status, over: !!status?.over };
}

/** The draw that can be claimed after the moves up to the cursor, as status text, or ''. */
function drawClaim(game) {
  // Replaying a long game is too slow to repeat on every engine update.
  const key = `${lineKey(game)}|${game.ply}`;
  if (key !== S.claim.key) {
    const played = game.moves.slice(0, game.ply).map(m => m.uci);
    const { repetition, fiftyMoves } = gameStatus(game.start, played);
    let text = '';
    if (repetition) text = 'Threefold repetition. A draw can be claimed.';
    else if (fiftyMoves) text = 'Fifty moves without a capture or pawn move. A draw can be claimed.';
    S.claim = { key, text };
  }
  return S.claim.text;
}

function terminalEval(status) {
  const score = status.checkmate ? { mate: 0, mated: status.turn } : { cp: 0 };
  return { score, best: null, depth: 999, elapsed: Infinity, terminal: true };
}

/* ---------- analysis results ---------- */

function snapshot(job) {
  const lines = cleanLines(job.lines);
  const top = lines[0];
  return {
    fen: job.fen,
    multipv: job.multipv,
    lines,
    depth: top?.depth ?? 0,
    seldepth: top?.seldepth ?? 0,
    nodes: job.nodes,
    nps: job.nps,
    tbhits: job.tbhits,
    elapsed: job.elapsed,
    best: top?.pv[0] ?? job.bestmove ?? null,
    done: job.done && !job.replaced,
  };
}

function keepAnalysis(snap) {
  if (!snap.lines.length) return;
  const prev = analyses.get(snap.fen);
  if (prev && prev.depth > snap.depth && prev.multipv >= snap.multipv) return;
  remember(analyses, snap.fen, snap, 600);
}

function recordEval(snap) {
  const top = snap.lines[0];
  if (!top) return;
  const prev = evals.get(snap.fen);
  if (prev && (prev.terminal || prev.depth > top.depth)) return;
  const elapsed = Math.max(snap.elapsed, prev?.elapsed ?? 0);
  remember(evals, snap.fen, { score: top.score, best: snap.best, depth: top.depth, elapsed }, 5000);
  evalsVersion++;
  saveEvalsSoon();
}

/** An evaluation deep enough to judge moves with. */
function judgedEval(fen) {
  const e = evals.get(fen);
  return e && (e.terminal || e.elapsed >= prefs.reviewTime * 0.8 || e.depth >= 22) ? e : null;
}

/** The analysis to display for a position: the running search once it is deeper than what is kept. */
function shownAnalysis(fen) {
  const job = S.job ?? S.reviewJob;
  const live = job && job.fen === fen && job.lines.length ? snapshot(job) : null;
  const kept = analyses.get(fen) ?? null;
  if (live && (!kept || live.depth >= kept.depth || live.multipv > kept.multipv)) return live;
  return kept ?? live;
}

/* ---------- searching ---------- */

function searchTime(fen) {
  if (!prefs.movetime) return 0;
  return legalMoves(fen).length === 1 ? Math.min(prefs.movetime, 500) : prefs.movetime;
}

function startSearch(fen) {
  if (!engine || engine.state === 'dead') return;
  const movetime = searchTime(fen);
  const job = engine.search({
    fen,
    multipv: prefs.multipv,
    movetime: movetime || undefined,
    infinite: !movetime,
    onUpdate: () => scheduleLive(),
  });
  S.job = job;
  S.jobKey = `${fen}|${prefs.multipv}|${movetime}`;
  job.promise.then(res => onSearchEnd(job, res));
}

function stopSearch() {
  if (S.job) engine?.stop();
}

function onSearchEnd(job, res) {
  if (S.job === job) S.job = null;
  noteCrash(job, res);
  if (job.lines.length) {
    const snap = snapshot(job);
    keepAnalysis(snap);
    recordEval(snap);
  }
  if (res?.error) hint(`Stockfish rejected this position: ${res.error}`, 'err', 6000);
  render();
}

/** A search that was running and ended without 'bestmove' means the engine process died. */
function noteCrash(job, res) {
  if (res === null && !job.replaced && !job.done && job.startedAt > 0) S.crashed.add(job.fen);
}

/** Starts, keeps or stops the search after the position or a setting changed. */
function refresh({ force = false } = {}) {
  const fen = currentFen(S.game);
  const info = inspect(fen);
  if (info.over && !evals.get(fen)?.terminal) {
    remember(evals, fen, terminalEval(info.status), 5000);
    evalsVersion++;
  }
  if (S.review) {
    render();
    return;
  }
  if (info.error || info.over) {
    stopSearch();
    render();
    return;
  }
  const movetime = searchTime(fen);
  const key = `${fen}|${prefs.multipv}|${movetime}`;
  if (!force && S.job && S.jobKey === key) {
    render();
    return;
  }
  const kept = analyses.get(fen);
  const enough = kept && kept.done && kept.multipv >= prefs.multipv && movetime > 0 && kept.elapsed >= movetime * 0.9;
  if (force || (prefs.auto && !enough && !S.crashed.has(fen))) startSearch(fen);
  else stopSearch();
  render();
}

function calculate() {
  if (S.review) {
    S.review.analyseAfter = true;
    cancelReview();
    return;
  }
  const fen = currentFen(S.game);
  if (S.job && S.job.fen === fen) {
    engine.stop();
    return;
  }
  const info = inspect(fen);
  if (info.error) {
    hint(info.error, 'err');
    return;
  }
  if (info.over) return;
  if (!engine || engine.state === 'dead') {
    hint('The engine is not running.', 'err');
    return;
  }
  S.crashed.delete(fen);
  refresh({ force: true });
}

function playBest() {
  const fen = currentFen(S.game);
  const info = inspect(fen);
  if (info.error || info.over) return;
  const best = shownAnalysis(fen)?.best;
  const move = best ? applyUci(fen, best) : null;
  if (move) playMove(move);
}

/* ---------- game changes ---------- */

function commit(game, { undoable = true } = {}) {
  let next = game;
  // A loaded game's result no longer applies once its moves change.
  if (next.moves !== S.game.moves && next.headers?.Result && next.headers === S.game.headers) {
    const headers = { ...next.headers };
    delete headers.Result;
    next = { ...next, headers };
  }
  if (undoable) {
    S.undo.push(S.game);
    if (S.undo.length > 300) S.undo.shift();
    S.redo = [];
  }
  setGame(next);
}

function setGame(game) {
  if (S.review && lineKey(game) !== S.review.key) cancelReview();
  S.game = game;
  S.selected = null;
  saveGame();
  refresh();
}

function navigate(ply) {
  const game = goTo(S.game, ply);
  if (game !== S.game) setGame(game);
}

function playMove(move, { fromBoard = false } = {}) {
  const before = S.game;
  const next = play(before, move);
  commit(next, { undoable: next.moves !== before.moves });
  if (fromBoard && !S.altHintShown && before.moves.length === 0 && before.start !== START_FEN) {
    S.altHintShown = true;
    hint('Move played. To reposition a piece without making a move, hold Alt while you drag it.', 'info', 6000);
  }
}

function undo() {
  if (!S.undo.length) return;
  S.redo.push(S.game);
  setGame(S.undo.pop());
}

function redo() {
  if (!S.redo.length) return;
  S.undo.push(S.game);
  setGame(S.redo.pop());
}

function loadGame(game) {
  if (lineKey(game) === lineKey(S.game) && notesKey(game) === notesKey(S.game) && game.ply === S.game.ply) return;
  commit(game);
}

/* ---------- position editing ---------- */

/**
 * Applies an edit to the position on the board and starts a new game from it.
 * change(pos, wish) returns the edited position (a new object) or null for no change;
 * it may also change `wish`, the castling rights the user asked for.
 */
function editPosition(change) {
  const fen = currentFen(S.game);
  const pos = parseFen(fen);
  const wish = S.game.ply === 0 ? { ...S.game.wish } : rightsOf(fen);
  const next = change(pos, wish);
  if (!next) {
    render();
    return;
  }
  next.castle = { ...wish };
  const start = toFen(next);
  const hadMoves = S.game.moves.length > 0;
  if (!hadMoves && start === fen && RIGHTS.every(r => !!wish[r] === !!S.game.wish[r])) {
    render();
    return;
  }
  commit(newGame(start, wish));
  if (hadMoves) hint('Position edited, so the move list was cleared. Ctrl+Z brings it back.', 'info', 5000);
}

function pawnRankError(piece, sq) {
  if (piece[1] !== 'P' || (sq[1] !== '1' && sq[1] !== '8')) return false;
  hint('Pawns cannot stand on the first or last rank.', 'err');
  render();
  return true;
}

function placePiece(sq, piece) {
  if (pawnRankError(piece, sq)) return;
  editPosition(pos => {
    if (pos.board[squareIndex(sq)] === piece) return null;
    const changes = { [sq]: piece };
    // A side has one king: placing another one moves it.
    const king = piece[1] === 'K' ? kingSquare(pos, piece[0]) : null;
    if (king && king !== sq) changes[king] = null;
    return withPieces(pos, changes);
  });
}

function removePiece(sq) {
  editPosition(pos => (pos.board[squareIndex(sq)] ? withPieces(pos, { [sq]: null }) : null));
}

function movePiece(from, to) {
  const piece = pieceOn(from);
  if (!piece || from === to) {
    render();
    return;
  }
  if (pawnRankError(piece, to)) return;
  editPosition(pos => withPieces(pos, { [from]: null, [to]: piece }));
}

function stamp(sq) {
  if (S.armed === 'x' || pieceOn(sq) === S.armed) removePiece(sq);
  else placePiece(sq, S.armed);
}

function setTurn(turn) {
  if (turnOf(currentFen(S.game)) === turn) return;
  editPosition(pos => withTurn(pos, turn));
}

function setCastle(right, on) {
  editPosition((pos, wish) => {
    wish[right] = on;
    return { ...pos };
  });
}

const resetBoard = () => loadGame(newGame(START_FEN));
const clearBoard = () => loadGame(newGame(EMPTY_FEN));

function flip() {
  prefs.flipped = !prefs.flipped;
  savePrefs();
  render();
}

/* ---------- FEN and PGN ---------- */

/** Loads a FEN or a PGN. Returns true on success. */
function loadText(text) {
  const t = String(text).trim();
  if (!t) return false;
  if (FEN_SHAPE.test(t)) {
    try {
      loadGame(newGame(normalizeFen(t)));
      hint('Position loaded.');
      return true;
    } catch (err) {
      hint(err.message, 'err', 5000);
      return false;
    }
  }
  try {
    const { game, headers } = fromPgn(t);
    if (!game.moves.length && !headers.FEN) throw new Error('no moves');
    loadGame({ ...game, headers: cleanHeaders(headers) ?? undefined });
    const n = game.moves.length;
    hint(n ? `Game loaded: ${Math.ceil(n / 2)} moves. Step through it with ← and →.` : 'Position loaded.', 'info', 4500);
    return true;
  } catch {
    hint('That text is not a FEN or a PGN.', 'err', 5000);
    return false;
  }
}

function togglePgnBox() {
  if (ui.pgnIn.hidden) {
    ui.pgnIn.hidden = false;
    ui.pgnBtn.textContent = 'Load';
    ui.pgnIn.focus();
    return;
  }
  const text = ui.pgnIn.value.trim();
  if (text && !loadText(text)) return; // keep the box open so the text can be fixed
  closePgnBox();
}

function closePgnBox() {
  ui.pgnIn.hidden = true;
  ui.pgnIn.value = '';
  ui.pgnBtn.textContent = 'Load PGN';
}

async function copyText(text, what) {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
  }
  hint(ok ? `${what} copied.` : `Could not copy the ${what}.`, ok ? 'info' : 'err', 2500);
}

/* ---------- game review ---------- */

async function toggleReview() {
  if (S.review) {
    cancelReview();
    return;
  }
  const game = S.game;
  if (!game.moves.length) return;
  if (!engine || engine.state !== 'ready') {
    hint('The engine is not ready yet.', 'err');
    return;
  }
  const fens = [...new Set([game.start, ...game.moves.map(m => m.fen)])];
  const todo = fens.filter(f => !judgedEval(f));
  const review = { key: lineKey(game), total: todo.length, done: 0, cancelled: false, analyseAfter: false };
  S.review = review;
  stopSearch();
  render();
  for (const fen of todo) {
    if (review.cancelled || engine.state === 'dead') break;
    const info = inspect(fen);
    if (info.over) {
      remember(evals, fen, terminalEval(info.status), 5000);
      evalsVersion++;
    } else if (!info.error && !S.crashed.has(fen)) {
      const job = engine.search({ fen, multipv: 1, movetime: prefs.reviewTime, onUpdate: () => scheduleLive() });
      S.reviewJob = job;
      const res = await job.promise;
      S.reviewJob = null;
      noteCrash(job, res);
      if (job.lines.length) {
        const snap = snapshot(job);
        recordEval(snap);
        keepAnalysis(snap);
      }
    }
    review.done++;
    scheduleLive();
  }
  S.review = null;
  if (!review.cancelled) hint(todo.length ? 'Review finished.' : 'Every move is already judged.');
  refresh({ force: review.analyseAfter });
}

function cancelReview() {
  if (!S.review) return;
  S.review.cancelled = true;
  if (S.reviewJob) engine?.stop();
}

/* ---------- status messages ---------- */

let hintTimer = 0;

function hint(text, kind = 'info', ms = 3500) {
  S.hint = { text, kind, until: Date.now() + ms };
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    S.hint = null;
    scheduleLive();
  }, ms);
  scheduleLive();
}

/* ---------- rendering ---------- */

let liveQueued = false;

function scheduleLive() {
  if (liveQueued) return;
  liveQueued = true;
  requestAnimationFrame(() => {
    liveQueued = false;
    renderLive();
  });
}

function render() {
  const info = inspect(currentFen(S.game));
  if (!S.drag?.active) renderBoard(info);
  renderPalettes();
  renderPositionCard(info);
  renderSettings();
  renderLive(info);
}

/** The parts that change while the engine thinks. */
function renderLive(info = inspect(currentFen(S.game))) {
  const shown = info.error || info.over ? null : shownAnalysis(info.fen);
  renderEvalBar(info, shown);
  renderArrows(shown);
  renderHero(info, shown);
  renderLines(info, shown);
  renderGame();
  renderEngine(shown);
  renderStatus(info);
}

let dropEl = null;

function renderBoard(info, force = false) {
  const last = moveAt(S.game);
  const key = `${info.fen}|${S.selected}|${prefs.flipped}|${last?.uci}`;
  if (!force && key === S.boardKey) return;
  S.boardKey = key;
  const { pos } = info;
  const check = info.status?.inCheck ? kingSquare(pos, pos.turn) : null;
  const targets = new Map();
  if (S.selected) for (const m of legalMoves(info.fen, S.selected)) targets.set(m.to, !!m.captured);
  let html = '';
  for (let d = 0; d < 64; d++) {
    const i = prefs.flipped ? 63 - d : d;
    const sq = squareName(i);
    const cls = ['sq', (Math.floor(i / 8) + (i % 8)) % 2 === 0 ? 'l' : 'd'];
    if (last && (last.from === sq || last.to === sq)) cls.push('last');
    if (S.selected === sq) cls.push('sel');
    if (check === sq) cls.push('check');
    if (targets.has(sq)) cls.push(targets.get(sq) ? 'tgt cap' : 'tgt');
    const piece = pos.board[i];
    let inner = piece ? `<img src="pieces/${piece}.svg" alt="" draggable="false">` : '';
    if (d % 8 === 0) inner += `<span class="coord r">${sq[1]}</span>`;
    if (d >= 56) inner += `<span class="coord f">${sq[0]}</span>`;
    html += `<div class="${cls.join(' ')}" data-sq="${sq}">${inner}</div>`;
  }
  ui.board.innerHTML = html;
  dropEl = null;
}

function renderPalettes() {
  const top = prefs.flipped ? 'w' : 'b';
  const key = `${top}|${S.armed}`;
  if (key === S.paletteKey) return;
  S.paletteKey = key;
  ui.palTop.innerHTML = paletteHtml(top, false);
  ui.palBot.innerHTML = paletteHtml(top === 'w' ? 'b' : 'w', true);
}

function paletteHtml(color, eraser) {
  const pieces = PALETTE.map(t => {
    const code = color + t;
    return `<div class="pc${S.armed === code ? ' armed' : ''}" data-piece="${code}" title="${pieceName(code)}: drag it onto the board, or click it and then click squares">`
      + `<img src="pieces/${code}.svg" alt="${pieceName(code)}" draggable="false"></div>`;
  }).join('');
  if (!eraser) return pieces;
  return `${pieces}<div class="sep"></div><div class="pc eraser${S.armed === 'x' ? ' armed' : ''}" data-piece="x" title="Eraser: click pieces to remove them">✕</div>`;
}

function renderPositionCard(info) {
  const { pos } = info;
  markSeg(ui.turnSeg, pos.turn);
  const wish = S.game.ply === 0 ? S.game.wish : rightsOf(info.fen);
  for (const input of ui.castle.querySelectorAll('input[data-c]')) {
    const right = input.dataset.c;
    const allowed = castleAllowed(pos, right);
    input.checked = allowed && !!wish[right];
    input.disabled = !allowed;
    input.parentElement.classList.toggle('off', !allowed);
    input.parentElement.title = allowed ? '' : 'The king and rook must stand on their starting squares';
  }
  if (document.activeElement !== ui.fenIn) ui.fenIn.value = info.fen;
  ui.undoBtn.disabled = !S.undo.length;
  ui.redoBtn.disabled = !S.redo.length;
  ui.copyPgnBtn.disabled = !S.game.moves.length;
}

function renderSettings() {
  markSeg(ui.timeSeg, prefs.movetime);
  markSeg(ui.pvSeg, prefs.multipv);
  markSeg(ui.hashSeg, prefs.hash);
  markSeg(ui.reviewSeg, prefs.reviewTime);
  ui.autoChk.checked = prefs.auto;
  ui.thrIn.max = String(cpuCount);
  ui.thrIn.disabled = cpuCount <= 1;
  if (document.activeElement !== ui.thrIn) ui.thrIn.value = String(threads);
  ui.thrOut.textContent = ui.thrIn.value;
  ui.tbNote.textContent = engineNote();
}

function engineNote() {
  if (!conn) return '';
  if (conn.kind === 'web') return 'Browser preview: a single-threaded Stockfish build. The desktop app runs native Stockfish on every core.';
  if (conn.syzygyFiles > 0) return `Endgame tablebases: ${conn.syzygyFiles} Syzygy files in use.`;
  return conn.syzygy ? `Endgame tablebases: none. Syzygy files placed in ${conn.syzygy} are used after a restart.` : '';
}

function markSeg(seg, value) {
  for (const b of seg.querySelectorAll('button[data-v]')) b.classList.toggle('on', b.dataset.v === String(value));
}

function renderEvalBar(info, shown) {
  let score = null;
  if (info.over) score = terminalEval(info.status).score;
  else if (!info.error) score = shown?.lines[0]?.score ?? evals.get(info.fen)?.score ?? null;
  ui.evalbar.classList.toggle('flipped', prefs.flipped);
  ui.evalfill.style.height = `${score ? winPercent(score) : 50}%`;
  if (!score) {
    ui.evalnum.textContent = '';
    return;
  }
  const white = whiteAhead(score);
  let text;
  if (score.mate != null) text = score.mate === 0 ? '#' : `M${Math.abs(score.mate)}`;
  else if (tbResult(score)) text = 'TB';
  else {
    const v = Math.abs(score.cp / 100);
    text = v < 10 ? v.toFixed(1) : String(Math.round(v));
  }
  ui.evalnum.textContent = text;
  // The number sits at the leading side's end of the bar: White's end is the bottom unless flipped.
  ui.evalnum.className = `num ${white !== prefs.flipped ? 'at-bottom' : 'at-top'} ${white ? 'on-light' : 'on-dark'}`;
}

function squareCenter(sq) {
  const i = squareIndex(sq);
  let col = i % 8;
  let row = Math.floor(i / 8);
  if (prefs.flipped) {
    col = 7 - col;
    row = 7 - row;
  }
  return [col + 0.5, row + 0.5];
}

function arrow(uci, color, width, opacity) {
  if (!uci) return '';
  const [x1, y1] = squareCenter(uci.slice(0, 2));
  const [x2, y2] = squareCenter(uci.slice(2, 4));
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (!len) return '';
  const ux = (x2 - x1) / len;
  const uy = (y2 - y1) / len;
  const head = Math.min(0.42, len * 0.5);
  const half = width * 1.6;
  const bx = x2 - ux * head;
  const by = y2 - uy * head;
  const f = n => n.toFixed(3);
  return `<g opacity="${opacity}"><line x1="${f(x1)}" y1="${f(y1)}" x2="${f(bx)}" y2="${f(by)}" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`
    + `<polygon points="${f(x2)},${f(y2)} ${f(bx - uy * half)},${f(by + ux * half)} ${f(bx + uy * half)},${f(by - ux * half)}" fill="${color}"/></g>`;
}

function renderArrows(shown) {
  if (!shown) {
    ui.arrows.innerHTML = '';
    return;
  }
  const lines = shown.lines.slice(0, prefs.multipv);
  let html = '';
  if (lines[S.hoverLine]) {
    html = arrow(lines[S.hoverLine].pv[0], S.hoverLine === 0 ? BEST_COLOR : ALT_COLOR, 0.17, 0.95);
  } else {
    for (let i = Math.min(lines.length, 3) - 1; i > 0; i--) html += arrow(lines[i].pv[0], ALT_COLOR, 0.11, 0.6);
    html += arrow(shown.best, BEST_COLOR, 0.17, 0.9);
  }
  ui.arrows.innerHTML = html;
}

function describe(score, turn, reply) {
  const side = turn === 'w' ? 'White' : 'Black';
  if (score?.mate) {
    const m = turn === 'w' ? score.mate : -score.mate;
    return m > 0 ? `${side} mates in ${m}` : `Mate against ${side} in ${-m}`;
  }
  const then = reply ? ` · then ${reply}` : '';
  const tb = tbResult(score);
  if (tb) return `Tablebase win for ${tb > 0 ? 'White' : 'Black'}${then}`;
  return `Best for ${side}${then}`;
}

function renderHero(info, shown) {
  let piece = '';
  let title = '–';
  let sub = '';
  let score = '–';
  let wdl = null;
  let san = null;
  if (info.error) {
    sub = 'Set up a legal position to analyse it';
  } else if (info.status.checkmate) {
    title = 'Checkmate';
    sub = `${info.pos.turn === 'w' ? 'Black' : 'White'} wins`;
    score = '#';
  } else if (info.status.stalemate) {
    title = 'Stalemate';
    sub = 'The game is drawn';
    score = '½';
  } else if (shown?.best) {
    const line = shown.lines[0];
    const sans = pvToSan(info.fen, line?.pv[0] === shown.best ? line.pv.slice(0, 2) : [shown.best]);
    san = sans[0]?.san ?? shown.best;
    const mover = info.pos.board[squareIndex(shown.best.slice(0, 2))];
    piece = mover ? `<img src="pieces/${mover}.svg" alt="">` : '';
    title = san;
    sub = describe(line?.score, info.pos.turn, sans[1]?.san);
    score = fmtScore(line?.score);
    wdl = line?.wdl ?? null;
  } else if (connectError || engine?.state === 'dead') {
    sub = 'The engine is not running';
  } else if (!engine || engine.state === 'starting') {
    sub = 'Starting engine…';
  } else if (S.job || S.review) {
    sub = 'Thinking…';
  } else {
    sub = 'Press Calculate or Enter';
  }
  ui.bestPiece.innerHTML = piece;
  ui.bestMove.innerHTML = `${escapeHtml(title)}<small>${escapeHtml(sub)}</small>`;
  ui.score.textContent = score;

  const [w, d, b] = wdl ?? [0, 0, 0];
  const total = w + d + b;
  const share = v => (total ? `${(v / total) * 100}%` : '0');
  const pct = v => (total ? `${Math.round((v / total) * 100)}%` : '–');
  const bars = ui.wdl.children;
  bars[0].style.width = share(w);
  bars[1].style.width = share(d);
  bars[2].style.width = share(b);
  ui.wdlTxt.innerHTML = `<span>White ${pct(w)}</span><span>Draw ${pct(d)}</span><span>Black ${pct(b)}</span>`;

  const searching = !!S.job && S.job.fen === info.fen;
  ui.calcBtn.textContent = searching ? 'Stop' : 'Calculate';
  ui.calcBtn.title = searching ? 'Stop thinking (Enter)' : 'Calculate (Enter)';
  ui.calcBtn.disabled = !!info.error || info.over || !engine || engine.state === 'dead';
  ui.playBtn.disabled = !san;
  ui.playBtn.textContent = san ? `Play ${san}` : 'Play move';
}

function linesPlaceholder(info) {
  if (info.error) return 'The position is not legal yet.';
  if (info.over) return 'The game is over.';
  if (connectError || engine?.state === 'dead') return 'The engine is not running.';
  if (!engine || engine.state === 'starting') return 'Waiting for the engine…';
  if (S.job || S.review) return 'Thinking…';
  return 'Press Calculate (Enter) to see the best lines.';
}

function renderLines(info, shown) {
  if (!shown?.lines.length) {
    S.shownLines = null;
    ui.lines.innerHTML = `<div class="empty">${escapeHtml(linesPlaceholder(info))}</div>`;
    return;
  }
  const lines = shown.lines.slice(0, prefs.multipv);
  S.shownLines = { fen: info.fen, lines };
  ui.lines.innerHTML = lines.map((line, i) => {
    const tokens = pvToSan(info.fen, line.pv, 14).map((t, k) => (t.label ? `<span class="no">${t.label}</span>` : '')
      + `<span class="tok${k === 0 ? ' first' : ''}" data-k="${k}">${escapeHtml(t.san)}</span>`).join(' ');
    return `<div class="ln" data-i="${i}" title="Click a move to play the line up to it">`
      + `<span class="ev ${whiteAhead(line.score) ? 'pos' : 'neg'}" data-k="0">${fmtScore(line.score)}</span>`
      + `<span class="pv">${tokens}</span></div>`;
  }).join('');
}

function renderGame() {
  const g = S.game;
  const key = [lineKey(g), g.ply, evalsVersion, prefs.reviewTime, S.review?.done ?? -1, engine?.state].join('|');
  if (key === S.gameKey) return;
  S.gameKey = key;
  const fens = [g.start, ...g.moves.map(m => m.fen)];
  const judge = judgeLine(fens.map(f => ({ turn: turnOf(f), eval: judgedEval(f) })), g.moves);
  renderMoves(g, judge);
  renderGraph(g, fens, judge);
  renderSides(judge);
  renderReview(g, judge);
  ui.firstBtn.disabled = g.ply === 0;
  ui.prevBtn.disabled = g.ply === 0;
  ui.nextBtn.disabled = g.ply >= g.moves.length;
  ui.lastBtn.disabled = g.ply >= g.moves.length;
}

function markTitle(g, i, mark) {
  const best = mark.best ? pvToSan(fenAt(g, i), [mark.best])[0]?.san : null;
  return `${MARK_NAMES[mark.cls]}: ${Math.round(mark.loss)}% of the winning chances lost.${best ? ` Best was ${best}.` : ''}`;
}

function renderMoves(g, judge) {
  if (!g.moves.length) {
    ui.moves.innerHTML = '<div class="empty span">No moves yet. Play moves on the board or load a PGN.</div>';
    return;
  }
  let html = `<div class="mv start${g.ply === 0 ? ' cur' : ''}" data-ply="0">Start position</div>`;
  g.moves.forEach((m, i) => {
    const { no, black } = moveNumber(g, i);
    if (!black) html += `<span class="no">${no}.</span>`;
    else if (i === 0) html += `<span class="no">${no}.</span><span class="mv skip">…</span>`;
    const mark = judge.marks[i];
    const sym = mark ? MARKS[mark.cls] : null;
    const cls = `mv${g.ply === i + 1 ? ' cur' : ''}${sym ? ` ${mark.cls}` : ''}`;
    const title = sym ? ` title="${escapeHtml(markTitle(g, i, mark))}"` : '';
    html += `<span class="${cls}" data-ply="${i + 1}"${title}>${escapeHtml(m.san)}${sym ? `<i>${sym}</i>` : ''}</span>`;
  });
  ui.moves.innerHTML = html;
  if (g.ply !== S.scrolledPly || g.moves.length !== S.scrolledLen) {
    S.scrolledPly = g.ply;
    S.scrolledLen = g.moves.length;
    const cur = ui.moves.querySelector('.mv.cur');
    if (cur) {
      const box = ui.moves;
      const top = cur.offsetTop;
      const bottom = top + cur.offsetHeight;
      if (top < box.scrollTop) box.scrollTop = top - 4;
      else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight + 4;
    }
  }
}

function renderGraph(g, fens, judge) {
  const n = g.moves.length;
  const points = [];
  fens.forEach((f, i) => {
    const e = evals.get(f);
    if (e) points.push([i, winPercent(e.score)]);
  });
  if (!n || points.length < 2) {
    ui.graph.hidden = true;
    return;
  }
  ui.graph.hidden = false;
  const x = i => ((i / n) * 100).toFixed(2);
  const y = w => (100 - w).toFixed(2);
  let d = `M${x(points[0][0])},100`;
  for (const [i, w] of points) d += `L${x(i)},${y(w)}`;
  d += `L${x(points[points.length - 1][0])},100Z`;
  const thin = 'vector-effect="non-scaling-stroke"';
  let marks = '';
  judge.marks.forEach((m, i) => {
    if (m && (m.cls === 'blunder' || m.cls === 'mistake')) {
      marks += `<line class="mark ${m.cls}" x1="${x(i + 1)}" y1="0" x2="${x(i + 1)}" y2="100" ${thin}/>`;
    }
  });
  const c = x(g.ply);
  ui.graphSvg.innerHTML = `<path class="area" d="${d}"/><line class="mid" x1="0" y1="50" x2="100" y2="50" ${thin}/>`
    + `${marks}<line class="cursor" x1="${c}" y1="0" x2="${c}" y2="100" ${thin}/>`;
}

function renderSides(judge) {
  const { w, b } = judge.sides;
  if (!w.moves && !b.moves) {
    ui.sides.hidden = true;
    return;
  }
  ui.sides.hidden = false;
  const row = (name, s) => `<span class="who">${name}</span>`
    + `<span class="acc" title="Accuracy over ${s.moves} judged moves">${s.accuracy == null ? '–' : `${Math.round(s.accuracy)}%`}</span>`
    + `<span class="counts">${count(s.inaccuracy, 'inaccuracy')} · ${count(s.mistake, 'mistake')} · ${count(s.blunder, 'blunder')}</span>`;
  ui.sides.innerHTML = row('White', w) + row('Black', b);
}

function count(n, cls) {
  return n ? `<b class="${cls}" title="${MARK_NAMES[cls]}s">${n} ${MARKS[cls]}</b>` : `0 ${MARKS[cls]}`;
}

function renderReview(g, judge) {
  const r = S.review;
  ui.reviewBtn.textContent = r ? `Stop review ${r.done}/${r.total}` : 'Review game';
  ui.reviewBtn.disabled = !r && (!g.moves.length || engine?.state !== 'ready');
  ui.reviewProgress.hidden = !r;
  ui.reviewBar.style.width = r && r.total ? `${(r.done / r.total) * 100}%` : '0';
  const judged = judge.marks.filter(Boolean).length;
  if (r) ui.reviewNote.textContent = `${prefs.reviewTime / 1000}s per position`;
  else ui.reviewNote.textContent = judged ? `${judged}/${g.moves.length} moves judged` : '';
}

function renderEngine(shown) {
  let dot = '';
  let text;
  if (connectError) {
    dot = 'err';
    text = 'engine unavailable';
  } else if (!engine || engine.state === 'starting') {
    text = 'starting engine…';
  } else if (engine.state === 'dead') {
    dot = 'err';
    text = 'engine stopped';
  } else if (S.job || S.review) {
    dot = 'run';
    const nps = (S.reviewJob ?? S.job)?.nps ?? 0;
    text = `${S.review ? 'reviewing' : 'thinking'}${nps ? ` · ${fmtNodes(nps)} nodes/s` : '…'}`;
  } else {
    text = `${engine.name} · ${threads} ${threads === 1 ? 'thread' : 'threads'} · ${hashLabel(hashSize())}`;
  }
  ui.engState.innerHTML = `<span class="dot ${dot}"></span>${escapeHtml(text)}`;
  if (!shown?.depth) {
    ui.depth.textContent = '';
    return;
  }
  const sel = shown.seldepth ? `/${shown.seldepth}` : '';
  const tb = shown.tbhits ? ` · ${shown.tbhits >= 1e4 ? fmtNodes(shown.tbhits) : shown.tbhits} TB` : '';
  ui.depth.textContent = `depth ${shown.depth}${sel} · ${fmtNodes(shown.nodes)} nodes · ${(shown.elapsed / 1000).toFixed(1)}s${tb}`;
}

function renderStatus(info) {
  let text = '';
  let err = false;
  if (S.hint && S.hint.until > Date.now()) {
    text = S.hint.text;
    err = S.hint.kind === 'err';
  } else if (connectError) {
    text = `Could not start the engine: ${connectError}`;
    err = true;
  } else if (engine?.state === 'dead') {
    text = `The engine stopped: ${engine.error}`;
    err = true;
  } else if (info.error) {
    text = info.error;
    err = true;
  } else if (info.status.checkmate) {
    text = `Checkmate. ${info.pos.turn === 'w' ? 'Black' : 'White'} wins.`;
  } else if (info.status.stalemate) {
    text = 'Stalemate. The game is drawn.';
  } else if (info.status.insufficient) {
    text = 'Neither side has enough material to checkmate.';
  } else if (S.crashed.has(info.fen)) {
    text = 'The engine crashed on this position. Press Calculate to try again.';
    err = true;
  } else if (drawClaim(S.game)) {
    text = drawClaim(S.game);
  } else if (S.armed) {
    text = S.armed === 'x' ? 'Eraser: click pieces to remove them. Esc to stop.' : `Click squares to place a ${pieceName(S.armed)}. Esc to stop.`;
  }
  ui.status.textContent = text;
  ui.status.classList.toggle('err', err);
}

/* ---------- board input ---------- */

const ghost = document.createElement('img');
ghost.className = 'ghost';
ghost.alt = '';
ghost.hidden = true;
document.body.append(ghost);

function squareAt(x, y) {
  const r = ui.board.getBoundingClientRect();
  if (x < r.left || y < r.top || x >= r.right || y >= r.bottom) return null;
  let col = Math.floor(((x - r.left) / r.width) * 8);
  let row = Math.floor(((y - r.top) / r.height) * 8);
  if (prefs.flipped) {
    col = 7 - col;
    row = 7 - row;
  }
  return squareName(row * 8 + col);
}

function markDrop(sq) {
  const next = sq ? ui.board.querySelector(`[data-sq="${sq}"]`) : null;
  if (next === dropEl) return;
  dropEl?.classList.remove('drop');
  next?.classList.add('drop');
  dropEl = next;
}

function startDrag(d) {
  if (d.kind === 'board') {
    S.selected = d.from;
    renderBoard(inspect(currentFen(S.game)));
    ui.board.querySelector(`[data-sq="${d.from}"] img`)?.classList.add('lifted');
  }
  d.active = true;
  ghost.src = `pieces/${d.piece}.svg`;
  ghost.hidden = false;
}

function endDrag() {
  ghost.hidden = true;
  markDrop(null);
  ui.board.querySelector('img.lifted')?.classList.remove('lifted');
}

function isOwnPiece(a, b) {
  return !!a && !!b && a[0] === b[0];
}

/** Plays a dragged or clicked move; without a legal move it edits the board when allowed. */
async function attemptMove(from, to, free) {
  const fen = currentFen(S.game);
  if (!free) {
    const options = legalMoves(fen, from).filter(m => m.to === to);
    if (options.length) {
      let promotion;
      if (options[0].promotion) {
        promotion = await askPromotion(to, options[0].color);
        if (!promotion || currentFen(S.game) !== fen) {
          render();
          return;
        }
      }
      const move = applyMove(fen, { from, to, promotion });
      if (move) playMove(move, { fromBoard: true });
      return;
    }
    if (S.game.moves.length) {
      S.selected = null;
      hint(ILLEGAL_HINT, 'info', 4500);
      render();
      return;
    }
  }
  movePiece(from, to);
}

function onDrop(d, e) {
  const to = squareAt(e.clientX, e.clientY);
  const free = d.alt || e.altKey;
  if (d.kind === 'palette') {
    if (to) placePiece(to, d.piece);
    else render();
    return;
  }
  S.selected = null;
  if (!to) {
    if (free || !S.game.moves.length) removePiece(d.from);
    else {
      hint(ILLEGAL_HINT, 'info', 4500);
      render();
    }
    return;
  }
  if (to === d.from) {
    S.selected = d.from;
    render();
    return;
  }
  attemptMove(d.from, to, free);
}

function onTap(d) {
  if (d.kind === 'palette') {
    S.armed = S.armed === d.piece ? null : d.piece;
    S.selected = null;
    render();
    return;
  }
  const sq = d.from;
  const sel = S.selected;
  if (sel && sel !== sq && !isOwnPiece(pieceOn(sel), d.piece)) {
    S.selected = null;
    const legal = legalMoves(currentFen(S.game), sel).some(m => m.to === sq);
    if (legal || d.alt || !S.game.moves.length) attemptMove(sel, sq, d.alt);
    else render();
    return;
  }
  const selectable = d.piece && (!S.game.moves.length || d.piece[0] === turnOf(currentFen(S.game)));
  S.selected = sel === sq || !selectable ? null : sq;
  render();
}

function askPromotion(to, color) {
  render();
  return new Promise(resolve => {
    const i = squareIndex(to);
    let col = i % 8;
    let row = Math.floor(i / 8);
    if (prefs.flipped) {
      col = 7 - col;
      row = 7 - row;
    }
    const down = row < 4;
    ui.promo.style.left = `calc(var(--sq) * ${col})`;
    ui.promo.style.top = `calc(var(--sq) * ${down ? row : row - 3})`;
    ui.promo.style.flexDirection = down ? 'column' : 'column-reverse';
    ui.promo.innerHTML = ['q', 'n', 'r', 'b'].map(p => {
      const name = NAMES[p.toUpperCase()];
      return `<button data-p="${p}" title="${name} (${p.toUpperCase()})"><img src="pieces/${color}${p.toUpperCase()}.svg" alt="${name}"></button>`;
    }).join('');
    ui.promo.hidden = false;
    S.promo = {
      done(piece) {
        ui.promo.hidden = true;
        ui.promo.innerHTML = '';
        S.promo = null;
        resolve(piece);
      },
    };
  });
}

/* ---------- events ---------- */

function bindSeg(seg, onPick) {
  seg.addEventListener('click', e => {
    const b = e.target.closest('button[data-v]');
    if (b && !b.disabled) onPick(b.dataset.v);
  });
}

function bindEvents() {
  ui.board.addEventListener('pointerdown', e => {
    if (S.promo) return;
    const sq = squareAt(e.clientX, e.clientY);
    if (!sq) return;
    e.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (e.button === 2) {
      S.selected = null;
      removePiece(sq);
      return;
    }
    if (e.button !== 0) return;
    if (S.armed) {
      stamp(sq);
      return;
    }
    S.drag = { kind: 'board', from: sq, piece: pieceOn(sq), x: e.clientX, y: e.clientY, id: e.pointerId, active: false, alt: e.altKey };
    ui.board.setPointerCapture(e.pointerId);
  });
  ui.board.addEventListener('contextmenu', e => e.preventDefault());

  for (const pal of [ui.palTop, ui.palBot]) {
    pal.addEventListener('pointerdown', e => {
      const pc = e.target.closest('.pc');
      if (!pc || e.button !== 0 || S.promo) return;
      e.preventDefault();
      S.drag = { kind: 'palette', piece: pc.dataset.piece, x: e.clientX, y: e.clientY, id: e.pointerId, active: false, alt: e.altKey };
      pal.setPointerCapture(e.pointerId);
    });
  }

  window.addEventListener('pointermove', e => {
    const d = S.drag;
    if (!d || e.pointerId !== d.id) return;
    if (!d.active) {
      if (!d.piece || d.piece === 'x' || Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
      startDrag(d);
    }
    ghost.style.left = `${e.clientX}px`;
    ghost.style.top = `${e.clientY}px`;
    markDrop(squareAt(e.clientX, e.clientY));
  });
  window.addEventListener('pointerup', e => {
    const d = S.drag;
    if (!d || e.pointerId !== d.id) return;
    S.drag = null;
    endDrag();
    if (d.active) onDrop(d, e);
    else onTap(d);
  });
  window.addEventListener('pointercancel', e => {
    if (!S.drag || e.pointerId !== S.drag.id) return;
    S.drag = null;
    endDrag();
    renderBoard(inspect(currentFen(S.game)), true);
  });

  ui.promo.addEventListener('click', e => {
    const b = e.target.closest('button[data-p]');
    if (b && S.promo) S.promo.done(b.dataset.p);
  });
  // A click anywhere else closes the promotion picker and does nothing more.
  document.addEventListener('pointerdown', e => {
    if (!S.promo || ui.promo.contains(e.target)) return;
    e.stopPropagation();
    e.preventDefault();
    S.promo.done(null);
  }, true);

  ui.lines.addEventListener('click', e => {
    const ln = e.target.closest('.ln');
    const shown = S.shownLines;
    if (!ln || !shown || shown.fen !== currentFen(S.game)) return;
    const line = shown.lines[Number(ln.dataset.i)];
    if (!line) return;
    const tok = e.target.closest('[data-k]');
    const k = tok ? Number(tok.dataset.k) : 0;
    const before = S.game;
    const next = playLine(before, line.pv.slice(0, k + 1));
    if (next !== before) commit(next, { undoable: next.moves !== before.moves });
  });
  ui.lines.addEventListener('mouseover', e => {
    const ln = e.target.closest('.ln');
    const i = ln ? Number(ln.dataset.i) : -1;
    if (i !== S.hoverLine) {
      S.hoverLine = i;
      scheduleLive();
    }
  });
  ui.lines.addEventListener('mouseleave', () => {
    if (S.hoverLine === -1) return;
    S.hoverLine = -1;
    scheduleLive();
  });

  ui.moves.addEventListener('click', e => {
    const mv = e.target.closest('[data-ply]');
    if (mv) navigate(Number(mv.dataset.ply));
  });
  ui.graph.addEventListener('click', e => {
    const n = S.game.moves.length;
    if (!n) return;
    const r = ui.graph.getBoundingClientRect();
    navigate(Math.round(((e.clientX - r.left) / r.width) * n));
  });

  ui.calcBtn.addEventListener('click', calculate);
  ui.playBtn.addEventListener('click', playBest);
  ui.firstBtn.addEventListener('click', () => navigate(0));
  ui.prevBtn.addEventListener('click', () => navigate(S.game.ply - 1));
  ui.nextBtn.addEventListener('click', () => navigate(S.game.ply + 1));
  ui.lastBtn.addEventListener('click', () => navigate(S.game.moves.length));
  ui.reviewBtn.addEventListener('click', toggleReview);
  ui.flipBtn.addEventListener('click', flip);
  ui.undoBtn.addEventListener('click', undo);
  ui.redoBtn.addEventListener('click', redo);
  ui.resetBtn.addEventListener('click', resetBoard);
  ui.clearBtn.addEventListener('click', clearBoard);
  ui.copyFenBtn.addEventListener('click', () => copyText(currentFen(S.game), 'FEN'));
  ui.copyPgnBtn.addEventListener('click', () => copyText(toPgn(S.game, S.game.headers ?? {}), 'PGN'));
  ui.pgnBtn.addEventListener('click', togglePgnBox);
  ui.castle.addEventListener('change', e => {
    const right = e.target.dataset.c;
    if (right) setCastle(right, e.target.checked);
  });

  ui.fenIn.addEventListener('focus', () => ui.fenIn.select());
  ui.fenIn.addEventListener('blur', () => render());
  ui.fenIn.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (loadText(ui.fenIn.value)) ui.fenIn.blur();
    } else if (e.key === 'Escape') {
      ui.fenIn.blur();
    }
  });
  ui.pgnIn.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      togglePgnBox();
    } else if (e.key === 'Escape') {
      closePgnBox();
    }
  });

  bindSeg(ui.turnSeg, v => setTurn(v));
  bindSeg(ui.timeSeg, v => {
    prefs.movetime = Number(v);
    savePrefs();
    refresh({ force: !!S.job });
  });
  bindSeg(ui.pvSeg, v => {
    prefs.multipv = Number(v);
    savePrefs();
    refresh({ force: !!S.job });
  });
  bindSeg(ui.hashSeg, v => {
    prefs.hash = Number(v);
    savePrefs();
    engine?.setOption('Hash', hashSize());
    refresh({ force: !!S.job });
  });
  bindSeg(ui.reviewSeg, v => {
    prefs.reviewTime = Number(v);
    savePrefs();
    render();
  });
  ui.autoChk.addEventListener('change', () => {
    prefs.auto = ui.autoChk.checked;
    savePrefs();
    refresh();
  });
  ui.thrIn.addEventListener('input', () => {
    ui.thrOut.textContent = ui.thrIn.value;
  });
  ui.thrIn.addEventListener('change', () => {
    threads = Number(ui.thrIn.value);
    prefs.threads = threads === cpuCount ? 0 : threads;
    savePrefs();
    engine?.setOption('Threads', threads);
    ui.thrIn.blur();
    refresh({ force: !!S.job });
  });

  // After a mouse click, give the keyboard back to the board shortcuts.
  document.addEventListener('click', e => {
    if (e.detail === 0) return;
    const a = document.activeElement;
    if (a instanceof HTMLElement && a.matches('button, input[type=checkbox], input[type=range], summary')) a.blur();
  });

  document.addEventListener('paste', e => {
    if (e.target instanceof Element && e.target.closest('input, textarea')) return;
    const text = e.clipboardData?.getData('text') ?? '';
    if (!text.trim()) return;
    e.preventDefault();
    loadText(text);
  });

  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', fitBoard);
}

function onKey(e) {
  const t = e.target instanceof Element ? e.target : document.body;
  if (S.promo) {
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') S.promo.done(null);
    else if (k.length === 1 && 'qnrb'.includes(k)) S.promo.done(k);
    e.preventDefault();
    return;
  }
  if (e.key === 'F11') {
    e.preventDefault();
    toggleFullscreen();
    return;
  }
  if (t.closest('input[type=text], input:not([type]), textarea')) return;
  if (e.key === 'Escape') {
    if (S.armed || S.selected) {
      S.armed = null;
      S.selected = null;
      render();
    } else if (S.review) {
      cancelReview();
    }
    return;
  }
  const key = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z' && !e.shiftKey) undo();
    else if (key === 'y' || (key === 'z' && e.shiftKey)) redo();
    else return;
    e.preventDefault();
    return;
  }
  if (e.altKey) return;
  const onControl = !!t.closest('button, input, select, summary');
  const onRange = t.matches('input[type=range]');
  switch (e.key) {
    case 'Enter':
      if (onControl || e.repeat) return;
      calculate();
      break;
    case ' ':
      if (onControl || e.repeat) return;
      playBest();
      break;
    case 'ArrowLeft':
      if (onRange) return;
      navigate(S.game.ply - 1);
      break;
    case 'ArrowRight':
      if (onRange) return;
      navigate(S.game.ply + 1);
      break;
    case 'ArrowUp':
    case 'Home':
      if (onRange) return;
      navigate(0);
      break;
    case 'ArrowDown':
    case 'End':
      if (onRange) return;
      navigate(S.game.moves.length);
      break;
    default:
      if (e.repeat) return;
      if (key === 'f') flip();
      else if (key === 'r') resetBoard();
      else if (key === 'c') clearBoard();
      else if (key === 't') setTurn(turnOf(currentFen(S.game)) === 'w' ? 'b' : 'w');
      else return;
  }
  e.preventDefault();
}

function fitBoard() {
  const sq = Math.floor(Math.max(40, Math.min((innerHeight - 92) / 9.24, (innerWidth - 470) / 8, 112)));
  document.documentElement.style.setProperty('--sq', `${sq}px`);
}

/* ---------- start-up ---------- */

async function boot() {
  fitBoard();
  restoreGame();
  restoreEvals();
  bindEvents();
  render();
  try {
    conn = await connectEngine();
  } catch (err) {
    connectError = String(err?.message ?? err);
    render();
    return;
  }
  cpuCount = Math.max(1, Math.floor(conn.cpus) || 1);
  threads = prefs.threads > 0 ? Math.min(prefs.threads, cpuCount) : cpuCount;
  engine = new UciEngine(conn);
  engine.on(ev => {
    if (ev.state === 'ready') refresh();
    else render();
  });
  engine.setOption('Threads', threads);
  engine.setOption('Hash', hashSize());
  engine.setOption('UCI_ShowWDL', 'true');
  if (conn.syzygy && conn.syzygyFiles > 0) engine.setOption('SyzygyPath', conn.syzygy);
  engine.start();
  render();
}

boot();
