import { test } from 'node:test';
import assert from 'node:assert/strict';
import { declutter, leader, measured, rerunOnLayout, type Box, type Wall } from '../src/declutter.ts';

/** True when two boxes share area (touching edges allowed). */
const hits = (a: Box, b: Box) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2;
const moved = (b: Box, [dx, dy]: [number, number]): Box => ({ ...b, x: b.x + dx, y: b.y + dy });

const GAP = 2;
/** Distance from a point to a horizontal or vertical wall segment's axis, for the oracle below. */
const wallGap = (b: Box, w: Wall) => {
  const [x0, x1, y0, y1] = [b.x - b.w / 2, b.x + b.w / 2, b.y - b.h / 2, b.y + b.h / 2];
  const [lx, hx] = [Math.min(w.from[0], w.to[0]), Math.max(w.from[0], w.to[0])];
  const [ly, hy] = [Math.min(w.from[1], w.to[1]), Math.max(w.from[1], w.to[1])];
  return Math.hypot(Math.max(x0 - hx, lx - x1, 0), Math.max(y0 - hy, ly - y1, 0));
};

test('a free marker does not move', () => {
  const name = { x: 100, y: 100, w: 60, h: 16 };
  assert.deepEqual(declutter([name], [{ x: 300, y: 100, w: 32, h: 32 }, { x: 100, y: 300, w: 92, h: 28 }]), [[0, 0], [0, 0]]);
});

test('a marker on a wall moves into its room', () => {
  // Room x 0..200 right of a wall along x = 0 (y 0..200) drawn 12 px thick (half 6). The 32 x 32
  // marker at (0, 100) sits on the wall. Steps are 16 px; a spot is free when the box's left edge
  // is at least half + GAP = 8 px from the axis, so its centre x >= 24: the first multiple of 16
  // is 32 (index 2). Left of the wall lies outside the room, so (32, 0) is the nearest home spot.
  const wall: Wall = { from: [0, 0], to: [0, 200], half: 6 };
  const marker = { x: 0, y: 100, w: 32, h: 32, home: (x: number, y: number) => x > 0 && x < 200 && y > 0 && y < 200 };
  const [o] = declutter([], [marker], { walls: [wall] });
  assert.deepEqual(o, [32, 0]);
  assert.ok(wallGap(moved(marker, o!), wall) >= 6 + GAP);
});

test('a marker on a door swing moves off it', () => {
  // The swing's bounding box is 60 x 60 at (100, 50); the 32 x 32 marker at its centre is free
  // only when |dx| or |dy| >= (60 + 32) / 2 + GAP = 48. Steps of 16: the nearest offsets are 3
  // steps (48 px) straight along an axis, and no diagonal 2 or 3 steps (45 px, 68 px) beats it
  // while staying blocked, so the move is exactly 48 px.
  const swing = { x: 100, y: 50, w: 60, h: 60 };
  const marker = { x: 100, y: 50, w: 32, h: 32, home: (x: number, y: number) => x > 0 && x < 200 && y > 0 && y < 200 };
  const [o] = declutter([swing], [marker]);
  assert.equal(Math.hypot(...o!), 48);
  assert.ok(!hits(swing, moved(marker, o!)) || Math.abs(o![0]) >= 48 || Math.abs(o![1]) >= 48);
});

test('a room with no free spot sends the marker outside the outline', () => {
  // Room x, y 0..60; a 100 x 100 obstacle at its centre (30, 30) blocks every spot inside: a free
  // centre needs |d| >= (100 + 32) / 2 + GAP = 68 along an axis from (30, 30), outside the room.
  // Steps of 16 give 80 at index 5, along an axis or not nearer (index (4, 4) is 64 on each axis,
  // still blocked), so the move is 80 px, to a centre outside the outline.
  const inRoom = (x: number, y: number) => x >= 0 && x <= 60 && y >= 0 && y <= 60;
  const obstacle = { x: 30, y: 30, w: 100, h: 100 };
  const marker = { x: 30, y: 30, w: 32, h: 32, home: inRoom, extent: 60 };
  const [o] = declutter([obstacle], [marker], { inPlan: inRoom, reach: 300 });
  assert.equal(Math.hypot(...o!), 80);
  assert.ok(!inRoom(30 + o![0], 30 + o![1]));
});

