import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_EXTENT, clampHeaterLabel, deviceAt, dragHeaterEnd, heaterAt, heaterBody, heaterLabelAnchor, heaterSegment, placeHeater, roomAt, shiftToOrigin, dragEdge, gridLines, metres, scaleBar, setEdgeLength, visibleBounds, draftTap, editorBounds, openingAt, placeOpening, rectangle, roomsBeside, sharedEdges, spaceAt } from '../src/editor/tools.ts';
import { addSpace, translatePlan } from '../src/editor/model.ts';
import { heatGeometry } from '../src/heat.ts';
import { layout } from '../src/layout.ts';
import { fitMatrix } from '../src/transform.ts';
import { validatePlan, type Plan } from '../src/plan.ts';
import { inside, type Point } from '../src/geometry.ts';

// Room A spans x 0..400, y 0..300 in every test below.
const A: Plan = { rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }] };

test('an empty plan lays out with finite bounds, an empty heat grid and a finite fit', () => {
  // Source: the brief's empty-plan guards; validatePlan accepts { rooms: [] }.
  const empty: Plan = { rooms: [] };
  const l = layout(empty);
  assert.deepEqual(l.bounds, { x0: 0, y0: 0, x1: 0, y1: 0 });
  const g = heatGeometry(empty);
  assert.deepEqual([g.cols, g.rows, g.room.length], [0, 0, 0]);
  assert.ok(fitMatrix(l.bounds, { width: 800, height: 600 }, 0, 24).every(Number.isFinite));
  assert.ok(fitMatrix(editorBounds(empty), { width: 800, height: 600 }, 0, 24).every(Number.isFinite));
});

test('the editor opens an empty plan on 10 × 8 m and a drawn plan with 50 cm around it', () => {
  assert.deepEqual(editorBounds({ rooms: [] }), { x0: 0, y0: 0, x1: 1000, y1: 800 });
  assert.equal(DEFAULT_EXTENT.x1 - DEFAULT_EXTENT.x0, 1000);
  assert.deepEqual(editorBounds(A), { x0: -50, y0: -50, x1: 450, y1: 350 });
});

test('a rectangle started 3 cm beside A takes its edge exactly; a tiny one is refused', () => {
  // Oracle: dsn~editor-drawing~1, "a snapped edge takes its neighbour's coordinates exactly".
  const r = rectangle(A, [403.4, 2.2], [700.6, 297.9], 12)!;
  assert.deepEqual(r, [[400, 0], [701, 0], [701, 300], [400, 300]]);
  const { plan } = addSpace(A, 'room', r);
  assert.equal(validatePlan(plan).ok, true);
  assert.equal(sharedEdges(A, r).length, 1);
  assert.equal(rectangle(A, [500, 500], [510, 600], 12), undefined);
});

test('an L-shaped room by taps: angle lock gives right angles; only a tap on the first corner closes it', () => {
  // Oracle: dsn~editor-drawing~2, "closed only by tapping its first corner".
  const taps: Point[] = [[0, 0], [403, 4], [398, 200], [207, 203], [203, 397], [4, 395]];
  let draft: Point[] = [];
  let closed = false;
  for (const t of taps) ({ draft, closed } = draftTap({ rooms: [] }, draft, t, 12, true));
  // Each corner after the first keeps one coordinate of the one before (90 degree lock), free ones rounded;
  // the sixth tap is the 'close' snap, which places the corner and leaves the shape open.
  assert.deepEqual(draft, [[0, 0], [403, 0], [403, 200], [207, 200], [207, 397], [0, 397]]);
  assert.equal(closed, false);
  const first = draftTap({ rooms: [] }, draft, [3, -2], 12, true);
  assert.equal(first.closed, true);
  assert.equal(first.draft.length, 6);
  const { plan } = addSpace({ rooms: [] }, 'room', first.draft);
  assert.equal(validatePlan(plan).ok, true);
});

test('angle lock off leaves taps where they are, rounded to whole cm', () => {
  const d = draftTap({ rooms: [] }, [[0, 0]], [300.4, 40.6], 12, false).draft;
  assert.deepEqual(d, [[0, 0], [300, 41]]);
});

test('a dragged edge takes the parallel edge of a neighbour within reach, exactly', () => {
  const plan = addSpace(A, 'room', [[600, 0], [900, 0], [900, 300], [600, 300]], 'B').plan;
  // A's right edge (index 1, x = 400) dragged by 195.3 cm lands within 12 cm of B's left edge at x = 600.
  const r = dragEdge(plan, 'a', 1, [195.3, 7], 12);
  assert.deepEqual(r.plan.rooms[0]!.polygon, [[0, 0], [600, 0], [600, 300], [0, 300]]);
  assert.ok(r.target);
  const free = dragEdge(plan, 'a', 1, [50.4, 7], 12);
  assert.deepEqual(free.plan.rooms[0]!.polygon[1], [450, 0]);
});

