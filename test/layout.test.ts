import { test } from 'node:test';
import assert from 'node:assert/strict';
import { centroid, heaterDrawn, heaterFins, heaterHit, heaterRect, heaterState, layout, wallLines, wallPieces } from '../src/layout.ts';
import { distance, type Point } from '../src/geometry.ts';
import type { Plan } from '../src/plan.ts';

/** Living 400 x 300 and hall 200 x 300 side by side, balcony below the living room. */
const plan: Plan = {
  rooms: [
    { id: 'living', name: 'Living', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] },
    { id: 'hall', name: 'Hall', polygon: [[400, 0], [600, 0], [600, 300], [400, 300]] },
  ],
  outdoor: [{ id: 'balcony', name: 'Balcony', polygon: [[0, 300], [400, 300], [400, 450], [0, 450]] }],
  openings: [
    { kind: 'door', at: [400, 150], width: 90 },
    { kind: 'window', at: [200, 0], width: 120 },
    { kind: 'door', at: [200, 300], width: 100 },
  ],
  devices: [
    { entity: 'switch.p', kind: 'plug', position: [380, 280] },
    { entity: 'sensor.p_power', kind: 'power', position: [380, 280] },
    { entity: 'sensor.p_energy', kind: 'energy', position: [380, 280] },
    { entity: 'binary_sensor.hall_motion', kind: 'occupancy', position: [500, 20] },
    { entity: 'sensor.out', kind: 'temperature', position: [100, 400] },
  ],
};

const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-9);

test('bounds span rooms and outdoor areas', () => {
  assert.deepEqual(layout(plan).bounds, { x0: 0, y0: 0, x1: 600, y1: 450 });
});

test('centroid of a rectangle is its centre; of the L it is (250/3, 250/3)', () => {
  assert.ok(near(centroid([[0, 0], [400, 0], [400, 300], [0, 300]]), [200, 150]));
  // L = 200x100 bar (area 20000, centre (100,50)) + 100x100 foot (area 10000, centre (50,150)).
  assert.ok(near(centroid([[0, 0], [200, 0], [200, 100], [100, 100], [100, 200], [0, 200]]), [250 / 3, 250 / 3]));
});

test('doors swing into the smaller room, and into the room rather than outdoors; windows face in', () => {
  const [hallDoor, window, balconyDoor] = layout(plan).openings;
  assert.ok(near(hallDoor!.into, [1, 0]), 'hall (60000 cm2) is smaller than living (120000 cm2)');
  assert.ok(near(window!.into, [0, 1]), 'window on the top wall faces down into the living room');
  assert.ok(near(balconyDoor!.into, [0, -1]), 'balcony door swings up into the living room');
  // Hinge: centre minus half the width along the wall.
  const h = hallDoor!;
  assert.ok(near(h.hinge, [400 - (h.along[0] * 90) / 2, 150 - (h.along[1] * 90) / 2]));
});

test('devices: room by position, co-located devices spread -1, 0, 1, presence per room', () => {
  const l = layout(plan);
  assert.deepEqual(l.devices.map((d) => d.room), ['living', 'living', 'living', 'hall', undefined]);
  assert.deepEqual(l.devices.map((d) => d.spread), [-1, 0, 1, 0, 0]);
  assert.deepEqual([...l.presence], [['hall', ['binary_sensor.hall_motion']]]);
});

test('swing: hinge at the named end, leaf into the named room', () => {
  const p: Plan = { ...plan, openings: [{ kind: 'door', at: [400, 150], width: 90, swing: { hinge: 'end', into: 'living' } }] };
  const [o] = layout(p).openings;
  // Vertical wall x = 400: start is the smaller y (105), end the larger (195).
  assert.ok(near(o!.hinge, [400, 195]), `hinge ${o!.hinge}`);
  assert.ok(near(o!.along, [0, -1]));
  assert.ok(near(o!.into, [-1, 0]), 'into the living room, left of the wall');
  assert.deepEqual(o!.rooms.sort(), ['hall', 'living']);
});

test('wall pieces: the wall between two rooms is inner, every other wall outer', () => {
  // Living 0..400 and hall 400..600, both 0..300 deep; the balcony below the living room is no room.
  const pieces = wallPieces(plan);
  const inner = pieces.filter((p) => !p.outer);
  assert.equal(inner.length, 1);
  assert.deepEqual([inner[0]!.from, inner[0]!.to].map((p) => p.map(Math.round)).sort(), [[400, 0], [400, 300]]);
  const outerLength = pieces.filter((p) => p.outer).reduce((s, p) => s + Math.hypot(p.to[0] - p.from[0], p.to[1] - p.from[1]), 0);
  // Perimeter of the 600 x 300 block: 1800 cm, all outer (the balcony side counts as outside).
  assert.equal(Math.round(outerLength), 1800);
});

