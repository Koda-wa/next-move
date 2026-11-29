import data from './analysis.js';
import { fenPieces, squareXY, squaresMarkup, arrowsMarkup, panelMarkup, winPercent, pieceOn, pieceName } from './render.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

const CAPTIONS = {
  kasparov: 'Kasparov v Topalov, Wijk aan Zee. White to play move 24, and Stockfish agrees with Kasparov: Rxd4, the rook sacrifice that starts one of the most famous attacks ever played.',
  fischer: 'Byrne v Fischer, New York. Black to play move 17. Fischer, aged 13, left his queen en prise with Be6, and Stockfish rates it a winning move for Black.',
  lucena: 'The Lucena position: rook and pawn against rook. Five pieces, so with tablebases on the engine knows it is a forced win for White.',
  start: 'Move one. Given longer, Stockfish changes its mind between e4 and d4, and both stay within a fifth of a pawn.',
};

const state = { pos: 'kasparov', lines: 1, time: 3000, flip: false, tb: true, ply: null };
const apps = [...document.querySelectorAll('[data-app]')];
const scrub = document.getElementById('scrub');
const review = data.review;

function currentRun() {
  const key = `${state.lines}-${state.time}`;
  if (state.pos === 'lucena' && !state.tb) return data.lucenaNoTB[key];
  return data.positions[state.pos].runs[key];
}

function reviewPanel(ply) {
  const ev = review.evals[ply];
  const fen = ply ? review.moves[ply - 1].fen : START_FEN;
  const turn = fen.split(' ')[1];
  const code = ev.best ? pieceOn(fen, ev.best.slice(0, 2)) : null;
  const played = ply ? review.moves[ply - 1] : null;
  const label = played ? `${Math.ceil(ply / 2)}${ply % 2 ? '.' : '…'} ${played.san}` : 'Start';
  const mark = played?.cls && played.cls !== 'good' ? `<span class="mk mk-${played.cls}">${played.cls}</span>` : '';
  return `<div class="card hero-row">
      <div class="pbox">${code ? `<img src="pieces/${code}.svg" alt="${pieceName(code)}">` : ''}</div>
      <div class="mvwrap"><div class="mv">${ev.bestSan ?? '#'}</div><div class="sub">${ev.bestSan ? `Best for ${turn === 'w' ? 'White' : 'Black'}` : 'Checkmate'}</div></div>
      <div class="score">${ev.text}</div>
    </div>
    <ol class="lines"><li><span class="ls">${label.split(' ')[0]}</span><span class="lm">${played ? played.san : 'Starting position'} ${mark}</span></li></ol>
    <div class="stats"><span>Byrne v Fischer, 1956</span><span>review, 1.0s a move</span></div>`;
}

function view() {
  if (state.ply != null) {
    const ply = state.ply;
    const ev = review.evals[ply];
    return {
      fen: ply ? review.moves[ply - 1].fen : START_FEN,
      last: ply ? review.moves[ply - 1].uci : null,
      arrows: ev.best ? [ev.best] : [],
      win: ev.win,
      panel: reviewPanel(ply),
    };
  }
  const p = data.positions[state.pos];
  const run = currentRun();
  return {
    fen: p.fen,
    last: p.last,
    arrows: run.lines.map(l => l.uci),
    win: winPercent(run.lines[0].score),
    panel: panelMarkup(run, p.fen, p.fen.split(' ')[1]),
  };
}

function ensureShell(app) {
  if (app.querySelector('.board')) return;
  app.innerHTML = `<div class="app-board">
      <div class="evalbar" aria-hidden="true"><div class="evalfill"></div></div>
      <div class="board"><div class="sqs"></div><div class="pcs"></div><svg class="arrows" viewBox="0 0 8 8" aria-hidden="true"></svg></div>
    </div>
    <div class="app-panel"><div class="panel-body"></div><div class="eng">Stockfish 19 <span>24 threads</span> <span>1 GB hash</span></div></div>`;
}

function dist(a, b) {
  return Math.abs(a.charCodeAt(0) - b.charCodeAt(0)) + Math.abs(a[1] - b[1]);
}

function makePiece(p) {
  const img = document.createElement('img');
  img.className = 'pc new';
  img.alt = '';
  img.src = `pieces/${p.code}.svg`;
  img.dataset.code = p.code;
  return img;
}

function place(el, sq) {
  const [x, y] = squareXY(sq, state.flip);
  el.dataset.sq = sq;
  el.style.setProperty('--x', x);
  el.style.setProperty('--y', y);
}

/** Moves existing piece elements to their new squares so changes slide instead of jumping. */
function slidePieces(layer, fen) {
  const old = [...layer.querySelectorAll('.pc:not(.gone)')];
  const free = new Set(old);
  const pending = [];
  const pairs = [];
  for (const w of fenPieces(fen)) {
    const keep = old.find(el => free.has(el) && el.dataset.sq === w.sq && el.dataset.code === w.code);
    if (keep) { free.delete(keep); pairs.push([keep, w.sq]); } else pending.push(w);
  }
  for (const w of pending) {
    let best = null;
    for (const el of free) if (el.dataset.code === w.code && (!best || dist(el.dataset.sq, w.sq) < dist(best.dataset.sq, w.sq))) best = el;
    if (best) { free.delete(best); pairs.push([best, w.sq]); } else { const el = makePiece(w); layer.append(el); pairs.push([el, w.sq]); }
  }
  for (const el of free) { el.classList.add('gone'); setTimeout(() => el.remove(), 220); }
  for (const [el, sq] of pairs) place(el, sq);
}