test('markers at overlapping positions are separated; the first stays', () => {
  // b (92 x 28) at (230, 205) overlaps a at (200, 200). Free needs |dx| >= 94 or |dy| >= 30 from a.
  // Steps are 46 px across and 14 px down; (0, +28) puts b at y = 233, dy = 33 >= 30, distance 28.
  // Ring 1 offsets (distance 14 and 46 or more) all stay blocked: (0, -14) gives dy = 9, (0, 14) 19.
  const a = { x: 200, y: 200, w: 92, h: 28 };
  const b = { x: 230, y: 205, w: 92, h: 28, home: () => true, extent: 400 };
  assert.deepEqual(declutter([], [a, b]), [[0, 0], [0, 28]]);
});

test('no marker box meets a wall, door, window, name or marker on the demo plan at fit scale', async () => {
  const { demoPlan } = await import('../demo/home.ts');
  const { layout, wallLines, WALL, OUTER_WALL } = await import('../src/layout.ts');
  const { markers, markerSize } = await import('../src/views.ts');
  const { inside } = await import('../src/geometry.ts');
  const plan = demoPlan();
  const l = layout(plan);
  const k = 0.55; // px per cm, about the demo's fit in a 1280 x 800 card
  const walls: Wall[] = wallLines(plan).map((w) => ({ from: [w.from[0] * k, w.from[1] * k], to: [w.to[0] * k, w.to[1] * k], half: ((w.outer ? OUTER_WALL : WALL) / 2) * k }));
  const aabb = (pts: [number, number][]): Box => {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
  };
  const fixed: Box[] = l.labels.map((lb) => ({ x: lb.at[0] * k, y: lb.at[1] * k - 30, w: 70, h: 16 }));
  for (const o of l.openings) {
    const at = (t: number, n: number): [number, number] => [(o.hinge[0] + o.along[0] * t + o.into[0] * n) * k, (o.hinge[1] + o.along[1] * t + o.into[1] * n) * k];
    const w = o.opening.width;
    fixed.push(aabb([at(0, -WALL / 2), at(w, -WALL / 2), at(w, WALL / 2), at(0, WALL / 2)]));
    if (o.opening.kind === 'door') fixed.push(aabb([at(0, 0), at(w, 0), at(w, w), at(0, w)]));
  }
  for (const h of l.heaters) fixed.push(aabb(h.rect.map((p) => [p[0] * k, p[1] * k] as [number, number])));
  const inPlan = (x: number, y: number) => l.spaces.some((sp) => inside([x / k, y / k], sp.polygon));
  let checked = 0;
  for (const view of ['light', 'heating', 'security', 'energy'] as const) {
    const items = markers(l, view).map((m) => {
      const [w, h] = markerSize(m);
      const polygon = l.spaces.find((sp) => sp.id === (m.room ?? m.outdoor))?.polygon;
      return { x: m.position[0] * k, y: m.position[1] * k, w, h, home: polygon ? (x: number, y: number) => inside([x / k, y / k], polygon) : undefined, extent: 400 };
    });
    const offsets = declutter(fixed, items, { walls, inPlan, reach: 800 });
    const boxes = items.map((b, i) => moved(b, offsets[i]!));
    boxes.forEach((b, i) => {
      checked++;
      for (const f of fixed) assert.ok(Math.abs(b.x - f.x) >= (b.w + f.w) / 2 + GAP || Math.abs(b.y - f.y) >= (b.h + f.h) / 2 + GAP, `${view} marker ${i} meets an obstacle at ${f.x},${f.y}`);
      for (const w of walls) assert.ok(wallGap(b, w) >= w.half + GAP - 1e-9, `${view} marker ${i} meets a wall`);
      for (const o of boxes.slice(0, i)) assert.ok(Math.abs(b.x - o.x) >= (b.w + o.w) / 2 + GAP || Math.abs(b.y - o.y) >= (b.h + o.h) / 2 + GAP, `${view} markers ${i} meet`);
    });
  }
  assert.ok(checked > 10);
});

