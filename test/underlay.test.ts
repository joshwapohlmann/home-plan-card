import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout } from '../src/layout.ts';
import type { Plan } from '../src/plan.ts';
import { securityRooms, heatSources, heatKey } from '../src/underlay.ts';

/** Living and hall side by side, balcony below the living room. */
const plan: Plan = {
  rooms: [
    { id: 'living', name: 'Living', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] },
    { id: 'hall', name: 'Hall', polygon: [[400, 0], [600, 0], [600, 300], [400, 300]] },
  ],
  outdoor: [{ id: 'balcony', name: 'Balcony', polygon: [[0, 300], [400, 300], [400, 450], [0, 450]] }],
  openings: [
    { kind: 'door', at: [400, 150], width: 90, contact: 'binary_sensor.inner' },
    { kind: 'door', at: [600, 150], width: 100, contact: 'binary_sensor.front' },
    { kind: 'door', at: [200, 300], width: 100, contact: 'binary_sensor.balcony' },
    { kind: 'window', at: [200, 0], width: 120, contact: 'binary_sensor.window' },
  ],
};
const l = layout(plan);
const open = (...ids: string[]) => Object.fromEntries(ids.map((id) => [`binary_sensor.${id}`, { state: 'on', attributes: {} }]));

test('openings to the outside: front door (plan boundary), balcony door (outdoor area), window; not the interior door', () => {
  assert.deepEqual(l.openings.map((o) => o.outside), [false, true, true, true]);
});

test('security tint: an open interior door tints nothing; outside openings tint their room', () => {
  assert.deepEqual([...securityRooms(l, open('inner'))], []);
  assert.deepEqual([...securityRooms(l, open('front'))], ['hall']);
  assert.deepEqual([...securityRooms(l, open('balcony'))], ['living']);
  assert.deepEqual([...securityRooms(l, open('window'))], ['living']);
  assert.deepEqual([...securityRooms(l, {})], [], 'all closed');
});

/** Living room alone, an 80 cm radiator centred at [100, 0] on its outer top wall. */
const heated: Plan = {
  rooms: [{ id: 'living', name: 'Living', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }],
  heaters: [{ at: [100, 0], width: 80, room: 'living', entity: 'climate.living' }],
};
const thermostats = (t: number) => ({ 'climate.living': { state: 'heat', attributes: { current_temperature: t } } });

test("a heater's thermostat feeds one sensor at its rectangle's centroid in its room", () => {
  // Outer wall face 20/2 = 10 cm inside the wall's centre line, rectangle 80 cm wide from x 60 to
  // 140 and 25 cm deep from y 10 to 35; its centroid is [(60 + 140) / 2, (10 + 35) / 2] = [100, 22.5].
  const src = heatSources(heated, layout(heated), thermostats(21.5));
  assert.deepEqual(src.sensors, [{ at: [100, 22.5], room: 0, value: 21.5 }]);
});

test('a heater without an entity or with an unavailable thermostat feeds no sensor', () => {
  const bare: Plan = { ...heated, heaters: [{ at: [100, 0], width: 80, room: 'living' }] };
  assert.deepEqual(heatSources(bare, layout(bare), {}).sensors, [], 'no entity');
  const unavailable = { 'climate.living': { state: 'unavailable', attributes: {} } };
  assert.deepEqual(heatSources(heated, layout(heated), unavailable).sensors, [], 'unavailable');
});

test("heatKey changes when a heater's thermostat reading changes", () => {
  const lh = layout(heated);
  const key = (t: number) => heatKey(heatSources(heated, lh, thermostats(t)), 0);
  assert.equal(key(21.5), key(21.5));
  assert.notEqual(key(21.5), key(22));
});
