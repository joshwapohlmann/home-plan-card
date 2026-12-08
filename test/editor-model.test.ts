import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  History, addHeater, addOpening, deleteHeater, moveHeater, resizeHeater, setHeaterEntity, setHeaterLabel, addSpace, deleteOpening, deleteSpace, entityKind, insertVertex, moveEdge, moveOpening, moveVertex, translatePlan,
  placeDevice, problems, removeDevice, removeVertex, resizeOpening, scalePlan, setBackdrop, setContact, setSwing, unplaced, updateSpace,
} from '../src/editor/model.ts';
import { wallPieces } from '../src/layout.ts';
import { distanceToSegment, overlap, signedArea } from '../src/geometry.ts';
import { layout } from '../src/layout.ts';
import { planWalls, validatePlan, type Plan } from '../src/plan.ts';
import { demoPlan } from '../demo/home.ts';

const box: Plan = { rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }] };
const backdrop = { at: [0, 0] as const, cmPerPx: 2, rotation: 0, opacity: 0.5 };

test('scalePlan(demo, 400/550) turns the 550 cm living room into 400 cm and stays valid', () => {
  // Oracle: the demo's living room spans x 0..550; 550 * 400/550 = 400. (The contract's 491 does not occur in the demo plan.)
  const demo = demoPlan();
  const living = demo.rooms.find((r) => r.id === 'living')!;
  const scaled = scalePlan(demo, 400 / 550);
  const xs = scaled.rooms.find((r) => r.id === 'living')!.polygon.map((p) => p[0]);
  assert.equal(Math.max(...xs) - Math.min(...xs), 400);
  assert.equal(Math.max(...living.polygon.map((p) => p[0])), 550);
  assert.equal(validatePlan(scaled).ok, true);
  assert.equal(layout(scaled).openings.length, demo.openings!.length);
});

test('scalePlan(demo, 400/491) keeps the plan valid with every opening on a wall', () => {
  const scaled = scalePlan(demoPlan(), 400 / 491);
  const r = validatePlan(scaled);
  assert.deepEqual(r.ok ? [] : r.errors, []);
  const walls = planWalls(scaled);
  for (const o of scaled.openings!) assert.ok(walls.some((w) => distanceToSegment(o.at, w) <= 0.5));
  assert.equal(layout(scaled).openings.length, scaled.openings!.length);
});

test('scalePlan scales the backdrop and rounds to 0.1 cm', () => {
  const p = scalePlan({ ...box, backdrop: { ...backdrop, at: [10, 20] } }, 0.5);
  assert.deepEqual(p.backdrop, { at: [5, 10], cmPerPx: 1, rotation: 0, opacity: 0.5 });
  // 333 * 0.1234 = 41.0922 -> 41.1
  assert.equal(scalePlan({ rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [333, 0], [333, 100]] }] }, 0.1234).rooms[0]!.polygon[1]![0], 41.1);
});

test('History: no edit returns the identical plan, an edit then undo restores a deep-equal plan', () => {
  const demo = demoPlan();
  const h = new History(demo);
  assert.equal(h.plan, demo);
  assert.equal(h.canUndo, false);
  const copy = structuredClone(demo);
  h.apply(removeDevice(demo, demo.devices![0]!.entity));
  assert.notDeepEqual(h.plan, demo);
  h.undo();
  assert.deepEqual(h.plan, copy);
  assert.deepEqual(demo, copy, 'input not mutated');
  assert.equal(h.canRedo, true);
  h.redo();
  assert.equal(h.plan.devices!.length, demo.devices!.length - 1);
  h.undo();
  h.apply(setBackdrop(demo, backdrop));
  assert.equal(h.canRedo, false);
});

test('History keeps at most 200 undo steps', () => {
  const h = new History(box);
  for (let i = 0; i < 250; i++) h.apply({ ...h.plan, orientation: 0 });
  let n = 0;
  while (h.canUndo) (h.undo(), n++);
  assert.equal(n, 200);
});

