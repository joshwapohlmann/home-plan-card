import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planEntities, planWalls, validatePlan, type Plan } from '../src/plan.ts';

/** Two rooms side by side with a door between them, a balcony below the left one. */
const valid = (): Plan => ({
  rooms: [
    { id: 'living', name: 'Living', area: 'living_room', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] },
    { id: 'hall', name: 'Hall', polygon: [[400, 0], [600, 0], [600, 300], [400, 300]] },
  ],
  outdoor: [{ id: 'balcony', name: 'Balcony', polygon: [[0, 300], [400, 300], [400, 450], [0, 450]] }],
  openings: [
    { kind: 'door', at: [400, 150], width: 90, contact: 'binary_sensor.living_door' },
    { kind: 'window', at: [200, 0], width: 120 },
  ],
  devices: [
    { entity: 'light.living', kind: 'light', position: [200, 150] },
    { entity: 'climate.living', kind: 'climate', position: [0, 100], rotation: 90 },
    { entity: 'sensor.balcony_temperature', kind: 'temperature', position: [200, 400] },
  ],
});

const errorsOf = (plan: unknown): string[] => {
  const r = validatePlan(plan);
  return r.ok ? [] : r.errors;
};

test('a valid plan passes and is returned unchanged', () => {
  const plan = valid();
  const r = validatePlan(plan);
  assert.deepEqual(r, { ok: true, plan });
});

test('derived walls: two adjacent rectangles give 5 walls', () => {
  // Shared edge once; top edges and bottom edges of both rooms each form one straight wall.
  assert.equal(planWalls(valid()).length, 5);
});

test('plan entities list devices then contacts', () => {
  assert.deepEqual(planEntities(valid()), [
    'light.living',
    'climate.living',
    'sensor.balcony_temperature',
    'binary_sensor.living_door',
  ]);
});

test('non-mapping input is rejected', () => {
  assert.deepEqual(errorsOf(null), ['plan: must be a mapping']);
  assert.deepEqual(errorsOf([]), ['plan: must be a mapping']);
});

test('unknown keys are reported, so typos do not pass silently', () => {
  const plan = valid() as unknown as Record<string, unknown>;
  (plan.devices as Record<string, unknown>[])[0]!.positon = [1, 1];
  assert.ok(errorsOf(plan).includes('plan.devices[0]: unknown key "positon"'));
});

test('rooms: missing, empty, duplicate id, bad area id', () => {
  assert.ok(errorsOf({}).includes('plan: missing "rooms"'));
  // Source: dsn~editor-visual-editor~1 (an empty plan opens drawing at once), so no room is valid.
  assert.deepEqual(validatePlan({ rooms: [] }), { ok: true, plan: { rooms: [] } });
  assert.deepEqual(errorsOf({ rooms: [], outdoor: [{ id: 'b', name: 'B', polygon: [[0, 0], [1, 1]] }] }), ['plan.outdoor[0].polygon: needs at least 3 points']);
  assert.equal(validatePlan({ rooms: [], outdoor: [{ id: 'b', name: 'B', polygon: [[0, 0], [100, 0], [100, 100]] }] }).ok, true);
  const dup = valid();
  dup.rooms[1]!.id = 'living';
  assert.ok(errorsOf(dup).includes('plan.rooms[1].id: duplicate id "living"'));
  const area = valid();
  area.rooms[0]!.area = 'Living Room';
  assert.equal(errorsOf(area).length, 1);
  assert.match(errorsOf(area)[0]!, /^plan\.rooms\[0\]\.area: "Living Room" does not match/);
});

test('polygons: too few points, negative coordinates, zero area, crossing edges', () => {
  const p = (polygon: unknown) => errorsOf({ rooms: [{ id: 'r', name: 'R', polygon }] });
  assert.deepEqual(p([[0, 0], [1, 1]]), ['plan.rooms[0].polygon: needs at least 3 points']);
  assert.deepEqual(p([[-1, 0], [10, 0], [10, 10]]), ['plan.rooms[0].polygon[0][0]: must be at least 0']);
  assert.deepEqual(p([[0, 0], [10, 0], [20, 0]]), ['plan.rooms[0].polygon: has no area']);
  // Asymmetric bow tie: shoelace area 2000, edges (0,0)-(100,100) and (100,0)-(0,60) cross.
  assert.deepEqual(p([[0, 0], [100, 100], [100, 0], [0, 60]]), ['plan.rooms[0].polygon: edges cross or touch']);
  assert.deepEqual(p([[0, 0], ['a', 0], [10, 10]]), ['plan.rooms[0].polygon[1][0]: must be a finite number']);
});