test('doors and windows: a tap on a wall gives the default width, a drag the width along it, a tap off any wall a message', () => {
  const door = placeOpening(A, 'door', [200, 3], undefined, 22);
  assert.ok(!('error' in door));
  assert.deepEqual(door.plan.openings![0], { kind: 'door', at: [200, 0], width: 90 });
  const window = placeOpening(A, 'window', [100, 296], [260, 310], 22);
  assert.ok(!('error' in window));
  assert.deepEqual(window.plan.openings![0], { kind: 'window', at: [180, 300], width: 160 });
  assert.deepEqual(placeOpening(A, 'door', [200, 150], undefined, 22), { error: 'A door needs a wall' });
  assert.deepEqual(placeOpening(A, 'window', [200, 150], undefined, 22), { error: 'A window needs a wall' });
  assert.equal(openingAt(door.plan, [230, 10], 22), 0);
  assert.equal(openingAt(door.plan, [200, 150], 22), undefined);
});

test('hit tests: the smallest space under a point; rooms beside a wall point', () => {
  const plan = addSpace(A, 'room', [[400, 0], [700, 0], [700, 300], [400, 300]], 'B').plan;
  assert.equal(spaceAt(plan, [500, 100]), 'b');
  assert.equal(spaceAt(plan, [900, 100]), undefined);
  assert.deepEqual(roomsBeside(plan, [400, 150]), ['a', 'b']);
});

test('a typed edge length moves the following perpendicular edge, linked, to the exact length', () => {
  // A's top edge (0,0)-(400,0) set to 4.5 m: the right edge moves 50 cm right, so both right angles stay.
  const plan = addSpace(A, 'room', [[400, 0], [700, 0], [700, 300], [400, 300]], 'B').plan;
  const p = setEdgeLength(plan, 'a', 0, 450);
  assert.deepEqual(p.rooms[0]!.polygon, [[0, 0], [450, 0], [450, 300], [0, 300]]);
  // B shares the moved wall and follows it (linked rule of moveEdge).
  assert.deepEqual(p.rooms[1]!.polygon, [[450, 0], [700, 0], [700, 300], [450, 300]]);
  // Left edge, from (0,300) up to (0,0), set to 2.5 m: the top edge moves down by 50.
  assert.deepEqual(setEdgeLength(A, 'a', 3, 250).rooms[0]!.polygon, [[0, 50], [400, 50], [400, 300], [0, 300]]);
  // A slanted edge: the end corner moves along it.
  const tri: Plan = { rooms: [{ id: 't', name: 'T', polygon: [[0, 0], [300, 400], [0, 400]] }] };
  assert.deepEqual(setEdgeLength(tri, 't', 0, 1000).rooms[0]!.polygon[1], [600, 800]);
});

test('lengths, grid and scale bar', () => {
  assert.equal(metres(400), '4.00 m');
  assert.equal(metres(123.4), '1.23 m');
  const b = visibleBounds([0.5, 0, 0, 0.5, 10, 20], 200, 100);
  assert.deepEqual(b, { x0: -20, y0: -40, x1: 380, y1: 160 });
  // Lines at x = 0..300 and y = 0, 100 over that box; none when a metre is under 8 px.
  assert.equal(gridLines(b, 50).length, 4 + 2);
  assert.equal(gridLines(b, 7).length, 0);
  assert.deepEqual(scaleBar(0.8), { cm: 100, px: 80, label: '1 m' });
  assert.deepEqual(scaleBar(0.1), { cm: 1000, px: 100, label: '10 m' });
});

test('a device is hit within reach of its position', () => {
  const plan: Plan = { ...A, devices: [{ entity: 'light.a', kind: 'light', position: [100, 100] }] };
  assert.equal(deviceAt(plan, [110, 105], 20), 'light.a');
  assert.equal(deviceAt(plan, [150, 100], 20), undefined);
});