test('addOpening: error far from any wall, centre on the wall near one', () => {
  const far = addOpening(box, 'door', [200, 150], 90, 12);
  assert.deepEqual(far, { error: 'no wall within reach' });
  const near = addOpening(box, 'window', [201, 7], 100, 12);
  assert.ok('plan' in near);
  assert.deepEqual(near.plan.openings![0]!.at, [201, 0]);
  assert.equal(validatePlan(near.plan).ok, true);
  const edge = addOpening(box, 'door', [5, 295], 90, 12);
  assert.ok('plan' in edge);
  assert.equal(validatePlan(edge.plan).ok, true, 'centre is clamped so the width fits');
});

test('opening edits stay on walls and return new plans', () => {
  const a = addOpening(box, 'door', [200, 3], 90, 12) as { plan: Plan; index: number };
  const moved = moveOpening(a.plan, a.index, [398, 150], 12);
  assert.deepEqual(moved.openings![0]!.at, [400, 150]);
  assert.equal(moveOpening(a.plan, 0, [200, 150], 12), a.plan);
  const wide = resizeOpening(a.plan, 0, 120);
  assert.equal(wide.openings![0]!.width, 120);
  const sw = setSwing(a.plan, 0, { hinge: 'end', into: 'a' });
  assert.deepEqual(sw.openings![0]!.swing, { hinge: 'end', into: 'a' });
  assert.equal(validatePlan(sw).ok, true);
  assert.equal('swing' in setSwing(sw, 0, undefined).openings![0]!, false);
  const c = setContact(a.plan, 0, 'binary_sensor.door');
  assert.equal(c.openings![0]!.contact, 'binary_sensor.door');
  assert.equal('contact' in setContact(c, 0, undefined).openings![0]!, false);
  assert.deepEqual(deleteOpening(a.plan, 0).openings, []);
  assert.equal(a.plan.openings![0]!.width, 90, 'input unchanged');
});

test('space edits', () => {
  const r = addSpace(box, 'room', [[400, 0], [700, 0], [700, 300], [400, 300]], 'Living Room!');
  assert.equal(r.id, 'living-room');
  assert.equal(addSpace(r.plan, 'room', [[0, 300], [400, 300], [400, 500]], 'Living Room').id, 'living-room-2');
  assert.equal(addSpace(box, 'outdoor', [[0, 300], [400, 300], [400, 500]]).plan.outdoor![0]!.id, 'outdoor');
  const u = updateSpace(box, 'a', { name: 'Hall', area: 'hall' });
  assert.deepEqual([u.rooms[0]!.name, u.rooms[0]!.area], ['Hall', 'hall']);
  assert.equal('area' in updateSpace(u, 'a', { area: undefined }).rooms[0]!, false);
  assert.deepEqual(moveVertex(box, 'a', 2, [450, 320]).rooms[0]!.polygon[2], [450, 320]);
  // edge 1 runs (400,0)->(400,300), normal (+-1, 0); delta (30, 99) projects to 30 along it
  const e = moveEdge(box, 'a', 1, [30, 99]).rooms[0]!.polygon;
  assert.deepEqual(e.map((p) => p[0]).sort((x, y) => x - y), [0, 0, 430, 430]);
  assert.equal(e[1]![1], 0);
  const ins = insertVertex(box, 'a', 0, [200, 0]).rooms[0]!.polygon;
  assert.deepEqual(ins[1], [200, 0]);
  assert.equal(ins.length, 5);
  assert.equal(removeVertex(box, 'a', 0).rooms[0]!.polygon.length, 3);
  assert.equal(removeVertex(removeVertex(box, 'a', 0), 'a', 0).rooms[0]!.polygon.length, 3);
  assert.throws(() => updateSpace(box, 'zz', {}));
});

