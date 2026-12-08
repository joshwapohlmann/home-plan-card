import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insideOrOnBoundary } from '../src/geometry.ts';
import { DEVICE_KINDS, planEntities, validatePlan } from '../src/plan.ts';
import { BALCONY, ROOMS, demoPlan, entity, entityAreas } from '../demo/home.ts';
import { toYaml } from '../demo/yaml.ts';
import { layout } from '../src/layout.ts';

test('the demo plan passes the plan validator', () => {
  const r = validatePlan(demoPlan());
  assert.deepEqual(r.ok ? [] : r.errors, []);
});

test('the demo has 6 to 8 rooms plus a balcony (work package stage 1)', () => {
  const plan = demoPlan();
  assert.ok(plan.rooms.length >= 6 && plan.rooms.length <= 8);
  assert.deepEqual(plan.outdoor?.map((o) => o.id), [BALCONY.id]);
});

test('every room has every device kind, inside the room, and a door and a window contact (feat~demo-home~1)', () => {
  const plan = demoPlan();
  const contacts = new Set((plan.openings ?? []).map((o) => o.contact));
  for (const room of plan.rooms) {
    const here = (plan.devices ?? []).filter((d) => d.entity.split('.')[1]!.startsWith(`${room.id}_`));
    // A thermostat carried by the room's heater has no device marker of its own.
    const heated = (plan.heaters ?? []).some((h) => h.room === room.id && h.entity === entity.climate(room.id));
    const kinds = Object.keys(DEVICE_KINDS).filter((k) => !(heated && k === 'climate'));
    assert.deepEqual(new Set(here.map((d) => d.kind)), new Set(kinds), room.id);
    for (const d of here) assert.ok(insideOrOnBoundary(d.position, room.polygon), `${d.entity} inside ${room.id}`);
    assert.ok(contacts.has(entity.door(room.id)), `${room.id} door contact`);
    assert.ok(contacts.has(entity.window(room.id)), `${room.id} window contact`);
  }
});

test('every plan entity has an area', () => {
  const areas = entityAreas();
  const spaces = new Set([...ROOMS.map((r) => r.id), BALCONY.id]);
  for (const e of planEntities(demoPlan())) assert.ok(spaces.has(areas[e]!), e);
});

test('YAML writer output, compared with hand-written YAML', () => {
  const yaml = toYaml({ a: 1, b: 'x: y', c: [[0, 1], { d: true, e: [] }], f: {}, g: undefined });
  assert.equal(yaml, 'a: 1\nb: "x: y"\nc:\n  - [0, 1]\n  - d: true\n    e: []\nf: {}\n');
});

test('the demo has 3 to 4 heaters, one without an entity, each on an edge of its room, no entity twice (dsn~heaters-on-walls~2)', () => {
  const plan = demoPlan();
  const heaters = plan.heaters ?? [];
  assert.ok(heaters.length >= 3 && heaters.length <= 4);
  assert.equal(heaters.filter((h) => !h.entity).length, 1);
  assert.equal(layout(plan).heaters.length, heaters.length, 'every heater has a rectangle');
  const all = planEntities(plan);
  assert.equal(new Set(all).size, all.length);
});
