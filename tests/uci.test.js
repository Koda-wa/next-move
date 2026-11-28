import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInfo, toWhitePov, UciEngine } from '../renderer/lib/uci.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const BLACK = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

/** A fake engine connection that records commands and lets the test feed output. */
function fakeTransport() {
  const t = { sent: [], line: null, exit: null };
  t.send = cmd => t.sent.push(cmd);
  t.onLine = cb => { t.line = cb; };
  t.onExit = cb => { t.exit = cb; };
  t.take = () => t.sent.splice(0);
  return t;
}

async function readyEngine() {
  const t = fakeTransport();
  const e = new UciEngine(t);
  e.setOption('Threads', 24);
  e.start();
  t.line('id name Stockfish 19');
  t.line('uciok');
  t.line('readyok');
  t.take();
  return { t, e };
}

test('parseInfo reads Stockfish output', () => {
  const i = parseInfo('info depth 24 seldepth 33 multipv 2 score cp -17 wdl 40 900 60 nodes 1234 nps 15000000 hashfull 12 tbhits 0 time 82 pv e2e4 e7e5 g1f3');
  assert.deepEqual(i.score, { cp: -17 });
  assert.deepEqual(i.wdl, [40, 900, 60]);
  assert.equal(i.multipv, 2);
  assert.equal(i.depth, 24);
  assert.deepEqual(i.pv, ['e2e4', 'e7e5', 'g1f3']);
  assert.equal(parseInfo('info depth 10 score cp 20 upperbound nodes 5 pv e2e4').bound, 'upper');
  assert.equal(parseInfo('info string NNUE evaluation enabled').string, 'NNUE evaluation enabled');
  assert.equal(parseInfo('bestmove e2e4'), null);
});

test('scores are converted to White\'s point of view', () => {
  assert.deepEqual(toWhitePov(START, { cp: 30 }, [100, 800, 100]), { score: { cp: 30 }, wdl: [100, 800, 100] });
  assert.deepEqual(toWhitePov(BLACK, { cp: 30 }, [500, 400, 100]), { score: { cp: -30 }, wdl: [100, 400, 500] });
  assert.deepEqual(toWhitePov(BLACK, { mate: -2 }, null), { score: { mate: 2 }, wdl: null });
});

test('start-up sends options before isready and becomes ready', () => {
  const t = fakeTransport();
  const e = new UciEngine(t);
  const states = [];
  e.on(ev => states.push(ev.state));
  e.setOption('Threads', 24);
  e.setOption('Hash', 1024);
  e.start();
  assert.deepEqual(t.take(), ['uci']);
  t.line('id name Stockfish 19');
  t.line('uciok');
  assert.deepEqual(t.take(), ['setoption name Threads value 24', 'setoption name Hash value 1024', 'isready']);
  t.line('readyok');
  assert.equal(e.state, 'ready');
  assert.equal(e.name, 'Stockfish 19');
  assert.deepEqual(states, ['starting', 'ready']);
});

test('a search sends MultiPV, position and go, and resolves on bestmove', async () => {
  const { t, e } = await readyEngine();
  const updates = [];
  const job = e.search({ fen: START, multipv: 2, movetime: 3000, onUpdate: j => updates.push(j.maxDepth) });
  assert.deepEqual(t.take(), ['setoption name MultiPV value 2', `position fen ${START}`, 'go movetime 3000']);
  t.line('info depth 1 seldepth 1 multipv 1 score cp 20 nodes 20 nps 1000 pv e2e4');
  t.line('info depth 1 seldepth 1 multipv 2 score cp 10 nodes 30 nps 1000 pv d2d4');
  t.line('info depth 2 seldepth 2 multipv 1 score cp 25 lowerbound nodes 40 pv e2e4');
  t.line('bestmove e2e4 ponder e7e5');
  const res = await job.promise;
  assert.equal(res.bestmove, 'e2e4');
  assert.equal(res.lines.length, 2);
  assert.deepEqual(res.lines[0].score, { cp: 20 }, 'bound lines are ignored');
  assert.deepEqual(updates, [1, 1]);
});

test('an alternative line reported only with a bound score stays in view', async () => {
  const { t, e } = await readyEngine();
  const job = e.search({ fen: START, multipv: 3, movetime: 3000 });
  t.take();
  for (const [pv, move] of [[1, 'e2e4'], [2, 'd2d4'], [3, 'c2c4']]) {
    t.line(`info depth 19 seldepth 30 multipv ${pv} score cp ${30 - pv * 10} nodes 100 pv ${move}`);
  }
  t.line('info depth 21 seldepth 32 multipv 1 score cp 21 nodes 200 pv e2e4'); // line 3 is now two iterations old
  t.line('info depth 21 seldepth 32 multipv 2 score cp 10 nodes 200 pv d2d4');
  t.line('info depth 21 seldepth 32 multipv 3 score cp -5 upperbound nodes 200 pv c2c4');
  t.line('info depth 21 seldepth 32 multipv 2 score cp 5 lowerbound nodes 210 pv g1f3');
  t.line('bestmove e2e4');
  const res = await job.promise;
  assert.equal(res.lines.length, 3);
  assert.deepEqual(res.lines.map(l => l.pv[0]), ['e2e4', 'd2d4', 'c2c4']);
  assert.deepEqual(res.lines[2].score, { cp: -5 }, 'the bound line fills the empty slot');
  assert.deepEqual(res.lines[1].score, { cp: 10 }, 'an exact line is not replaced by a bound');
});