test('wall pieces: a room on part of a longer hallway wall makes that part inner, the rest outer', () => {
  // Hallway 0..300 x 100..200, room 100..200 x 0..100 on its top wall.
  const p: Plan = {
    rooms: [
      { id: 'hall', name: 'Hall', polygon: [[0, 100], [300, 100], [300, 200], [0, 200]] },
      { id: 'room', name: 'Room', polygon: [[100, 0], [200, 0], [200, 100], [100, 100]] },
    ],
  };
  const top = wallPieces(p).filter((w) => Math.abs(w.from[1] - 100) < 1e-9 && Math.abs(w.to[1] - 100) < 1e-9);
  const spans = top.map((w) => [Math.min(w.from[0], w.to[0]), Math.max(w.from[0], w.to[0]), w.outer]).sort((a, b) => (a[0] as number) - (b[0] as number));
  assert.deepEqual(spans, [[0, 100, true], [100, 200, false], [200, 300, true]]);
});

test('wall lines: openings cut out, free ends reach half the wall width past the corner', () => {
  // Inner wall x = 400 (12 cm, half 6) with the door at y 150, 90 wide: gap 105..195.
  const lines = wallLines(plan);
  const on = (axis: 0 | 1, v: number) =>
    lines
      .filter((l) => Math.abs(l.from[axis] - v) < 1e-9 && Math.abs(l.to[axis] - v) < 1e-9)
      .map((l) => [l.from[1 - axis]!, l.to[1 - axis]!].map((x) => Math.round(x * 1e6) / 1e6).sort((a, b) => a - b))
      .sort((a, b) => a[0]! - b[0]!);
  assert.deepEqual(on(0, 400), [[-6, 105], [195, 306]]);
  // Top wall y = 0, outer (20 cm, half 10), 0..600 with the window at x 200, 120 wide: gap 140..260.
  assert.deepEqual(on(1, 0), [[-10, 140], [260, 610]]);
});

test('wall lines: a cap stops at a neighbouring piece\'s opening', () => {
  // Hallway 0..300 x 100..200, room 100..200 x 0..100 on its top wall; a door at x 247, 90 wide
  // (gap 202..292) in the outer part right of the room. The inner piece 100..200 would reach 206.
  const p: Plan = {
    rooms: [
      { id: 'hall', name: 'Hall', polygon: [[0, 100], [300, 100], [300, 200], [0, 200]] },
      { id: 'room', name: 'Room', polygon: [[100, 0], [200, 0], [200, 100], [100, 100]] },
    ],
    openings: [{ kind: 'door', at: [247, 100], width: 90 }],
  };
  const top = wallLines(p).filter((w) => Math.abs(w.from[1] - 100) < 1e-9 && Math.abs(w.to[1] - 100) < 1e-9);
  for (const w of top) {
    const [a, b] = [w.from[0], w.to[0]].sort((x, y) => x - y);
    assert.ok(b <= 202 + 1e-9 || a >= 292 - 1e-9, `line ${a}..${b} reaches into the gap 202..292`);
  }
  const inner = top.filter((w) => !w.outer).map((w) => [w.from[0], w.to[0]].sort((x, y) => x - y));
  assert.deepEqual(inner, [[94, 202]]);
});

// Radiator geometry: 10 cm deep, starting at the wall's inner face, half the drawn wall width
// (WALL 12 -> 6, OUTER_WALL 20 -> 10) from the edge. Values derived by hand from the plans below.
const two: Plan = {
  rooms: [
    { id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] },
    { id: 'b', name: 'B', polygon: [[400, 0], [800, 0], [800, 300], [400, 300]] },
  ],
};

test('heater on a horizontal outer edge: 25 cm deep from 10 cm inside the edge', () => {
  // Top edge y = 0 is outer (nothing above): face at y = 10, far side at y = 35; width 100 about x = 200.
  assert.deepEqual(heaterRect({ ...two, heaters: [] }, { at: [200, 0], width: 100, room: 'a' }), [[150, 10], [250, 10], [250, 35], [150, 35]]);
});

test('heater on a vertical outer edge', () => {
  // Left edge x = 0 is outer; the inside is x > 0: face at x = 10, far side x = 35; width 80 about y = 150.
  const r = heaterRect(two, { at: [0, 150], width: 80, room: 'a' })!;
  const xs = r.map((p) => p[0]);
  const ys = r.map((p) => p[1]);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [10, 35, 110, 190]);
});

test('heater on a shared edge: the side inside its own room, from the inner wall face 6 cm away', () => {
  // The edge x = 400 is shared and drawn WALL = 12 thick (face 6 cm). Room a is at x < 400, room b at x > 400.
  const xsOf = (room: string) => heaterRect(two, { at: [400, 150], width: 60, room })!.map((p) => p[0]);
  assert.deepEqual([Math.min(...xsOf('a')), Math.max(...xsOf('a'))], [369, 394]);
  assert.deepEqual([Math.min(...xsOf('b')), Math.max(...xsOf('b'))], [406, 431]);
});

