import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { winPercent, moveAccuracy, classify, gameAccuracy, judgeLine } from '../renderer/lib/review.js';

test('win percent model', () => {
  assert.equal(winPercent({ cp: 0 }), 50);
  assert.ok(Math.abs(winPercent({ cp: 300 }) + winPercent({ cp: -300 }) - 100) < 1e-9, 'symmetric');
  assert.ok(winPercent({ cp: 100 }) > 58 && winPercent({ cp: 100 }) < 60);
  assert.equal(winPercent({ cp: 5000 }), winPercent({ cp: 1000 }), 'clamped');
  assert.equal(winPercent({ mate: 3 }), 100);
  assert.equal(winPercent({ mate: -1 }), 0);
  assert.equal(winPercent({ mate: 0, mated: 'w' }), 0);
  assert.equal(winPercent({ mate: 0, mated: 'b' }), 100);
  assert.equal(winPercent(null), 50);
});

test('move accuracy and classification', () => {
  assert.ok(moveAccuracy(60, 60) > 99);
  assert.ok(moveAccuracy(80, 20) < 10);
  assert.ok(moveAccuracy(30, 50) > 99, 'gaining is never punished');
  assert.equal(classify(0, true), 'best');
  assert.equal(classify(4.9, false), 'good');
  assert.equal(classify(5, false), 'inaccuracy');
  assert.equal(classify(10, false), 'mistake');
  assert.equal(classify(15, false), 'blunder');
  assert.equal(gameAccuracy([]), null);
  const even = accuracies => gameAccuracy(accuracies.map(accuracy => ({ accuracy, weight: 1 })));
  assert.ok(even([100, 100, 10]) < even([100, 100, 100]));
});

test('judging a line from both sides', () => {
  const positions = [
    { turn: 'w', eval: { score: { cp: 30 }, best: 'e2e4' } },
    { turn: 'b', eval: { score: { cp: 25 }, best: 'e7e5' } },
    { turn: 'w', eval: { score: { cp: 400 }, best: 'd1h5' } },   // Black blundered
    { turn: 'b', eval: { score: { cp: -200 }, best: 'a7a6' } },  // White blundered back
  ];
  const moves = [{ uci: 'e2e4' }, { uci: 'g7g5' }, { uci: 'b1c3' }];
  const { marks, sides } = judgeLine(positions, moves);
  assert.equal(marks[0].cls, 'best');
  assert.equal(marks[1].cls, 'blunder');
  assert.equal(marks[2].cls, 'blunder');
  assert.equal(sides.b.blunder, 1);
  assert.equal(sides.w.blunder, 1);
  assert.equal(sides.w.moves, 2);
  assert.ok(sides.w.accuracy < 100);
});

test('moves with missing evaluations are skipped', () => {
  const positions = [{ turn: 'w', eval: { score: { cp: 0 }, best: null } }, { turn: 'b', eval: null }];
  const { marks, sides } = judgeLine(positions, [{ uci: 'e2e4' }]);
  assert.equal(marks[0], null);
  assert.equal(sides.w.accuracy, null);
});

test('checkmate delivered is not a mistake', () => {
  const positions = [
    { turn: 'w', eval: { score: { mate: 1 }, best: 'd1h5' } },
    { turn: 'b', eval: { score: { mate: 0, mated: 'b' }, best: null } },
  ];
  const { marks } = judgeLine(positions, [{ uci: 'd1h5' }]);
  assert.equal(marks[0].cls, 'best');
  assert.ok(marks[0].accuracy > 99);
});

// Evaluations and accuracies from the JSON export of lichess.org games (?evals=true&accuracy=true).
const lichessGames = JSON.parse(readFileSync(new URL('./fixtures/lichess-accuracy.json', import.meta.url), 'utf8'));
// The export has no evaluation of the start position, so this typical engine value stands in.
const START_SCORE = { cp: 15 };
// Known difference from lichess: Black in 6p6wZYne shows 60 where lichess shows 61.
const OFF_BY_ONE = { '6p6wZYne': [0, -1] };

function judgeExport(evals) {
  // In the export, { mate: 0 } follows the mating move; even plies are White's moves.
  const score = (e, i) => (e.mate === 0 ? { mate: 0, mated: i % 2 === 0 ? 'b' : 'w' } : e);
  const scores = [START_SCORE, ...evals.map(score)];
  const positions = scores.map((s, i) => ({ turn: i % 2 === 0 ? 'w' : 'b', eval: { score: s, best: null } }));
  return judgeLine(positions, evals.map(() => ({ uci: '' })));
}