test('deleteSpace drops openings no longer on a wall', () => {
  const two = addSpace(box, 'room', [[400, 0], [700, 0], [700, 300], [400, 300]], 'B').plan;
  const withOpenings = { ...two, openings: [
    { kind: 'window' as const, at: [550, 0] as const, width: 100 },
    { kind: 'window' as const, at: [100, 0] as const, width: 100 },
  ] };
  assert.equal(validatePlan(withOpenings).ok, true);
  const after = deleteSpace(withOpenings, 'b');
  assert.deepEqual(after.openings!.map((o) => o.at), [[100, 0]]);
});

test('devices: one position per entity', () => {
  let p = placeDevice(box, 'light.a', 'light', [10, 10]);
  p = placeDevice(p, 'light.b', 'light', [20, 20], 90);
  p = placeDevice(p, 'light.a', 'light', [30, 30]);
  assert.deepEqual(p.devices!.map((d) => [d.entity, d.position]), [['light.a', [30, 30]], ['light.b', [20, 20]]]);
  assert.equal(validatePlan(p).ok, true);
  assert.deepEqual(removeDevice(p, 'light.a').devices!.map((d) => d.entity), ['light.b']);
});

test('entityKind and unplaced', () => {
  assert.equal(entityKind('light.x'), 'light');
  assert.equal(entityKind('switch.x'), 'plug');
  assert.equal(entityKind('sensor.x', 'temperature'), 'temperature');
  assert.equal(entityKind('sensor.x', 'power'), 'power');
  assert.equal(entityKind('sensor.x'), undefined);
  assert.equal(entityKind('binary_sensor.x', 'door'), undefined);
  assert.equal(entityKind('binary_sensor.x', 'motion'), 'occupancy');
  const placed = placeDevice(box, 'light.placed', 'light', [10, 10]);
  const opened = addOpening(placed, 'door', [200, 2], 90, 12) as { plan: Plan };
  const plan = setContact(opened.plan, 0, 'binary_sensor.front');
  const rest = unplaced(plan, [
    { entity_id: 'light.placed' }, { entity_id: 'light.free' }, { entity_id: 'binary_sensor.front', device_class: 'door' },
    { entity_id: 'binary_sensor.pir', device_class: 'occupancy' }, { entity_id: 'sensor.junk' },
  ]);
  assert.deepEqual(rest.map((e) => e.entity_id), ['light.free', 'binary_sensor.pir']);
});

test('backdrop validation', () => {
  assert.equal(validatePlan({ ...box, backdrop }).ok, true);
  const bad = (b: object) => problems({ ...box, backdrop: { ...backdrop, ...b } } as Plan).map((x) => x.path);
  assert.deepEqual(bad({ cmPerPx: 0 }), ['plan.backdrop.cmPerPx']);
  assert.deepEqual(bad({ opacity: 2 }), ['plan.backdrop.opacity']);
  assert.deepEqual(bad({ rotation: Infinity }), ['plan.backdrop.rotation']);
  assert.equal(setBackdrop(setBackdrop(box, backdrop), undefined).backdrop, undefined);
});

test('problems carry the point of the path they name', () => {
  const p = placeDevice(box, 'light.a', 'light', [900, 900]);
  const list = problems(p);
  assert.deepEqual(list, [{ path: 'plan.devices[0].position', message: 'lies outside every room and outdoor area', at: [900, 900] }]);
  const o = { ...box, openings: [{ kind: 'door' as const, at: [200, 150] as const, width: 90 }] };
  assert.deepEqual(problems(o)[0]!.at, [200, 150]);
  const dup = { rooms: [box.rooms[0]!, { ...box.rooms[0]!, name: 'A2' }] } as Plan;
  const dupProblems = problems(dup);
  assert.equal(dupProblems.some((x) => x.path === 'plan.rooms[1].id'), true);
  assert.deepEqual(problems(box), []);
});