/**
 * Room membership that counts the spots tested and throws past 1 000 000, so a search without an
 * end fails here instead of hanging the run. The ceiling 4 * 64 * 65 = 16 640 spots per search is
 * the sum of 8r spots over rings 1..64 (MAX_RINGS in src/declutter.ts).
 */
const counted = () => {
  const c = { calls: 0, home: (_x: number, _y: number) => true };
  c.home = () => {
    if (++c.calls > 1_000_000) throw new Error('search did not end');
    return true;
  };
  return c;
};

test('a marker not laid out yet (size 0 or NaN) stays put without searching', () => {
  // Markers measured before layout have offsetWidth 0; with half size 0 every spot of every ring is
  // the marker's own, which is blocked, so an unbounded search never ends.
  const name = { x: 100, y: 100, w: 60, h: 16 };
  for (const [w, h] of [[0, 0], [0, 28], [32, 0], [NaN, 28]] as const) {
    const c = counted();
    const offsets = declutter([name], [{ x: 100, y: 100, w, h, home: c.home, extent: 400 }], { inPlan: () => true, reach: 800 });
    assert.deepEqual(offsets, [[0, 0]], `${w} x ${h}`);
    assert.equal(c.calls, 0, `${w} x ${h}`);
  }
});

test('a search walks at most 64 rings, whatever the extent and the marker size', () => {
  // The marker sits on a name filling the whole search area, so no spot is free and each pass runs
  // to its last ring, 16 640 spots at most: the room search, the outside one (no room test) and the
  // least-overlap pass over the room, which also tests the marker's own spot.
  const blocker = { x: 0, y: 0, w: 1e7, h: 1e7 };
  for (const [size, extent] of [[1e-6, 400], [24, Infinity], [24, 1e9]] as const) {
    const c = counted();
    const [o] = declutter([blocker], [{ x: 0, y: 0, w: size, h: size, home: c.home, extent }], { inPlan: () => false, reach: extent });
    assert.ok(Math.abs(o![0]) <= 64 * (size / 2) && Math.abs(o![1]) <= 64 * (size / 2), `${size} px: ${o}`);
    assert.ok(c.calls <= 2 * 4 * 64 * 65 + 1, `${size} px, extent ${extent}: ${c.calls} spots`);
  }
});

test("a room's screen box gives the same spot with fewer room tests", () => {
  // Room x 0..100, y 0..100, filled by a name, so the marker at (50, 50) (32 x 32, steps of 16)
  // finds no spot in the room and falls back outside. With the box, spots outside it skip the room
  // test and the room search stops at ring 4, whose rectangle of half size 64 encloses the box grown
  // by 1 px; without it all ceil(100 / 16) = 7 rings are tested.
  const inRoom = (x: number, y: number) => x > 0 && x < 100 && y > 0 && y < 100;
  const name = { x: 50, y: 50, w: 100, h: 100 };
  const run = (area?: Box) => {
    let calls = 0;
    const home = (x: number, y: number) => (calls++, inRoom(x, y));
    const o = declutter([name], [{ x: 50, y: 50, w: 32, h: 32, home, extent: 100, area }], { inPlan: inRoom, reach: 300 });
    return { o, calls };
  };
  const without = run();
  const withBox = run({ x: 50, y: 50, w: 100, h: 100 });
  assert.deepEqual(withBox.o, without.o);
  assert.ok(withBox.calls < without.calls, `${withBox.calls} vs ${without.calls}`);
});

// dsn~markers-clear~3, outside placement. Plan outline |x| < 35, |y| < 25 around an 80 x 20 marker
// at the origin (steps 40 across, 10 down) with no room, kept off its spot by a 2 x 2 name there:
// a box with centre |dx| < 43 and |dy| < 13 meets the name. Ring 2's first free spot outside the
// outline is (-40, -20), 44.7 px away; ring 3 holds (0, -30) and (0, 30), 30 px away (distances
// by hand from the offsets).
const outsideCase = (options: { visible?: Box; covers?: Box[] } = {}) =>
  declutter([{ x: 0, y: 0, w: 2, h: 2 }], [{ x: 0, y: 0, w: 80, h: 20 }], { inPlan: (x, y) => Math.abs(x) < 35 && Math.abs(y) < 25, reach: 400, ...options })[0];

