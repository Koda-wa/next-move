import { test } from 'node:test';
import assert from 'node:assert/strict';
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
  assert.ok(gameAccuracy([100, 100, 10]) < gameAccuracy([100, 100, 100]));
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