test('openings: wrong kind, zero width, off any wall, too wide for its wall, contact domain', () => {
  const o = (opening: Record<string, unknown>) => errorsOf({ ...valid(), openings: [opening] });
  assert.ok(o({ kind: 'gate', at: [400, 150], width: 90 }).includes('plan.openings[0].kind: must be "door" or "window"'));
  assert.ok(o({ kind: 'door', at: [400, 150], width: 0 }).includes('plan.openings[0].width: must be greater than 0'));
  assert.deepEqual(o({ kind: 'door', at: [200, 150], width: 90 }), [
    'plan.openings[0]: does not lie on a wall with room for its width',
  ]);
  // The left room's left wall is 300 long; a 320 wide opening cannot fit.
  assert.deepEqual(o({ kind: 'window', at: [0, 150], width: 320 }), [
    'plan.openings[0]: does not lie on a wall with room for its width',
  ]);
  assert.match(
    o({ kind: 'door', at: [400, 150], width: 90, contact: 'switch.door' })[0]!,
    /contact: domain "switch" must be one of binary_sensor/,
  );
});

test('openings on explicit walls: a door is valid only where an explicit wall runs', () => {
  const plan = { ...valid(), walls: [{ from: [400, 0], to: [400, 300] }], openings: [{ kind: 'door', at: [400, 150], width: 90 }] };
  assert.deepEqual(errorsOf(plan), []);
  plan.openings = [{ kind: 'door', at: [200, 0], width: 90 }];
  assert.deepEqual(errorsOf(plan), ['plan.openings[0]: does not lie on a wall with room for its width']);
  assert.deepEqual(errorsOf({ ...valid(), walls: [{ from: [1, 1], to: [1, 1] }] }), ['plan.walls[0]: has zero length']);
});

test('devices: unknown kind, domain not matching the kind, placed twice, outside every space', () => {
  const d = (...devices: Record<string, unknown>[]) => errorsOf({ ...valid(), devices });
  assert.match(d({ entity: 'light.x', kind: 'lamp', position: [10, 10] })[0]!, /^plan\.devices\[0\]\.kind: must be one of light, scene/);
  assert.match(d({ entity: 'light.x', kind: 'plug', position: [10, 10] })[0]!, /domain "light" must be one of switch/);
  assert.deepEqual(
    d({ entity: 'light.x', kind: 'light', position: [10, 10] }, { entity: 'light.x', kind: 'light', position: [20, 10] }),
    ['plan.devices[1].entity: "light.x" is placed twice'],
  );
  assert.deepEqual(d({ entity: 'light.x', kind: 'light', position: [700, 10] }), [
    'plan.devices[0].position: lies outside every room and outdoor area',
  ]);
  assert.deepEqual(d({ entity: 'Light.X', kind: 'light', position: [10, 10] }).length, 1);
});

test('a device on the balcony counts as placed; one on a wall line counts as inside', () => {
  assert.deepEqual(errorsOf({ ...valid(), devices: [{ entity: 'camera.b', kind: 'camera', position: [399.8, 449.9] }] }), []);
});

test('rooms and outdoor areas may share edges, never area', () => {
  assert.deepEqual(errorsOf(valid()), [], 'adjacent rooms, balcony against the living room');
  const plan = valid();
  plan.rooms[1]!.polygon = [[390, 0], [600, 0], [600, 300], [390, 300]];
  assert.deepEqual(errorsOf({ ...plan, openings: [], devices: [] }), ['plan.rooms[1]: overlaps "living"']);
  const balcony = valid();
  balcony.outdoor![0]!.polygon = [[0, 250], [400, 250], [400, 450], [0, 450]];
  assert.deepEqual(errorsOf({ ...balcony, devices: [] }), ['plan.outdoor[0]: overlaps "living"']);
});

test('orientation: optional, one of the quarter turns', () => {
  assert.deepEqual(errorsOf({ ...valid(), orientation: 270 }), []);
  assert.deepEqual(errorsOf({ ...valid(), orientation: 45 }), ['plan.orientation: must be 0, 90, 180 or 270']);
});

