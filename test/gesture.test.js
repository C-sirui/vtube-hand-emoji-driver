const test = require('node:test');
const assert = require('node:assert/strict');

const { classifyGesture } = require('../dist/gesture.js');

const EXT = 1;
const MID = 0.5;
const CRL = 0;

test('classifies open palm', () => {
  const result = classifyGesture(
    { thumb: EXT, index: EXT, middle: EXT, ring: EXT, pinky: EXT },
    { angleZ: 0 }
  );

  assert.equal(result.key, 'open_palm');
  assert.equal(result.score, 1);
});

test('classifies fist', () => {
  const result = classifyGesture(
    { thumb: CRL, index: CRL, middle: CRL, ring: CRL, pinky: CRL },
    { angleZ: 0 }
  );

  assert.equal(result.key, 'fist');
  assert.equal(result.score, 1);
});

test('classifies thumbs up with positive Z angle', () => {
  const result = classifyGesture(
    { thumb: EXT, index: CRL, middle: CRL, ring: CRL, pinky: CRL },
    { angleZ: 30 }
  );

  assert.equal(result.key, 'thumbs_up');
  assert.equal(result.score, 1);
});

test('classifies thumbs down with negative Z angle', () => {
  const result = classifyGesture(
    { thumb: EXT, index: CRL, middle: CRL, ring: CRL, pinky: CRL },
    { angleZ: -30 }
  );

  assert.equal(result.key, 'thumbs_down');
  assert.equal(result.score, 1);
});

test('returns none for ambiguous hand state', () => {
  const result = classifyGesture(
    { thumb: MID, index: MID, middle: MID, ring: MID, pinky: MID },
    { angleZ: 0 }
  );

  assert.equal(result.key, 'none');
  assert.ok(result.score < 0.6);
});

test('prefers crossed_fingers over peace when middle is partially bent', () => {
  const result = classifyGesture(
    { thumb: 0.3, index: EXT, middle: 0.58, ring: CRL, pinky: CRL },
    { angleZ: 0 }
  );

  assert.equal(result.key, 'crossed_fingers');
});

test('classifies ok instead of open_palm for thumb-index ring shape', () => {
  const result = classifyGesture(
    { thumb: 0.5, index: 0.52, middle: EXT, ring: EXT, pinky: EXT },
    { angleZ: 0 }
  );

  assert.equal(result.key, 'ok');
});

test('classifies pinch instead of point when thumb and index are close', () => {
  const result = classifyGesture(
    { thumb: 0.55, index: 0.68, middle: CRL, ring: CRL, pinky: CRL },
    { angleZ: 0 }
  );

  assert.equal(result.key, 'pinch');
});