test('moveEdge on a shared edge moves the neighbour and the door on it', () => {
  // Oracle: demo bedroom (550..950) and office (950..1400) share x = 950 from y 150 to 600.
  // The test adds a door at (950, 300), 90 wide: fraction (300 - 150) / 450 along the edge.
  const base = addOpening(demoPlan(), 'door', [950, 300], 90, 12) as { plan: Plan; index: number };
  const copy = structuredClone(base.plan);
  const moved = moveEdge(base.plan, 'bedroom', 1, [50, 0]);
  assert.deepEqual(base.plan, copy);
  const bedroom = moved.rooms.find((r) => r.id === 'bedroom')!.polygon.map((p) => p[0]);
  const office = moved.rooms.find((r) => r.id === 'office')!.polygon.map((p) => p[0]);
  assert.equal(Math.max(...bedroom), 1000);
  assert.equal(Math.min(...office), 1000);
  const r = validatePlan(moved);
  assert.deepEqual(r.ok ? [] : r.errors, []);
  assert.deepEqual(problems(moved), []);
  const inner = wallPieces(moved).filter((w) => !w.outer && w.from[0] === 1000 && w.to[0] === 1000);
  assert.equal(inner.length, 1);
  assert.equal(Math.abs(inner[0]!.to[1] - inner[0]!.from[1]), 450);
  const door = moved.openings!.at(base.index)!;
  assert.deepEqual(door.at, [1000, 300]);
  assert.equal((door.at[1] - 150) / 450, (300 - 150) / 450);
  assert.equal(door.width, 90);
  // the bedroom's bottom door at (650, 600) is on an edge that only lengthened: it stays
  assert.ok(moved.openings!.some((o) => o.at[0] === 650 && o.at[1] === 600));
  // unlinked: the office keeps its corners and the plan overlaps
  const lone = moveEdge(base.plan, 'bedroom', 1, [50, 0], { linked: false });
  assert.equal(Math.min(...lone.rooms.find((r) => r.id === 'office')!.polygon.map((p) => p[0])), 950);
  assert.equal(problems(lone).some((x) => x.message.includes('overlaps')), true);
});

test('moveEdge on a partly shared edge cuts a notch into the neighbour', () => {
  // Oracle: living's bottom edge (y 600, x 0..550) lies on the hall's top edge (x 0..1400). Moved down 50, the hall's top ring
  // reads (0,650) (550,650) (550,600) (1400,600): the shared stretch moves, the rest of the hall's wall stays.
  const demo = demoPlan();
  const copy = structuredClone(demo);
  const down = moveEdge(demo, 'living', 2, [0, 50]);
  assert.deepEqual(demo, copy);
  assert.deepEqual(down.rooms.find((r) => r.id === 'hall')!.polygon.slice(0, 4), [[0, 650], [550, 650], [550, 600], [1400, 600]]);
  assert.deepEqual(down.rooms.find((r) => r.id === 'bedroom')!.polygon, demo.rooms.find((r) => r.id === 'bedroom')!.polygon);
  const r = validatePlan(down);
  assert.deepEqual(r.ok ? [] : r.errors, []);
  assert.deepEqual(problems(down), []);
  // arithmetic: one inner piece along y = 650 for x 0..550
  const inner = wallPieces(down).filter((w) => !w.outer && w.from[1] === 650 && w.to[1] === 650);
  assert.equal(inner.length, 1);
  assert.deepEqual([inner[0]!.from[0], inner[0]!.to[0]].sort((x, y) => x - y), [0, 550]);
  assert.equal(overlap(down.rooms.find((r) => r.id === 'living')!.polygon, down.rooms.find((r) => r.id === 'hall')!.polygon), false);
  // the door between living and hall (275, 600) follows the wall
  assert.ok(down.openings!.some((o) => o.at[0] === 275 && o.at[1] === 650));
});

test('moveEdge up on a partly shared edge gives the hall the area under the living room', () => {
  // Oracle: moved up 50, the hall's notch rises to y 550 and living shrinks from 450 to 400 cm high; hall area grows by 550 * 50.
  const demo = demoPlan();
  const up = moveEdge(demo, 'living', 2, [0, -50]);
  assert.deepEqual(up.rooms.find((r) => r.id === 'hall')!.polygon.slice(0, 4), [[0, 550], [550, 550], [550, 600], [1400, 600]]);
  const ys = up.rooms.find((r) => r.id === 'living')!.polygon.map((p) => p[1]);
  assert.equal(Math.max(...ys) - Math.min(...ys), 400);
  const area = (id: string, p: Plan) => Math.abs(signedArea(p.rooms.find((r) => r.id === id)!.polygon));
  assert.equal(area('hall', up) - area('hall', demo), 550 * 50);
  const r = validatePlan(up);
  assert.deepEqual(r.ok ? [] : r.errors, []);
});

