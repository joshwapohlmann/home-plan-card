import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  distanceToSegment,
  fitsOnSegment,
  inside,
  overlap,
  insideOrOnBoundary,
  selfIntersects,
  signedArea,
  wallsFromPolygons,
  type Point,
} from '../src/geometry.ts';

const square = (x: number, y: number, s: number): Point[] => [
  [x, y],
  [x + s, y],
  [x + s, y + s],
  [x, y + s],
];

test('area of a 300 x 400 rectangle is 120000 (width times height)', () => {
  assert.equal(Math.abs(signedArea([[0, 0], [300, 0], [300, 400], [0, 400]])), 120000);
});

test('area of the L-shape is the 200x200 square minus its 100x100 corner: 30000', () => {
  const l: Point[] = [[0, 0], [200, 0], [200, 100], [100, 100], [100, 200], [0, 200]];
  assert.equal(Math.abs(signedArea(l)), 30000);
});

test('point in polygon: centre is in, a point in the L notch is out', () => {
  const l: Point[] = [[0, 0], [200, 0], [200, 100], [100, 100], [100, 200], [0, 200]];
  assert.equal(inside([50, 50], l), true);
  assert.equal(inside([150, 150], l), false);
  assert.equal(insideOrOnBoundary([200, 50], l), true, 'on the right edge');
});

test('distance from (0, 5) to the segment (0,0)-(10,0) is 5; beyond the end it is the end distance (3-4-5 triangle)', () => {
  const s = { from: [0, 0] as Point, to: [10, 0] as Point };
  assert.equal(distanceToSegment([5, 5], s), 5);
  assert.equal(distanceToSegment([13, 4], s), 5);
});

test('a bow tie self-intersects, a square does not', () => {
  assert.equal(selfIntersects([[0, 0], [100, 100], [100, 0], [0, 100]]), true);
  assert.equal(selfIntersects(square(0, 0, 100)), false);
});

test('two rooms sharing a full edge give 5 walls', () => {
  // 8 edges; the shared edge counts once (7); the two top edges and the two bottom edges are
  // collinear and touch, so each pair is one straight wall (5).
  const walls = wallsFromPolygons([square(0, 0, 100), square(100, 0, 100)]);
  assert.equal(walls.length, 5);
});

test('a room against a longer hallway merges into the hallway edge', () => {
  // Hallway 0..300 x 100..200, room 100..200 x 0..100 sits on the hallway's top edge.
  const hall: Point[] = [[0, 100], [300, 100], [300, 200], [0, 200]];
  const walls = wallsFromPolygons([hall, square(100, 0, 100)]);
  // Hallway 4 edges; room top, left, right are new; room bottom lies within the hallway top.
  assert.equal(walls.length, 7);
  const top = walls.find((w) => w.from[1] === 100 && w.to[1] === 100);
  assert.ok(top);
  assert.deepEqual([Math.min(top.from[0], top.to[0]), Math.max(top.from[0], top.to[0])], [0, 300]);
});

test('an opening fits when its full width lies on the segment', () => {
  const s = { from: [0, 0] as Point, to: [100, 0] as Point };
  assert.equal(fitsOnSegment([50, 0], 80, s), true);
  assert.equal(fitsOnSegment([50, 0], 120, s), false, 'wider than the wall');
  assert.equal(fitsOnSegment([10, 0], 40, s), false, 'sticks out past the start');
  assert.equal(fitsOnSegment([50, 10], 20, s), false, 'off the wall');
});

const rect = (x0: number, y0: number, x1: number, y1: number): Point[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

test('overlap: shapes that share no area (edges or corners only)', () => {
  assert.equal(overlap(square(0, 0, 100), square(100, 0, 100)), false, 'shared full edge');
  assert.equal(overlap(square(0, 0, 100), square(100, 100, 100)), false, 'shared corner only');
  assert.equal(overlap(square(0, 0, 100), square(300, 0, 100)), false, 'apart');
  // Room on a longer hallway edge: the room's lower edge runs inside the hallway's upper edge.
  assert.equal(overlap(rect(0, 100, 300, 200), square(100, 0, 100)), false, 'room against hallway');
  // Square in the notch of the L: touches the L on two edges.
  const l: Point[] = [[0, 0], [200, 0], [200, 100], [100, 100], [100, 200], [0, 200]];
  assert.equal(overlap(l, square(100, 100, 100)), false, 'square in the L notch');
  assert.equal(overlap(square(0, 0, 100), rect(0, 100.4, 100, 200)), false, '0.4 cm gap');
  assert.equal(overlap(square(0, 0, 100), rect(0, 99.6, 100, 200)), false, '0.4 cm overlap, below EPS 0.5 cm');
});

test('overlap: shapes that share area', () => {
  assert.equal(overlap(square(0, 0, 100), square(0, 0, 100)), true, 'identical');
  assert.equal(overlap(square(0, 0, 100), square(0, 0, 100).reverse()), true, 'identical, opposite winding');
  assert.equal(overlap(square(0, 0, 300), square(100, 100, 100)), true, 'inside, no shared edge');
  assert.equal(overlap(square(0, 0, 300), square(0, 100, 100)), true, 'inside, sharing part of an edge');
  assert.equal(overlap(square(100, 100, 100), square(0, 0, 300)), true, 'contained, arguments swapped');
  assert.equal(overlap(square(0, 0, 100), square(50, 50, 100)), true, 'corners overlapping');
  // Plus sign: the bars cross with no vertex of one inside the other, only edge crossings.
  assert.equal(overlap(rect(0, 100, 300, 200), rect(100, 0, 200, 300)), true, 'plus sign');
  assert.equal(overlap(rect(0, 100, 300, 200), rect(100, 0, 200, 101)), true, 'room 1 cm into the hallway');
  const l: Point[] = [[0, 0], [200, 0], [200, 100], [100, 100], [100, 200], [0, 200]];
  assert.equal(overlap(l, square(90, 100, 100)), true, 'square 10 cm into the L');
});