test('outside the outline the spot nearest the device point wins over one found earlier in ring order', () => {
  assert.deepEqual(outsideCase(), [0, -30]);
});

test('outside the outline a spot partly off the visible plan or under a control is rejected', () => {
  // Visible y from -35: the box of (0, -30) spans y -40..-20, partly off, so (0, 30) wins.
  assert.deepEqual(outsideCase({ visible: { x: 0, y: 32.5, w: 400, h: 135 } }), [0, 30]);
  // A control over y -45..-35 meets the box of (0, -30) (within GAP), so again (0, 30).
  assert.deepEqual(outsideCase({ covers: [{ x: 0, y: -40, w: 60, h: 10 }] }), [0, 30]);
});

test('with no free spot in the room and none shown outside, the spot in the room overlapping least', () => {
  // Room |x| < 100, |y| < 100; a 20 x 20 marker at the origin (steps 10). Name A spans x -100..62
  // and name B x 90..100, both over the whole height, so every spot in the room meets one. With
  // GAP 2, a box at x = 80 (70..90) shares 2 px of width with B grown to 88..102: 2 x 20 = 40 px²;
  // at x = 70 (60..80) it shares 4 px with A grown to 64: 80 px²; every other x more. The visible
  // plan is a 1 px box, so no spot outside qualifies.
  const inRoom = (x: number, y: number) => Math.abs(x) < 100 && Math.abs(y) < 100;
  const names = [{ x: -19, y: 0, w: 162, h: 300 }, { x: 95, y: 0, w: 10, h: 300 }];
  const [o] = declutter(names, [{ x: 0, y: 0, w: 20, h: 20, home: inRoom, extent: 100 }], { inPlan: inRoom, reach: 400, visible: { x: 0, y: 0, w: 1, h: 1 } });
  assert.deepEqual(o, [80, 0]);
});

// Rule from dsn~markers-clear~3: a moved marker keeps a leader line to a dot at its position.
// "Moved" is a box centre more than 0.5 px from the device point; the leader runs from the dot to
// the nearest point of the box (expected ends below computed by hand from the box edges).
test('leader: none for an unmoved marker; for a moved one from the dot to the nearest point of the box', () => {
  assert.equal(leader([0, 0], { x: 0, y: 0, w: 40, h: 20 }), undefined);
  assert.equal(leader([0, 0], { x: 0.3, y: -0.3, w: 40, h: 20 }), undefined);
  // Box x 80..120, y -10..10: nearest point (80, 0).
  assert.deepEqual(leader([0, 0], { x: 100, y: 0, w: 40, h: 20 }), [[0, 0], [80, 0]]);
  // Box x 80..120, y 90..110: nearest point is its corner (80, 90).
  assert.deepEqual(leader([0, 0], { x: 100, y: 100, w: 40, h: 20 }), [[0, 0], [80, 90]]);
});

test('leader: a marker moved exactly half its size, its edge on the dot, still has one', () => {
  // The ring search's first ring moves a box by half its size, leaving the dot on its edge or corner.
  assert.deepEqual(leader([0, 0], { x: -20, y: -10, w: 40, h: 20 }), [[0, 0], [0, 0]]);
  assert.deepEqual(leader([5, 5], { x: 5, y: -5, w: 40, h: 20 }), [[5, 5], [5, 5]]);
  // Moved by 1 px and still covering the dot: a zero-length leader, the dot drawn.
  assert.deepEqual(leader([0, 0], { x: 1, y: 0, w: 40, h: 20 }), [[0, 0], [0, 0]]);
});

test('a pass with unmeasured markers reruns on their layout, at most 4 times', () => {
  assert.equal(measured({ x: 0, y: 0, w: 0, h: 0 }), false);
  assert.equal(measured({ x: 0, y: 0, w: 32, h: NaN }), false);
  assert.equal(measured({ x: 0, y: 0, w: 32, h: 28 }), true);
  assert.equal(rerunOnLayout(0, 0), false);
  assert.equal(rerunOnLayout(3, 0), true);
  assert.equal(rerunOnLayout(3, 3), true);
  assert.equal(rerunOnLayout(3, 4), false);
});
