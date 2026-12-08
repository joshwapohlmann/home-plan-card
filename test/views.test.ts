import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout } from '../src/layout.ts';
import type { Plan } from '../src/plan.ts';
import { chipText, markers, roomPower, type States } from '../src/views.ts';

const plan: Plan = {
  rooms: [
    { id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] },
    { id: 'b', name: 'B', polygon: [[400, 0], [700, 0], [700, 300], [400, 300]] },
  ],
  devices: [
    { entity: 'sensor.a_t', kind: 'temperature', position: [30, 30] },
    { entity: 'sensor.a_h', kind: 'humidity', position: [30, 30] },
    { entity: 'climate.a', kind: 'climate', position: [200, 20] },
    { entity: 'switch.a_plug', kind: 'plug', position: [350, 250] },
    { entity: 'sensor.a_w', kind: 'power', position: [350, 250] },
    { entity: 'sensor.a_kwh', kind: 'energy', position: [350, 250] },
    { entity: 'sensor.b_w', kind: 'power', position: [500, 250] },
    { entity: 'light.a', kind: 'light', position: [200, 150] },
    { entity: 'scene.a', kind: 'scene', position: [200, 150] },
    { entity: 'camera.b', kind: 'camera', position: [650, 30] },
    { entity: 'binary_sensor.a_occ', kind: 'occupancy', position: [380, 20] },
  ],
};
const l = layout(plan);
const s = (state: string, attributes: Record<string, unknown> = {}) => ({ state, attributes });
const states: States = {
  'sensor.a_t': s('21.43'),
  'sensor.a_h': s('47.6'),
  // 20.96, not 20.95: 20.95 is 20.9499... in binary and rounds down.
  'climate.a': s('heat', { current_temperature: 20.96, temperature: 21.5 }),
  'switch.a_plug': s('on'),
  'sensor.a_w': s('926.4'),
  'sensor.b_w': s('60'),
};

test('each view shows only its kinds; occupancy and energy sensors show in none', () => {
  const kinds = (v: Parameters<typeof markers>[1]) => markers(l, v).flatMap((m) => m.entities).sort();
  assert.deepEqual(kinds('light'), ['light.a', 'scene.a']);
  assert.deepEqual(kinds('heating'), ['climate.a', 'sensor.a_h', 'sensor.a_t']);
  assert.deepEqual(kinds('security'), ['camera.b']);
  assert.deepEqual(kinds('energy'), ['sensor.a_w', 'sensor.b_w', 'switch.a_plug']);
});

test('temperature and humidity at one position merge into one chip; so do plug and power', () => {
  const heating = markers(l, 'heating');
  assert.deepEqual(heating.map((m) => [m.type, m.kind, m.entities]), [
    ['chip', 'temperature', ['sensor.a_t', 'sensor.a_h']],
    ['chip', 'climate', ['climate.a']],
  ]);
  const energy = markers(l, 'energy');
  assert.deepEqual(energy.map((m) => [m.type, m.kind, m.entities]), [
    ['chip', 'plug', ['switch.a_plug', 'sensor.a_w']],
    ['chip', 'power', ['sensor.b_w']],
  ]);
});

test('markers left at one position spread -0.5, 0.5; a lone one stays at 0', () => {
  assert.deepEqual(markers(l, 'light').map((m) => m.spread), [-0.5, 0.5]);
  assert.deepEqual(markers(l, 'security').map((m) => [m.type, m.spread]), [['camera', 0]]);
});

test('chip texts', () => {
  const [th, climate] = markers(l, 'heating');
  assert.equal(chipText(th!, states), '21.4° · 48%');
  assert.equal(chipText(climate!, states), '21.0° → 21.5°');
  const [plug, power] = markers(l, 'energy');
  assert.equal(chipText(plug!, states), '926 W');
  assert.equal(chipText(power!, states), '60 W');
  assert.equal(chipText(th!, {}), '– · –', 'missing states');
});

test('room power totals sum the power sensors placed in each room', () => {
  assert.deepEqual([...roomPower(l, states)], [['a', 926.4], ['b', 60]]);
});

test('camera thumbnail: centre inside the camera room, away from openings', () => {
  // Camera in B's top-right corner (B spans x 400..700): only down-left keeps the centre in B.
  assert.deepEqual(markers(l, 'security')[0]!.toward, [-1, 1]);
  // Camera on a long left wall with a door just below it: both right diagonals stay in the room;
  // down-right (centre (126, 354) at 0.5 px/cm) would cover the door at (0, 400), up-right not.
  const wide: Plan = {
    rooms: [{ id: 'r', name: 'R', polygon: [[0, 0], [1000, 0], [1000, 600], [0, 600]] }],
    openings: [{ kind: 'door', at: [0, 400], width: 90 }],
    devices: [{ entity: 'camera.c', kind: 'camera', position: [30, 300] }],
  };
  assert.deepEqual(markers(layout(wide), 'security')[0]!.toward, [1, -1]);
});

test("a heater with a thermostat gets a chip in the heating view at its label or its shape's centre", () => {
  const heated: Plan = {
    rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }],
    heaters: [
      { at: [200, 300], width: 100, room: 'a', entity: 'climate.hall' },
      { at: [100, 300], width: 60, room: 'a', entity: 'climate.kitchen', label: [150, 260] },
      { at: [350, 300], width: 60, room: 'a' },
    ],
  };
  const chips = markers(layout(heated), 'heating');
  // Oracle: the bottom edge y = 300 is an outer wall, so the rectangle starts 20/2 = 10 cm inside it
  // at y = 290, spans x 150..250 for the first heater and is 25 cm deep to y = 265; its centroid is
  // ((150 + 250) / 2, (290 + 265) / 2) = (200, 277.5). The second heater's label replaces that
  // anchor; the third has no entity, so no chip.
  assert.deepEqual(chips.map((m) => [m.key, m.entities, m.position, m.room, m.heater]), [
    ['heater:0', ['climate.hall'], [200, 277.5], 'a', 0],
    ['heater:1', ['climate.kitchen'], [150, 260], 'a', 1],
  ]);
  assert.deepEqual([chips[0]!.type, chips[0]!.kind], ['chip', 'climate']);
  assert.equal(chipText(chips[0]!, { 'climate.hall': s('heat', { current_temperature: 21.5, temperature: 23 }) }), '21.5° → 23°');
  for (const v of ['light', 'security', 'energy'] as const) assert.deepEqual(markers(layout(heated), v), [], v);
});