test('moveEdge unlinked leaves the hall alone and the overlap is reported', () => {
  const demo = demoPlan();
  const lone = moveEdge(demo, 'living', 2, [0, 50], { linked: false });
  assert.deepEqual(lone.rooms.find((r) => r.id === 'hall'), demo.rooms.find((r) => r.id === 'hall'));
  assert.equal(problems(lone).some((x) => x.message.includes('overlaps')), true);
});

test('moveVertex moves bit-identical vertices of other spaces', () => {
  // Oracle: corner (950, 150) belongs to bedroom and office.
  const moved = moveVertex(demoPlan(), 'bedroom', 1, [950, 100]);
  assert.deepEqual(moved.rooms.find((r) => r.id === 'office')!.polygon[0], [950, 100]);
  const lone = moveVertex(demoPlan(), 'bedroom', 1, [950, 100], { linked: false });
  assert.deepEqual(lone.rooms.find((r) => r.id === 'office')!.polygon[0], [950, 150]);
});

test('an opening clamps to a wall that became shorter than its position allows', () => {
  // Oracle: door 100 wide at x 350 on the bottom edge 0..400; corner (400, 300) moves to (200, 300), the edge is 200 long, so the door centre must lie in 50..150.
  const withDoor = addOpening(box, 'door', [350, 300], 100, 12) as { plan: Plan };
  const moved = moveVertex(withDoor.plan, 'a', 2, [200, 300]);
  const at = moved.openings![0]!.at;
  assert.ok(at[1] === 300 && at[0] >= 50 && at[0] <= 150, String(at));
  assert.equal(validatePlan(moved).ok, true);
});

test('deleteSpace removes the devices lying only in the space', () => {
  // Oracle: demo kids' room devices lie in kids; unplaced() lists their entities again.
  const demo = demoPlan();
  const mine = demo.devices!.filter((d) => d.entity.split('.')[1]!.startsWith('kids_'));
  assert.ok(mine.length > 0);
  const after = deleteSpace(demo, 'kids');
  assert.equal(after.devices!.length, demo.devices!.length - mine.length);
  assert.equal(after.devices!.some((d) => d.entity.includes('kids_')), false);
  const back = unplaced(after, mine.map((d) => ({ entity_id: d.entity, device_class: ['temperature', 'humidity', 'power', 'energy', 'occupancy'].includes(d.kind) ? d.kind : undefined })));
  assert.deepEqual(back.map((e) => e.entity_id), mine.map((d) => d.entity));
});

const twoRooms: Plan = {
  rooms: [
    { id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] },
    { id: 'b', name: 'B', polygon: [[400, 0], [800, 0], [800, 300], [400, 300]] },
  ],
};

test('addHeater snaps onto the nearest edge of its room', () => {
  // Oracle: room a's bottom edge is y = 300 from x 0 to 400; (150, 290) is 10 cm from it, the left edge x = 0 is 150 away.
  const r = addHeater(box, [150, 290], 80, 'a', 20);
  assert.ok('plan' in r);
  assert.deepEqual(r.plan.heaters, [{ at: [150, 300], width: 80, room: 'a' }]);
  assert.equal(r.index, 0);
  assert.equal(box.heaters, undefined);
  assert.deepEqual(problems(r.plan), []);
  // The shared edge x = 400 is not an edge of room a's rival: a heater of b at (390, 100) snaps to b's left edge x = 400.
  const b = addHeater(twoRooms, [390, 100], 80, 'b', 20);
  assert.ok('plan' in b);
  assert.deepEqual(b.plan.heaters![0]!.at, [400, 100]);
});

