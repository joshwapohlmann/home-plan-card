import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapPoint, snapRectangle } from '../src/editor/snap.ts';
import { addSpace } from '../src/editor/model.ts';
import { wallPieces } from '../src/layout.ts';
import { validatePlan, type Plan, type Point } from '../src/plan.ts';

const empty: Plan = { rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }] };

test('two rectangles side by side share their coordinates and one inner wall', () => {
  // Oracle: A spans x 0..400, y 0..300. B is dragged from (403, 5) to (700, 298), all within the 12 cm radius of A's edges.
  const polygon = snapRectangle(empty, [403, 5], [700, 298], 12);
  // The left side takes A's x = 400, the top takes A's y = 0 and the bottom A's y = 300 (copied, so ===).
  assert.equal(polygon[0]![0], empty.rooms[0]!.polygon[1]![0]);
  assert.equal(polygon[3]![0], 400);
  assert.equal(polygon[0]![1], 0);
  assert.equal(polygon[2]![1], 300);
  assert.deepEqual(polygon[1], [700, 0]);
  const { plan } = addSpace(empty, 'room', polygon, 'B');
  assert.equal(validatePlan(plan).ok, true);
  // Arithmetic: the shared edge is x = 400 from y 0 to 300, an inner wall of length 300; the other pieces are outer.
  const inner = wallPieces(plan).filter((w) => !w.outer);
  assert.equal(inner.length, 1);
  assert.deepEqual(inner[0]!.from[0], 400);
  assert.deepEqual(inner[0]!.to[0], 400);
  assert.equal(Math.abs(inner[0]!.to[1] - inner[0]!.from[1]), 300);
});

test('snapPoint priorities: vertex, edge, none', () => {
  assert.deepEqual(snapPoint(empty, [395, 5], { radius: 12 }).kind, 'vertex');
  assert.deepEqual(snapPoint(empty, [395, 5], { radius: 12 }).point, [400, 0]);
  const e = snapPoint(empty, [405, 150], { radius: 12 });
  assert.equal(e.kind, 'edge');
  assert.deepEqual(e.point, [400, 150]);
  assert.equal(snapPoint(empty, [600, 600], { radius: 12 }).kind, 'none');
  // ignore: the dragged vertex itself is no target
  assert.notEqual(snapPoint(empty, [399, 1], { radius: 12, ignore: { space: 'a', vertex: 1 } }).kind, 'vertex');
});

test('an L-shaped room drawn with angle snap has only 90 degree corners', () => {
  // Oracle: the dot product of the edge vectors meeting at a right angle is 0.
  const none: Plan = { rooms: [] };
  const clicks: Point[] = [[503, 4], [497, 203], [196, 208], [203, 497], [2, 494]];
  const ring: Point[] = [[0, 0]];
  for (const c of clicks) ring.push(snapPoint(none, c, { radius: 12, from: ring.at(-1)! }).point);
  assert.deepEqual(ring, [[0, 0], [503, 0], [503, 203], [196, 203], [196, 497], [2, 497]]);
  // closing edge: the last point is on x = 0 only if the user clicks there; the final click is locked to the start's column.
  ring.splice(5, 1, snapPoint(none, [0, 490], { radius: 12, from: ring[4]! }).point);
  assert.deepEqual(ring[5], [0, 497]);
  for (let i = 0; i < ring.length; i++) {
    const a: Point = ring[i]!;
    const b: Point = ring[(i + 1) % ring.length]!;
    const c: Point = ring[(i + 2) % ring.length]!;
    assert.equal(0 + (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]), 0, `corner ${(i + 1) % ring.length}`);
  }
  assert.equal(validatePlan({ rooms: [{ id: 'l', name: 'L', polygon: ring }] }).ok, true);
});

test('angle snap meets a neighbouring edge in reach at the axis line', () => {
  // from (100, 150) pointing right at (395, 153): the axis y = 150 meets A's right edge x = 400 at (400, 150).
  const r = snapPoint(empty, [395, 153], { radius: 12, from: [100, 150] });
  assert.equal(r.kind, 'angle');
  assert.deepEqual(r.point, [400, 150]);
  assert.deepEqual(snapPoint(empty, [250, 153], { radius: 12, from: [100, 150] }).point, [250, 150]);
  assert.equal(snapPoint(empty, [250, 153], { radius: 12, from: [100, 150], angle: false }).kind, 'none');
});

test('an L-shaped room from clicks alone closes exactly', () => {
  // Oracle: every corner is a right angle (dot product of meeting edges 0). Clicks are off by up to 4 cm; no corner is given by hand.
  const none: Plan = { rooms: [] };
  const clicks: Point[] = [[10, 10], [503, 14], [499, 213], [196, 208], [203, 497], [12, 500]];
  const ring: Point[] = [];
  const kinds: string[] = [];
  for (const c of clicks) {
    const s = ring.length ? snapPoint(none, c, { radius: 12, from: ring.at(-1)!, draft: ring }) : { point: c, kind: 'none' as const };
    ring.push(s.point);
    kinds.push(s.kind);
  }
  assert.deepEqual(kinds, ['none', 'angle', 'angle', 'angle', 'angle', 'close']);
  // closing corner: on the axis line through the previous point (same y) and the one through the first (same x), bit-identical.
  assert.ok(ring[5]![0] === ring[0]![0] && ring[5]![1] === ring[4]![1]);
  assert.deepEqual(ring[5], [10, 497]);
  for (let i = 0; i < ring.length; i++) {
    const a: Point = ring[i]!;
    const b: Point = ring[(i + 1) % ring.length]!;
    const c: Point = ring[(i + 2) % ring.length]!;
    assert.equal(0 + (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]), 0, `corner ${(i + 1) % ring.length}`);
  }
  assert.equal(validatePlan({ rooms: [{ id: 'l', name: 'L', polygon: ring }] }).ok, true);
});

test('draft vertices are snap targets', () => {
  const none: Plan = { rooms: [] };
  const r = snapPoint(none, [103, 98], { radius: 12, draft: [[0, 0], [100, 100]] });
  assert.deepEqual([r.kind, r.point, r.target], ['vertex', [100, 100], { draft: 1 }]);
});