test('a new search waits for the old bestmove and ignores old output', async () => {
  const { t, e } = await readyEngine();
  const first = e.search({ fen: START, multipv: 1, infinite: true });
  t.take();
  const second = e.search({ fen: BLACK, multipv: 1, movetime: 1000 });
  assert.deepEqual(t.take(), ['stop'], 'only stop until the first search has finished');
  t.line('info depth 30 multipv 1 score cp 99 nodes 1 pv d2d4'); // late output of the first search
  t.line('bestmove d2d4');
  assert.equal(await first.promise, null, 'replaced search resolves null');
  assert.deepEqual(t.take(), [`position fen ${BLACK}`, 'go movetime 1000']);
  t.line('info depth 5 multipv 1 score cp 40 nodes 9 pv e7e5');
  t.line('bestmove e7e5');
  const res = await second.promise;
  assert.equal(res.lines.length, 1);
  assert.deepEqual(res.lines[0].score, { cp: -40 }, 'black-to-move score flipped');
  assert.equal(res.maxDepth, 5);
});

test('only the newest of several queued searches runs', async () => {
  const { t, e } = await readyEngine();
  const a = e.search({ fen: START, multipv: 1, infinite: true });
  const b = e.search({ fen: START, multipv: 1, movetime: 500 });
  const c = e.search({ fen: BLACK, multipv: 1, movetime: 700 });
  assert.equal(await b.promise, null);
  t.take();
  t.line('bestmove e2e4');
  assert.equal(await a.promise, null);
  assert.deepEqual(t.take(), [`position fen ${BLACK}`, 'go movetime 700']);
  t.line('bestmove e7e5');
  assert.equal((await c.promise).bestmove, 'e7e5');
});

test('stop keeps the result of the running search', async () => {
  const { t, e } = await readyEngine();
  const job = e.search({ fen: START, multipv: 1, infinite: true });
  t.take();
  t.line('info depth 12 multipv 1 score cp 18 nodes 100 nps 10 pv e2e4');
  e.stop();
  e.stop();
  assert.deepEqual(t.take(), ['stop'], 'stop is sent once');
  t.line('bestmove e2e4');
  const res = await job.promise;
  assert.equal(res.bestmove, 'e2e4');
  assert.equal(res.lines[0].depth, 12);
});

test('options changed during a search are sent after it ends', async () => {
  const { t, e } = await readyEngine();
  e.search({ fen: START, multipv: 1, movetime: 100 });
  t.take();
  e.setOption('Hash', 2048);
  assert.deepEqual(t.take(), []);
  t.line('bestmove e2e4');
  assert.deepEqual(t.take(), ['setoption name Hash value 2048']);
});

test('engine restart re-initialises and runs the queued search', async () => {
  const { t, e } = await readyEngine();
  const lost = e.search({ fen: START, multipv: 1, movetime: 100 });
  t.take();
  t.exit(0);
  assert.equal(await lost.promise, null);
  assert.deepEqual(t.take(), ['uci']);
  const next = e.search({ fen: BLACK, multipv: 1, movetime: 100 });
  assert.deepEqual(t.take(), [], 'waits for the engine to be ready');
  t.line('uciok');
  assert.deepEqual(t.take(), ['setoption name Threads value 24', 'setoption name MultiPV value 1', 'isready']);
  t.line('readyok');
  assert.deepEqual(t.take(), [`position fen ${BLACK}`, 'go movetime 100']);
  t.line('bestmove e7e5');
  assert.equal((await next.promise).bestmove, 'e7e5');
});

test('engine errors are reported', async () => {
  const { t, e } = await readyEngine();
  const job = e.search({ fen: START, multipv: 1, movetime: 100 });
  t.take();
  t.line('info string CRITICAL ERROR: Command `position fen x` failed. Reason: Invalid FEN.');
  t.line('bestmove (none)');
  const res = await job.promise;
  assert.equal(res.error, 'Invalid FEN.');
  assert.equal(res.bestmove, null);

  const states = [];
  e.on(ev => states.push(ev.state));
  t.exit(1, 'could not start');
  assert.equal(e.state, 'dead');
  assert.equal(e.error, 'could not start');
  assert.deepEqual(states, ['dead']);
});
