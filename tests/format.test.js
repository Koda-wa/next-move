import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtScore, tbResult, whiteAhead } from '../renderer/lib/format.js';

test('score formatting', () => {
  assert.equal(fmtScore(null), '–');
  assert.equal(fmtScore({ cp: 0 }), '0.00');
  assert.equal(fmtScore({ cp: 35 }), '+0.35');
  assert.equal(fmtScore({ cp: -120 }), '−1.20');
  assert.equal(fmtScore({ cp: 8500 }), '+85.00', 'large ordinary evaluation');
  assert.equal(fmtScore({ mate: 3 }), '+M3');
  assert.equal(fmtScore({ mate: -2 }), '−M2');
  assert.equal(fmtScore({ mate: 0, mated: 'b' }), '#');
});

test('tablebase results', () => {
  assert.equal(tbResult({ cp: 19990 }), 1);
  assert.equal(tbResult({ cp: 20000 - 246 }), 1, 'longest distance Stockfish reports');
  assert.equal(tbResult({ cp: -19975 }), -1);
  assert.equal(tbResult({ cp: 8500 }), 0);
  assert.equal(tbResult({ mate: 5 }), 0);
  assert.equal(tbResult(null), 0);
  assert.equal(fmtScore({ cp: 19990 }), '+TB');
  assert.equal(fmtScore({ cp: -19975 }), '−TB');
  assert.equal(whiteAhead({ cp: -19975 }), false);
});