test('a heater not on an edge of its room has no rectangle', () => {
  assert.equal(heaterRect(two, { at: [200, 150], width: 60, room: 'a' }), undefined);
  assert.equal(heaterRect(two, { at: [200, 0], width: 60, room: 'zz' }), undefined);
});

test('fins cross the rectangle every 6 cm and stay clear of its ends', () => {
  const rect = heaterRect(two, { at: [200, 0], width: 100, room: 'a' })!;
  const fins = heaterFins(rect);
  // 100 cm: floor(100 / 6) - 1 = 15 fins, evenly spaced at 100 / 16 = 6.25 cm.
  assert.equal(fins.length, 15);
  assert.deepEqual(fins[0], [[156.25, 10], [156.25, 35]]);
  assert.ok(fins.every(([a, b]) => a[0] === b[0] && a[0] > 150 && a[0] < 250));
});

test('heater hit area stays on its room side of the edge and is at least 44 px deep and long on screen', () => {
  // Edge x = 400 shared by a and b (centre line x = 400), a heater of width 30 cm, 10 cm deep, in each room.
  // At scale 0.5, 44 px = 88 cm: the polygon spans 88 cm into the room from the rectangle's face (6 cm from
  // the line), and 88 cm along the wall (grown 29 cm each side). At scale 2, 44 px = 22 cm deep, 22 cm long
  // (the 30 cm width already exceeds it, no growth along).
  const outer = heaterRect(two, { at: [200, 0], width: 30, room: 'a' })!; // top edge y = 0, outer
  for (const [room, sign, rect] of [['a', -1, heaterRect(two, { at: [400, 150], width: 30, room: 'a' })!], ['b', 1, heaterRect(two, { at: [400, 150], width: 30, room: 'b' })!]] as const) {
    for (const scale of [0.5, 2]) {
      const hit = heaterHit(rect, scale);
      // Signed distance from the edge line x = 400 toward the room.
      assert.ok(hit.every((p) => sign * (p[0] - 400) >= 6 - 1e-9), `${room} @${scale}: no point across the edge`);
      const xs = hit.map((p) => Math.abs(p[0] - 400));
      const ys = hit.map((p) => p[1]);
      assert.ok((Math.max(...xs) - Math.min(...xs)) * scale >= 44 - 1e-9, `${room} @${scale} deep`);
      assert.ok((Math.max(...ys) - Math.min(...ys)) * scale >= 44 - 1e-9, `${room} @${scale} long`);
    }
  }
  for (const scale of [0.5, 2]) {
    const hit = heaterHit(outer, scale);
    assert.ok(hit.every((p) => p[1] >= 10 - 1e-9), 'outer edge y = 0: face at 10 cm, nothing beyond the edge');
    assert.ok((Math.max(...hit.map((p) => p[1])) - 10) * scale >= 44 - 1e-9);
  }
  assert.deepEqual(heaterHit(heaterRect(two, { at: [200, 0], width: 100, room: 'a' })!, 2).map((p) => p[1]), [10, 10, 35, 35], 'depth 25 cm at scale 2 exceeds 22 cm');
});

test('a heater draws 25 cm deep, and at least 12 px deep at rest (dsn~heaters-on-walls~2)', () => {
  const rect = heaterRect(two, { at: [200, 0], width: 100, room: 'a' })!;
  const depth = (r: readonly Point[]) => distance(r[0]!, r[3]!);
  // 25 cm at 2 px/cm is 50 px, above 12, so the plan depth stands; at 0.3 px/cm 25 cm is 7.5 px, so
  // the drawn depth is 12 / 0.3 = 40 cm.
  assert.equal(depth(heaterDrawn(rect, 2)), 25);
  assert.equal(depth(heaterDrawn(rect, 0.3)), 40);
  assert.deepEqual(heaterDrawn(rect, 2), rect, 'nothing moves at a zoom where 25 cm is already deep enough');
});

test('a heater is off without an entity, unavailable or off; warm when on and not heating; heating from hvac_action (dsn~heaters-on-walls~2)', () => {
  const thermostat = (state: string, hvac_action?: string) => ({ state, attributes: hvac_action ? { hvac_action } : {} });
  assert.equal(heaterState(undefined), 'off', 'no entity');
  assert.equal(heaterState(thermostat('unavailable', 'idle')), 'off', 'unavailable');
  assert.equal(heaterState(thermostat('unknown')), 'off', 'unknown');
  assert.equal(heaterState(thermostat('off', 'idle')), 'off', 'hvac_mode off');
  assert.equal(heaterState(thermostat('off', 'heating')), 'off', 'off wins over a stale heating action');
  assert.equal(heaterState(thermostat('heat', 'idle')), 'warm', 'on, not heating');
  assert.equal(heaterState(thermostat('heat', 'heating')), 'heating');
  assert.equal(heaterState(thermostat('auto', 'heating')), 'heating');
});
