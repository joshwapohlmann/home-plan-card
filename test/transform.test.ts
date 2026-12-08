import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDENTITY, angleOf, apply, bestTurn, compose, fitMatrix, gestureDelta, invert, rotate, scaleOf, translate, type Matrix } from '../src/transform.ts';
import type { Point } from '../src/geometry.ts';

const close = (actual: Point | Matrix, expected: Point | Matrix, msg?: string) =>
  assert.ok(actual.every((v, i) => Math.abs(v - expected[i]!) < 1e-9), `${msg ?? ''} ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);

test('rotate(90) turns clockwise on screen: x axis onto y axis (y points down)', () => {
  close(apply(rotate(90), [1, 0]), [0, 1]);
  close(apply(rotate(180), [1, 2]), [-1, -2]);
});

test('a matrix times its inverse is the identity', () => {
  const m = compose(translate(30, -7), rotate(33), [2, 0, 0, 2, 0, 0]);
  close(compose(m, invert(m)), IDENTITY);
  assert.ok(Math.abs(scaleOf(m) - 2) < 1e-9);
  assert.ok(Math.abs(angleOf(m) - 33) < 1e-9);
});

// Portrait plan 1000 x 2000 cm in a landscape view 1600 x 900 px, no padding:
// turn 0/180 scale min(1600/1000, 900/2000) = 0.45; turn 90/270 scale min(1600/2000, 900/1000) = 0.8.
const portrait = { x0: 0, y0: 0, x1: 1000, y1: 2000 };
const landscape = { width: 1600, height: 900 };

test('best turn: a portrait plan turns a quarter in a landscape view', () => {
  assert.equal(bestTurn(portrait, landscape, 0), 90);
  assert.equal(bestTurn(portrait, landscape, 0, 270), 270, 'preference among the tied 90 and 270');
  assert.equal(bestTurn(portrait, landscape, 0, 0), 90, 'preference ignored when it fits worse');
  assert.equal(bestTurn(portrait, { width: 900, height: 1600 }, 0), 0, 'portrait view keeps it upright');
});

test('best turn: square plan in a square view ties all four turns', () => {
  const sq = { x0: 0, y0: 0, x1: 500, y1: 500 };
  assert.equal(bestTurn(sq, { width: 300, height: 300 }, 10), 0);
  assert.equal(bestTurn(sq, { width: 300, height: 300 }, 10, 180), 180);
});

test('best turn: padding counts; 1000 x 990 plan in 1010 x 1000 view with 5 px padding', () => {
  // turn 0: min(1000/1000, 990/990) = 1; turn 90: min(1000/990, 990/1000) = 0.99 -> 0.
  assert.equal(bestTurn({ x0: 0, y0: 0, x1: 1000, y1: 990 }, { width: 1010, height: 1000 }, 5), 0);
});

test('fit matrix: turned 90, the plan fills the width and is centred', () => {
  const m = fitMatrix(portrait, landscape, 90, 0);
  // centre (500, 1000) -> view centre; corner (0,0): (-500,-1000)*0.8 = (-400,-800), turned (800,-400), + (800,450).
  close(apply(m, [500, 1000]), [800, 450]);
  close(apply(m, [0, 0]), [1600, 50]);
  close(apply(m, [1000, 2000]), [0, 850]);
});

test('gesture delta keeps each finger on the same plan point', () => {
  // Fingers (100,100),(300,100) -> (200,200),(200,600): distance 200 -> 400 (x2), direction 0 -> 90 degrees.
  const d = gestureDelta([200, 100], [200, 400], 2, 90);
  close(apply(d, [100, 100]), [200, 200]);
  close(apply(d, [300, 100]), [200, 600]);
});