test('swing: doors only, hinge start or end, into a room on either side', () => {
  const door = (swing: unknown, kind = 'door') => errorsOf({ ...valid(), devices: [], openings: [{ kind, at: [400, 150], width: 90, swing }] });
  assert.deepEqual(door({ hinge: 'end', into: 'living' }), []);
  assert.deepEqual(door({ hinge: 'start', into: 'hall' }), []);
  assert.deepEqual(door({ hinge: 'left', into: 'hall' }), ['plan.openings[0].swing.hinge: must be "start" or "end"']);
  assert.deepEqual(door({ hinge: 'end', into: 'attic' }), ['plan.openings[0].swing.into: no room "attic"']);
  assert.deepEqual(door({ hinge: 'end', into: 'hall' }, 'window'), ['plan.openings[0].swing: applies to doors only']);
  // The window on the living room's top wall: the hall lies on neither side of it.
  const far = errorsOf({ ...valid(), devices: [], openings: [{ kind: 'door', at: [200, 0], width: 90, swing: { hinge: 'start', into: 'hall' } }] });
  assert.deepEqual(far, ['plan.openings[0].swing.into: room "hall" is on neither side of the door']);
});

const heaterBox = { rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }] };
test('a heater on a room edge is valid and its entity is listed', () => {
  // Oracle: bottom edge y = 300 spans x 0..400; centre 200, width 100 covers 150..250.
  const r = validatePlan({ ...heaterBox, heaters: [{ at: [200, 300], width: 100, room: 'a', entity: 'climate.hall' }] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.ok && planEntities(r.plan), ['climate.hall']);
});

test('a heater 2 cm off its edge is an error', () => {
  // Oracle: y = 298 is 2 cm from the edge y = 300, beyond the 0.5 cm tolerance of the openings.
  assert.deepEqual(errorsOf({ ...heaterBox, heaters: [{ at: [200, 298], width: 100, room: 'a' }] }), [
    'plan.heaters[0]: does not lie on an edge of room "a" with room for its width',
  ]);
});

test('a heater wider than its edge, or running past an end, is an error', () => {
  // Oracle: centre 30 with width 100 covers -20..80, past the corner at x = 0.
  assert.equal(errorsOf({ ...heaterBox, heaters: [{ at: [30, 300], width: 100, room: 'a' }] }).length, 1);
  assert.equal(errorsOf({ ...heaterBox, heaters: [{ at: [200, 300], width: 0, room: 'a' }] }).length, 1);
});

test('a heater label inside its room is valid; outside it, or not a point, is an error', () => {
  // Oracle: room a spans x 0..400, y 0..300; [200, 250] lies inside it, [200, 320] below it.
  assert.equal(validatePlan({ ...heaterBox, heaters: [{ at: [200, 300], width: 100, room: 'a', label: [200, 250] }] }).ok, true);
  assert.deepEqual(errorsOf({ ...heaterBox, heaters: [{ at: [200, 300], width: 100, room: 'a', label: [200, 320] }] }), [
    'plan.heaters[0].label: lies outside room "a"',
  ]);
  assert.deepEqual(errorsOf({ ...heaterBox, heaters: [{ at: [200, 300], width: 100, room: 'a', label: [200] }] }), [
    'plan.heaters[0].label: must be [x, y]',
  ]);
});

test('a heater of an unknown room is an error', () => {
  assert.deepEqual(errorsOf({ ...heaterBox, heaters: [{ at: [200, 300], width: 100, room: 'zz' }] }), ['plan.heaters[0].room: no room "zz"']);
});

test('a heater entity must be a climate id and unknown keys are rejected', () => {
  assert.deepEqual(errorsOf({ ...heaterBox, heaters: [{ at: [200, 300], width: 100, room: 'a', entity: 'light.x' }] }), [
    'plan.heaters[0].entity: domain "light" must be one of climate',
  ]);
  assert.deepEqual(errorsOf({ ...heaterBox, heaters: [{ at: [200, 300], width: 100, room: 'a', power: 1 }] }), ['plan.heaters[0]: unknown key "power"']);
});

test('an entity shared by a heater and a device, or by two heaters, is an error', () => {
  const shared = errorsOf({
    ...heaterBox,
    devices: [{ entity: 'climate.hall', kind: 'climate', position: [100, 100] }],
    heaters: [{ at: [200, 300], width: 100, room: 'a', entity: 'climate.hall' }],
  });
  assert.deepEqual(shared, ['plan.heaters[0].entity: "climate.hall" is placed twice']);
  const twice = errorsOf({
    ...heaterBox,
    heaters: [{ at: [100, 300], width: 100, room: 'a', entity: 'climate.hall' }, { at: [300, 300], width: 100, room: 'a', entity: 'climate.hall' }],
  });
  assert.deepEqual(twice, ['plan.heaters[1].entity: "climate.hall" is placed twice']);
});
