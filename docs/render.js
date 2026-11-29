// Pure rendering helpers shared by the page script and the build-time prerender.

export const BEST_COLOR = '#d8a24a';
export const ALT_COLOR = '#3f6d8f';
const FILES = 'abcdefgh';

/** Pieces from a FEN as { sq: 'e4', code: 'wP' } entries. */
export function fenPieces(fen) {
  const out = [];
  fen.split(' ')[0].split('/').forEach((row, r) => {
    let c = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { c += Number(ch); continue; }
      const code = (ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase();
      out.push({ sq: FILES[c] + (8 - r), code });
      c++;
    }
  });
  return out;
}

/** Display column and row (0-7, top-left origin) of a square. */
export function squareXY(sq, flipped) {
  const c = FILES.indexOf(sq[0]);
  const r = 8 - Number(sq[1]);
  return flipped ? [7 - c, 7 - r] : [c, r];
}

export function squaresMarkup(flipped, last) {
  let html = '';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const c = flipped ? 7 - x : x;
      const r = flipped ? 7 - y : y;
      const sq = FILES[c] + (8 - r);
      const light = (x + y) % 2 === 0;
      let coord = '';
      if (x === 0) coord += `<span class="coord rank">${8 - r}</span>`;
      if (y === 7) coord += `<span class="coord file">${FILES[c]}</span>`;
      const hl = last && (last.slice(0, 2) === sq || last.slice(2, 4) === sq) ? ' last' : '';
      html += `<div class="sq ${light ? 'l' : 'd'}${hl}">${coord}</div>`;
    }
  }
  return html;
}

export function pieceMarkup(p, flipped, base = 'pieces/') {
  const [x, y] = squareXY(p.sq, flipped);
  return `<img class="pc" src="${base}${p.code}.svg" alt="" data-sq="${p.sq}" data-code="${p.code}" style="--x:${x};--y:${y}">`;
}

function arrow(uci, flipped, color, width, opacity) {
  if (!uci) return '';
  const [c1, r1] = squareXY(uci.slice(0, 2), flipped);
  const [c2, r2] = squareXY(uci.slice(2, 4), flipped);
  const x1 = c1 + 0.5; const y1 = r1 + 0.5; const x2 = c2 + 0.5; const y2 = r2 + 0.5;
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (!len) return '';
  const ux = (x2 - x1) / len; const uy = (y2 - y1) / len;
  const head = Math.min(0.42, len * 0.5); const half = width * 1.6;
  const bx = x2 - ux * head; const by = y2 - uy * head;
  const f = n => n.toFixed(3);
  return `<g opacity="${opacity}"><line x1="${f(x1)}" y1="${f(y1)}" x2="${f(bx)}" y2="${f(by)}" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`
    + `<polygon points="${f(x2)},${f(y2)} ${f(bx - uy * half)},${f(by + ux * half)} ${f(bx + uy * half)},${f(by - ux * half)}" fill="${color}"/></g>`;
}

/** Best move in amber, up to two alternatives in slate blue underneath. */
export function arrowsMarkup(ucis, flipped) {
  let html = '';
  for (let i = Math.min(ucis.length, 3) - 1; i >= 1; i--) html += arrow(ucis[i], flipped, ALT_COLOR, 0.11, 0.6);
  return html + arrow(ucis[0], flipped, BEST_COLOR, 0.17, 0.9);
}

/** Lichess win chance for White (0-100) from a White-POV score. */
export function winPercent(score) {
  if (!score) return 50;
  if (score.mate != null) return score.mate > 0 ? 100 : 0;
  if (Math.abs(score.cp) >= 15000) return score.cp > 0 ? 100 : 0;
  const cp = Math.max(-1000, Math.min(1000, score.cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

export function wdlText(wdl) {
  if (!wdl) return '';
  const pct = n => `${Math.round(n / 10)}%`;
  return `White ${pct(wdl[0])}  Draw ${pct(wdl[1])}  Black ${pct(wdl[2])}`;
}

export function fmtNodes(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${Math.round(n / 1e6)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(n);
}

const NAMES = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' };

/** Code of the piece standing on a square, for the move box. */
export function pieceOn(fen, sq) {
  return fenPieces(fen).find(p => p.sq === sq)?.code ?? null;
}

export function pieceName(code) {
  return code ? NAMES[code[1]] : '';
}

/** One app panel's worth of markup for an analysis run. */
export function panelMarkup(run, fen, turn, base = 'pieces/') {
  const top = run.lines[0];
  const code = pieceOn(fen, run.best.slice(0, 2));
  const side = turn === 'w' ? 'White' : 'Black';
  const reply = top.san[1] ? `, then ${top.san[1].replace(/^\d+\.(\.\.)?\s?/, '')}` : '';
  let sub;
  if (top.score.mate != null) {
    const m = top.score.mate;
    sub = `${m > 0 ? 'White' : 'Black'} mates in ${Math.abs(m)}`;
  } else if (Math.abs(top.score.cp) >= 15000) {
    sub = `Tablebase win for ${top.score.cp > 0 ? 'White' : 'Black'}${reply}`;
  } else {
    sub = `Best for ${side}${reply}`;
  }
  const lines = run.lines.map(l => `<li><span class="ls">${l.text}</span><span class="lm">${l.san.join(' ')}</span></li>`).join('');
  const [w, d, b] = top.wdl || [0, 1000, 0];
  return `<div class="card hero-row">
      <div class="pbox">${code ? `<img src="${base}${code}.svg" alt="${pieceName(code)}">` : ''}</div>
      <div class="mvwrap"><div class="mv">${run.bestSan}</div><div class="sub">${sub}</div></div>
      <div class="score">${top.text}</div>
    </div>
    <div class="wdl"><div class="wdlbar"><i class="w" style="width:${w / 10}%"></i><i class="d" style="width:${d / 10}%"></i><i class="b" style="width:${b / 10}%"></i></div>
      <div class="wdltext">${wdlText(top.wdl)}</div></div>
    <ol class="lines">${lines}</ol>
    <div class="stats"><span>depth ${run.depth}/${run.seldepth}</span><span>${fmtNodes(run.nodes)} nodes</span><span>${fmtNodes(run.nps)}/s</span><span>${(run.time / 1000).toFixed(1)}s</span>${run.tbhits ? `<span>${run.tbhits} TB hits</span>` : ''}</div>`;
}