test('addHeater clamps the centre so the heater fits on the edge', () => {
  // Oracle: bottom edge x 0..400, width 80: the centre ranges 40..360; a click at x 10 gives 40.
  const r = addHeater(box, [10, 295], 80, 'a', 20);
  assert.ok('plan' in r);
  assert.deepEqual(r.plan.heaters![0]!.at, [40, 300]);
});

test('addHeater out of reach is an error', () => {
  // Oracle: (200, 150) is 150 cm from the nearest edge (top y = 0 and bottom y = 300), radius 20.
  assert.deepEqual(addHeater(box, [200, 150], 80, 'a', 20), { error: 'no edge within reach' });
  // Room b's edges are far from (100, 290) although room a's bottom edge is 10 cm away.
  assert.deepEqual(addHeater(twoRooms, [100, 290], 80, 'b', 20), { error: 'no edge within reach' });
});

test('moveHeater, resizeHeater, setHeaterEntity and deleteHeater edit one heater and leave the input untouched', () => {
  const start = addHeater(box, [150, 290], 80, 'a', 20) as { plan: Plan };
  const copy = structuredClone(start.plan);
  // Oracle: top edge y = 0; (300, 8) is 8 cm from it.
  const moved = moveHeater(start.plan, 0, [300, 8], 20);
  assert.deepEqual(moved.heaters![0]!.at, [300, 0]);
  assert.equal(moveHeater(start.plan, 0, [200, 150], 20), start.plan);
  // Oracle: width 200 on the bottom edge (0..400) keeps centre 150 (range 100..300); width 340 shifts it to 170.
  assert.deepEqual(resizeHeater(start.plan, 0, 200).heaters![0]!.at, [150, 300]);
  assert.deepEqual(resizeHeater(start.plan, 0, 340).heaters![0], { at: [170, 300], width: 340, room: 'a' });
  const named = setHeaterEntity(start.plan, 0, 'climate.living');
  assert.equal(named.heaters![0]!.entity, 'climate.living');
  assert.equal('entity' in setHeaterEntity(named, 0, undefined).heaters![0]!, false);
  assert.deepEqual(deleteHeater(start.plan, 0).heaters, []);
  assert.deepEqual(start.plan, copy);
  assert.throws(() => deleteHeater(start.plan, 3));
});

test('setHeaterLabel sets, replaces and clears the chip anchor without touching the input', () => {
  const added = addHeater(box, [150, 290], 80, 'a', 20);
  assert.ok('plan' in added);
  const copy = structuredClone(added.plan);
  // Oracle: addHeater snaps the centre to room a's bottom edge y = 300 at x 150, width 80.
  const set = setHeaterLabel(added.plan, 0, [150, 280]);
  assert.deepEqual(set.heaters![0], { at: [150, 300], width: 80, room: 'a', label: [150, 280] });
  assert.deepEqual(setHeaterLabel(set, 0, [200, 260]).heaters![0]!.label, [200, 260]);
  assert.equal('label' in setHeaterLabel(set, 0, undefined).heaters![0]!, false);
  assert.deepEqual(added.plan, copy, 'input not mutated');
  assert.deepEqual(problems(set), []);
});

test('moveHeater leaves the chip label where it was; translatePlan and scalePlan carry it', () => {
  // Oracle: the label [150, 280] is an anchor of its own, so moving the radiator (150, 300) to the top
  // edge at (300, 0) leaves it; a shift of [10, -20] makes it [160, 260]; half scale rounds to 0.1 cm.
  const added = addHeater(box, [150, 290], 80, 'a', 20);
  assert.ok('plan' in added);
  const start = setHeaterLabel(added.plan, 0, [150, 280]);
  assert.deepEqual(moveHeater(start, 0, [300, 8], 20).heaters![0], { at: [300, 0], width: 80, room: 'a', label: [150, 280] });
  assert.deepEqual(translatePlan(start, [10, -20]).heaters![0], { at: [160, 280], width: 80, room: 'a', label: [160, 260] });
  assert.deepEqual(scalePlan(start, 0.5).heaters![0], { at: [75, 150], width: 40, room: 'a', label: [75, 140] });
});