test('a plan drawn below 0 moves by whole cm to 0, its backdrop with it; one at or above 0 stays the same object', () => {
  // Source: validatePlan requires coordinates of at least 0 (plan.rooms[i].polygon[j][1]: must be at least 0).
  const plan: Plan = {
    rooms: [{ id: 'a', name: 'A', polygon: [[-20.5, -3], [100, -3], [100, 50], [-20.5, 50]] }],
    openings: [{ kind: 'door', at: [40, -3], width: 60 }],
    devices: [{ entity: 'light.a', kind: 'light', position: [0, 0] }],
    backdrop: { at: [-100, -100], cmPerPx: 1, rotation: 0, opacity: 0.5 },
  };
  const s = shiftToOrigin(plan);
  assert.deepEqual(s.rooms[0]!.polygon, [[0.5, 0], [121, 0], [121, 53], [0.5, 53]]);
  assert.deepEqual(s.openings![0]!.at, [61, 0]);
  assert.deepEqual(s.devices![0]!.position, [21, 3]);
  assert.deepEqual(s.backdrop!.at, [-79, -97]);
  assert.equal(validatePlan(s).ok, true);
  assert.equal(shiftToOrigin(A), A);
});

test('translatePlan moves every coordinate by the delta and nothing else', () => {
  // Expected coordinates computed by hand: each input point plus (30, -20).
  const plan: Plan = {
    rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }],
    outdoor: [{ id: 'o', name: 'O', polygon: [[0, 300], [400, 300], [400, 400], [0, 400]] }],
    walls: [{ from: [0, 0], to: [400, 0] }],
    openings: [{ kind: 'door', at: [200, 300], width: 90 }],
    heaters: [{ at: [100, 0], width: 80, room: 'a', entity: 'climate.a' }],
    devices: [{ entity: 'light.a', kind: 'light', position: [50, 60], rotation: 90 }],
    backdrop: { at: [-10, 5], cmPerPx: 2, rotation: 15, opacity: 0.5 },
    orientation: 90,
  };
  const t = translatePlan(plan, [30, -20]);
  assert.deepEqual(t.rooms[0]!.polygon, [[30, -20], [430, -20], [430, 280], [30, 280]]);
  assert.deepEqual(t.outdoor![0]!.polygon, [[30, 280], [430, 280], [430, 380], [30, 380]]);
  assert.deepEqual(t.walls, [{ from: [30, -20], to: [430, -20] }]);
  assert.deepEqual(t.openings, [{ kind: 'door', at: [230, 280], width: 90 }]);
  assert.deepEqual(t.heaters, [{ at: [130, -20], width: 80, room: 'a', entity: 'climate.a' }]);
  assert.deepEqual(t.devices, [{ entity: 'light.a', kind: 'light', position: [80, 40], rotation: 90 }]);
  assert.deepEqual(t.backdrop, { at: [20, -15], cmPerPx: 2, rotation: 15, opacity: 0.5 });
  assert.equal(t.orientation, 90);
  assert.deepEqual(plan.rooms[0]!.polygon[0], [0, 0], 'input unchanged');
});

test('shiftToOrigin counts heaters and moves them with the plan', () => {
  // A heater at y -5 is the lowest point: the plan moves down by 5 (hand-computed).
  const plan: Plan = { rooms: [{ id: 'a', name: 'A', polygon: [[0, -5], [100, -5], [100, 95], [0, 95]] }], heaters: [{ at: [50, -5], width: 60, room: 'a' }] };
  const s = shiftToOrigin(plan);
  assert.deepEqual(s.heaters![0]!.at, [50, 0]);
  assert.deepEqual(s.rooms[0]!.polygon[0], [0, 0]);
});

// Rooms A (x 0..400) and B (x 400..600) share the wall x = 400; y 0..300.
const AB: Plan = {
  rooms: [
    { id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] },
    { id: 'b', name: 'B', polygon: [[400, 0], [600, 0], [600, 300], [400, 300]] },
  ],
};

test('a tap inside a room near its wall places a 100 cm heater centred on the projection', () => {
  // Tap (200, 8) projects onto A's top edge at (200, 0); width 100 by default.
  const r = placeHeater(AB, [200, 8], 20);
  assert.ok(!('error' in r));
  assert.deepEqual(r.plan.heaters, [{ at: [200, 0], width: 100, room: 'a' }]);
  assert.equal(r.index, 0);
  assert.equal(validatePlan(r.plan).ok, true);
});

test('the heater stands in the room the tap is in, on either side of a shared wall', () => {
  // Taps 10 cm either side of x = 400 at y 150: A's and B's side of the same wall.
  const a = placeHeater(AB, [390, 150], 20);
  const b = placeHeater(AB, [410, 150], 20);
  assert.ok(!('error' in a) && !('error' in b));
  assert.deepEqual(a.plan.heaters![0], { at: [400, 150], width: 100, room: 'a' });
  assert.deepEqual(b.plan.heaters![0], { at: [400, 150], width: 100, room: 'b' });
  // Its body (the card's heaterRect) lies wholly on the tapped room's side of x = 400.
  assert.ok(heaterBody(a.plan, 0)!.every((p) => p[0] < 400));
  assert.ok(heaterBody(b.plan, 0)!.every((p) => p[0] > 400));
});