function swapPieces(layer, fen, animate) {
  const fill = () => {
    layer.replaceChildren(...fenPieces(fen).map(p => { const el = makePiece(p); el.classList.remove('new'); place(el, p.sq); return el; }));
  };
  if (!animate || reduced.matches) { fill(); return; }
  layer.classList.add('swap');
  setTimeout(() => { fill(); layer.classList.remove('swap'); }, 170);
}

let lastFen = null;
function render(mode) {
  const v = view();
  for (const app of apps) {
    ensureShell(app);
    app.querySelector('.sqs').innerHTML = squaresMarkup(state.flip, v.last);
    const layer = app.querySelector('.pcs');
    if (mode === 'init') swapPieces(layer, v.fen, false);
    else if (mode === 'slide') slidePieces(layer, v.fen);
    else if (v.fen !== lastFen) swapPieces(layer, v.fen, true);
    const svg = app.querySelector('.arrows');
    svg.innerHTML = arrowsMarkup(v.arrows, state.flip);
    svg.classList.remove('fresh'); void svg.getBBox?.(); svg.classList.add('fresh');
    app.querySelector('.evalfill').style.height = `${v.win.toFixed(1)}%`;
    app.querySelector('.panel-body').innerHTML = v.panel;
  }
  lastFen = v.fen;
  updateText();
}

function updateText() {
  document.querySelectorAll('[data-pos]').forEach(b => b.setAttribute('aria-pressed', String(state.ply == null && b.dataset.pos === state.pos)));
  document.querySelectorAll('[data-lines]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.lines === state.lines)));
  document.querySelectorAll('[data-time]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.time === state.time)));
  document.querySelectorAll('[data-flip]').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.flip === 'true') === state.flip)));
  document.querySelectorAll('[data-tb]').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.tb === 'true') === state.tb)));
  const cap = document.querySelector('[data-caption]');
  if (state.ply == null) {
    let text = CAPTIONS[state.pos];
    if (state.pos === 'lucena' && !state.tb) text = 'The Lucena with tablebases off. Stockfish still finds the winning plan, but its score is a guess that keeps growing the longer it searches.';
    cap.textContent = text;
    const run = currentRun();
    const line = run.lines[0];
    document.querySelectorAll('[data-readout]').forEach(r => { r.textContent = `${run.bestSan}, ${line.text}, depth ${run.depth} in ${state.time / 1000} s with ${state.lines} ${state.lines === 1 ? 'line' : 'lines'}.`; });
  }
  reviewText();
}

function reviewText() {
  const ply = Number(scrub.value);
  const n = review.evals.length - 1;
  const cursor = document.querySelector('.graph .cursor');
  if (cursor) cursor.style.transform = `translateX(${(ply / n) * 400}px)`;
  const out = document.querySelector('[data-rv-move]');
  if (!out) return;
  const mv = ply ? review.moves[ply - 1] : null;
  const ev = review.evals[ply];
  let text = 'Starting position.';
  if (mv) {
    const label = `${Math.ceil(ply / 2)}${ply % 2 ? '.' : '…'} ${mv.san}`;
    const mark = mv.cls && mv.cls !== 'good'
      ? ` <span class="mk mk-${mv.cls}">${mv.cls === 'best' ? 'best move' : `${mv.cls}, ${mv.loss.toFixed(1)} points of winning chance lost`}</span>`
      : '';
    text = `<strong>${label}</strong>${mark}`;
  }
  out.innerHTML = `${text} <span class="sub">Engine ${ev.text}</span>`;
}

function set(change, mode) {
  Object.assign(state, change);
  render(mode);
}

document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.pos) set({ pos: b.dataset.pos, ply: null });
  else if (b.dataset.lines) set({ lines: +b.dataset.lines, ply: null });
  else if (b.dataset.time) set({ time: +b.dataset.time, ply: null });
  else if (b.dataset.flip) set({ flip: b.dataset.flip === 'true' }, 'slide');
  else if (b.dataset.tb) set({ tb: b.dataset.tb === 'true', pos: 'lucena', ply: null });
});

scrub.addEventListener('input', () => {
  const ply = Number(scrub.value);
  const step = state.ply != null && Math.abs(ply - state.ply) <= 6;
  set({ ply }, step ? 'slide' : undefined);
});

document.addEventListener('keydown', e => {
  if (e.key !== 'f' && e.key !== 'F') return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, textarea')) return;
  set({ flip: !state.flip }, 'slide');
});

// Entrances: reveal once, then stop watching.
const io = new window.IntersectionObserver(entries => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    en.target.classList.add('in');
    io.unobserve(en.target);
    const num = en.target.querySelector('[data-count]');
    if (num && !reduced.matches) countUp(num);
  }
}, { rootMargin: '0px 0px -12% 0px' });
document.querySelectorAll('[data-reveal]').forEach(el => io.observe(el));

function countUp(el) {
  const target = Number(el.dataset.count);
  const suffix = el.textContent.replace(/[\d.]/g, '');
  const t0 = window.performance.now();
  const tick = now => {
    const k = Math.min(1, (now - t0) / 900);
    el.textContent = `${Math.round(target * (1 - (1 - k) ** 3))}${suffix}`;
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

render('init');
