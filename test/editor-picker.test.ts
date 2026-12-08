import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaOf, contactItems, entityItems, groupItems, unplacedCount, unplacedTotal, type Registries } from '../src/editor/picker.ts';
import type { Plan } from '../src/plan.ts';

// Registry shapes as Home Assistant 2026.11.2 serves them (M31): device_class only in state attributes,
// an entity's area its own or its device's.
const hass: Registries = {
  states: {
    'light.kitchen': { attributes: { friendly_name: 'Kitchen light' } },
    'light.desk': { attributes: { friendly_name: 'Desk lamp' } },
    'climate.living': { attributes: { friendly_name: 'Living thermostat' } },
    'sensor.living_temp': { attributes: { friendly_name: 'Living temperature', device_class: 'temperature' } },
    'sensor.uptime': { attributes: { friendly_name: 'Uptime', device_class: 'duration' } },
    'binary_sensor.hall_motion': { attributes: { friendly_name: 'Hall motion', device_class: 'motion' } },
    'binary_sensor.front_door': { attributes: { friendly_name: 'Front door', device_class: 'door' } },
    'switch.hidden': { attributes: { friendly_name: 'Hidden plug' } },
  },
  entities: {
    'light.kitchen': { entity_id: 'light.kitchen', area_id: 'kitchen' },
    'light.desk': { entity_id: 'light.desk', device_id: 'd1' },
    'climate.living': { entity_id: 'climate.living', area_id: 'living' },
    'switch.hidden': { entity_id: 'switch.hidden', hidden: true },
  },
  devices: { d1: { id: 'd1', area_id: 'office' } },
  areas: { kitchen: { area_id: 'kitchen', name: 'Kitchen' }, living: { area_id: 'living', name: 'Living room' }, office: { area_id: 'office', name: 'Office' } },
};

test("area: the entity's own, else its device's", () => {
  assert.equal(areaOf(hass, 'light.kitchen'), 'kitchen');
  assert.equal(areaOf(hass, 'light.desk'), 'office');
  assert.equal(areaOf(hass, 'sensor.living_temp'), undefined);
});

test('the list holds entities with a device kind, not hidden ones, marked when placed', () => {
  const plan: Plan = { rooms: [], devices: [{ entity: 'light.kitchen', kind: 'light', position: [0, 0] }] };
  const items = entityItems(hass, plan);
  // Sorted by friendly name: Desk lamp, Hall motion, Kitchen light, Living temperature, Living thermostat.
  assert.deepEqual(
    items.map((i) => [i.entity, i.kind, i.placed]),
    [
      ['light.desk', 'light', false],
      ['binary_sensor.hall_motion', 'occupancy', false],
      ['light.kitchen', 'light', true],
      ['sensor.living_temp', 'temperature', false],
      ['climate.living', 'climate', false],
    ],
  );
  assert.equal(unplacedCount(items), 4);
});

test("groups by area, the selected room's area first and 'No area' last, filtered by kind and text", () => {
  const items = entityItems(hass, { rooms: [] });
  assert.deepEqual(groupItems(hass, items, { firstArea: 'office' }).map((g) => g.name), ['Office', 'Kitchen', 'Living room', 'No area']);
  assert.deepEqual(groupItems(hass, items, { kind: 'light' }).flatMap((g) => g.items.map((i) => i.entity)), ['light.kitchen', 'light.desk']);
  assert.deepEqual(groupItems(hass, items, { text: 'LIVING' }).flatMap((g) => g.items.map((i) => i.entity)), ['climate.living', 'sensor.living_temp']); // Living room group, then No area
});

test('contacts: binary sensors of class door, window, garage_door or opening only', () => {
  assert.deepEqual(contactItems(hass).map((c) => c.entity), ['binary_sensor.front_door']);
});

// [impl->dsn~editor-entity-picker~2] Oracle: the fixture above, counted by hand.
// Entities with a device kind: light.kitchen, light.desk, climate.living, sensor.living_temp (temperature), binary_sensor.hall_motion (motion) = 5.
// Left out: sensor.uptime (duration has no kind), binary_sensor.front_door (door is a contact), switch.hidden (hidden).
test('the Devices badge counts the listed entities the plan does not place', () => {
  assert.equal(unplacedTotal(hass, { rooms: [] }), 5);
  assert.equal(unplacedTotal(hass, { rooms: [], devices: [{ entity: 'light.kitchen', kind: 'light', position: [0, 0] }] }), 4);
  const all: Plan = {
    rooms: [],
    devices: ['light.kitchen', 'light.desk', 'climate.living', 'sensor.living_temp', 'binary_sensor.hall_motion'].map((entity) => ({ entity, kind: 'light' as const, position: [0, 0] as [number, number] })),
  };
  assert.equal(unplacedTotal(hass, all), 0);
});