for (const [id, game] of Object.entries(lichessGames)) {
  test(`game accuracy matches lichess: ${id}`, () => {
    const { sides } = judgeExport(game.evals);
    const expected = game.accuracy.map((a, side) => a + (OFF_BY_ONE[id]?.[side] ?? 0));
    assert.deepEqual([Math.round(sides.w.accuracy), Math.round(sides.b.accuracy)], expected);
  });
}

test('game accuracy of very short and partly evaluated lines', () => {
  const at = (turn, cp) => ({ turn, eval: cp == null ? null : { score: { cp }, best: null } });
  const one = judgeLine([at('b', 0), at('w', 0)], [{ uci: 'e7e5' }]);
  assert.equal(Math.round(one.sides.b.accuracy), 100);
  assert.equal(one.sides.w.accuracy, null);
  const gap = judgeLine([at('w', 0), at('b', 0), at('w'), at('b', 0), at('w', 0)], Array(4).fill({ uci: '' }));
  assert.deepEqual([gap.sides.w.moves, gap.sides.b.moves], [1, 1]);
  assert.equal(Math.round(gap.sides.w.accuracy), 100);
  assert.equal(Math.round(gap.sides.b.accuracy), 100);
});

test('a missed forced mate keeps its per move accuracy', () => {
  const positions = [
    { turn: 'w', eval: { score: { mate: 2 }, best: 'd1h5' } },
    { turn: 'b', eval: { score: { cp: 1000 }, best: null } },
  ];
  const { marks, sides } = judgeLine(positions, [{ uci: 'a2a3' }]);
  assert.equal(marks[0].accuracy, moveAccuracy(100, winPercent({ cp: 1000 })));
  assert.equal(Math.round(sides.w.accuracy), 100);
});

// White-POV scores from the mover's side, so each case below is checked for both colours.
function judgeFor(mover, before, after, best = null) {
  const sign = mover === 'w' ? 1 : -1;
  const whitePov = ({ cp, mate }) => (cp != null ? { cp: sign * cp } : { mate: sign * mate });
  const positions = [
    { turn: mover, eval: { score: whitePov(before), best } },
    { turn: mover === 'w' ? 'b' : 'w', eval: { score: whitePov(after), best: null } },
  ];
  return judgeLine(positions, [{ uci: 'a2a3' }]);
}

const mateCases = [
  ['lost mate, more than 9.99 ahead', { mate: 1 }, { cp: 1000 }, 'inaccuracy'],
  ['lost mate, exactly 9.99 ahead', { mate: 3 }, { cp: 999 }, 'mistake'],
  ['lost mate, more than 7.00 ahead', { mate: 3 }, { cp: 701 }, 'mistake'],
  ['lost mate, exactly 7.00 ahead', { mate: 3 }, { cp: 700 }, 'blunder'],
  ['lost mate, now being mated', { mate: 3 }, { mate: -2 }, 'blunder'],
  ['walked into mate, more than 9.99 behind', { cp: -1000 }, { mate: -4 }, 'inaccuracy'],
  ['walked into mate, exactly 9.99 behind', { cp: -999 }, { mate: -4 }, 'mistake'],
  ['walked into mate, more than 7.00 behind', { cp: -701 }, { mate: -4 }, 'mistake'],
  ['walked into mate, exactly 7.00 behind', { cp: -700 }, { mate: -4 }, 'blunder'],
  ['walked into mate from a level position', { cp: 0 }, { mate: -4 }, 'blunder'],
  ['mate kept but longer', { mate: 2 }, { mate: 9 }, 'good'],
  ['mated either way', { mate: -9 }, { mate: -1 }, 'good'],
  ['mate found', { cp: 500 }, { mate: 5 }, 'good'],
  ['mate escaped', { mate: -3 }, { cp: -900 }, 'good'],
];

for (const mover of ['w', 'b']) {
  test(`forced mates lost or walked into (${mover} to move)`, () => {
    for (const [name, before, after, cls] of mateCases) {
      const { marks, sides } = judgeFor(mover, before, after);
      assert.equal(marks[0].cls, cls, name);
      if (cls !== 'good') assert.equal(sides[mover][cls], 1, name);
    }
    assert.equal(judgeFor(mover, { mate: 1 }, { cp: 900 }, 'a2a3').marks[0].cls, 'best');
  });
}