test('deleteSpace drops its heaters with their chip label', () => {
  const added = addHeater(twoRooms, [200, 290], 80, 'a', 20);
  assert.ok('plan' in added);
  const start = setHeaterLabel(added.plan, 0, [200, 280]);
  assert.deepEqual(deleteSpace(start, 'a').heaters, []);
});

test('moveEdge carries a heater with its edge', () => {
  // Oracle: heater at (200, 300) on room a's bottom edge y = 300; moving that edge (index 2) by 50 down makes y = 350 and keeps x.
  const base = { ...twoRooms, heaters: [{ at: [200, 300] as const, width: 80, room: 'a' }] };
  const moved = moveEdge(base, 'a', 2, [0, 50]);
  assert.deepEqual(moved.rooms[0]!.polygon[2], [400, 350]);
  assert.deepEqual(moved.heaters![0]!.at, [200, 350]);
  assert.deepEqual(problems(moved), []);
  // Oracle: a heater on the shared edge x = 400 belongs to room b; moving room a's right edge (index 1) by 50 moves room b's left edge with it.
  const shared = { ...twoRooms, heaters: [{ at: [400, 150] as const, width: 80, room: 'b' }] };
  const m2 = moveEdge(shared, 'a', 1, [50, 0]);
  assert.deepEqual(m2.heaters![0]!.at, [450, 150]);
  assert.deepEqual(problems(m2), []);
  // Unlinked, room a's edge moves alone and the heater of b stays on b.
  assert.deepEqual(moveEdge(shared, 'a', 1, [50, 0], { linked: false }).heaters![0]!.at, [400, 150]);
});

test('deleteSpace removes the heaters of that room only', () => {
  const base = { ...twoRooms, heaters: [{ at: [200, 300] as const, width: 80, room: 'a' }, { at: [600, 0] as const, width: 80, room: 'b' }] };
  assert.deepEqual(deleteSpace(base, 'a').heaters, [{ at: [600, 0], width: 80, room: 'b' }]);
});

test('scalePlan scales a heater by 2', () => {
  // Oracle: at [150, 300] -> [300, 600]; width 80 -> 160.
  const scaled = scalePlan({ ...box, heaters: [{ at: [150, 300], width: 80, room: 'a', entity: 'climate.x' }] }, 2);
  assert.deepEqual(scaled.heaters, [{ at: [300, 600], width: 160, room: 'a', entity: 'climate.x' }]);
  assert.deepEqual(problems(scaled), []);
});

test('unplaced counts a heater climate as placed', () => {
  const plan: Plan = { ...box, heaters: [{ at: [150, 300], width: 80, room: 'a', entity: 'climate.hall' }] };
  const rest = unplaced(plan, [{ entity_id: 'climate.hall' }, { entity_id: 'climate.bath' }]);
  assert.deepEqual(rest.map((e) => e.entity_id), ['climate.bath']);
});

test('problems reports an invalid heater at its position', () => {
  const bad: Plan = { ...box, heaters: [{ at: [150, 150], width: 80, room: 'a' }] };
  const [p] = problems(bad);
  assert.equal(p!.path, 'plan.heaters[0]');
  assert.deepEqual(p!.at, [150, 150]);
});

test('a plan without heaters passes through the model untouched', () => {
  const demo = demoPlan();
  delete demo.heaters;
  assert.equal('heaters' in demo, false);
  const copy = structuredClone(demo);
  assert.deepEqual(moveEdge(demo, 'bedroom', 1, [0, 0]), copy);
  assert.deepEqual(scalePlan(scalePlan(demo, 1), 1), copy);
  const kept = deleteSpace(demo, 'office');
  assert.equal('heaters' in kept, false);
  assert.deepEqual(demo, copy);
});