test('a heater is clamped to its edge: shifted from a corner, narrowed on a short edge', () => {
  // Near A's top-left corner the 100 cm heater shifts to centre 50; a 60 cm room narrows it to 60.
  const r = placeHeater(AB, [10, 5], 20);
  assert.ok(!('error' in r));
  assert.deepEqual(r.plan.heaters![0]!.at, [50, 0]);
  const small: Plan = { rooms: [{ id: 's', name: 'S', polygon: [[0, 0], [60, 0], [60, 200], [0, 200]] }] };
  const n = placeHeater(small, [30, 5], 20);
  assert.ok(!('error' in n));
  assert.deepEqual(n.plan.heaters![0], { at: [30, 0], width: 60, room: 's' });
});

test('a tap outside every room or far from a wall places nothing', () => {
  assert.ok('error' in placeHeater(AB, [700, 5], 20));
  assert.ok('error' in placeHeater(AB, [200, 150], 20));
  assert.equal(roomAt(AB, [500, 100]), 'b');
});

test('heater segment, hit test and end drags', () => {
  const plan: Plan = { ...AB, heaters: [{ at: [200, 0], width: 100, room: 'a' }] };
  assert.deepEqual(heaterSegment(plan, 0), { from: [150, 0], to: [250, 0] });
  assert.equal(heaterAt(plan, [240, 6], 10), 0);
  assert.equal(heaterAt(plan, [300, 6], 10), undefined);
  // End 1 to x 330: start stays at 150, width 180, centre 240.
  assert.deepEqual(dragHeaterEnd(plan, 0, 1, [330, 12], 20).heaters![0], { at: [240, 0], width: 180, room: 'a' });
  // End 0 to x 100: end stays at 250, width 150, centre 175.
  assert.deepEqual(dragHeaterEnd(plan, 0, 0, [100, 3], 20).heaters![0], { at: [175, 0], width: 150, room: 'a' });
  // Past the edge's end (x 400) the width stops there: 250; below MIN_CM it stays 30.
  assert.deepEqual(dragHeaterEnd(plan, 0, 1, [480, 0], 20).heaters![0], { at: [275, 0], width: 250, room: 'a' });
  assert.deepEqual(dragHeaterEnd(plan, 0, 1, [120, 0], 20).heaters![0], { at: [165, 0], width: 30, room: 'a' });
});

test("a heater's chip sits at its label, else at the centre of its rectangle", () => {
  const plan: Plan = { ...A, heaters: [{ at: [200, 0], width: 100, room: 'a', entity: 'climate.a' }] };
  // Oracle: the top edge y = 0 is an outer wall, so the rectangle runs y 10..35 (20/2 face, 25 cm
  // deep) and x 150..250; its centre is ((150 + 250) / 2, (10 + 35) / 2) = (200, 22.5).
  assert.deepEqual(heaterLabelAnchor(plan, 0), [200, 22.5]);
  const labelled: Plan = { ...plan, heaters: [{ at: [200, 0], width: 100, room: 'a', entity: 'climate.a', label: [120, 200] }] };
  assert.deepEqual(heaterLabelAnchor(labelled, 0), [120, 200]);
  assert.equal(heaterLabelAnchor(plan, 5), undefined);
});

test("a chip label dropped outside the room is clamped inside it, at whole cm", () => {
  const plan: Plan = { ...A, heaters: [{ at: [200, 0], width: 100, room: 'a', entity: 'climate.a' }] };
  // Oracle: the rectangle centre is (200, 22.5); a drop at (200, 380) is below room A (y < 300), so
  // the last whole-cm point towards it inside the room is (200, 299).
  assert.deepEqual(clampHeaterLabel(plan, 0, [200, 380]), [200, 299]);
  // A drop inside the room is kept, rounded to whole cm.
  assert.deepEqual(clampHeaterLabel(plan, 0, [120.4, 200.6]), [120, 201]);
  // A drop beyond a corner is pulled back onto the room, whole cm and strictly inside.
  const corner = clampHeaterLabel(plan, 0, [600, 400]);
  assert.ok(corner.every(Number.isInteger), JSON.stringify(corner));
  assert.ok(inside(corner, A.rooms[0]!.polygon), JSON.stringify(corner));
});
