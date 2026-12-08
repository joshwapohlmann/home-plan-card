import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout } from '../src/layout.ts';
import type { Plan } from '../src/plan.ts';
import { sameSelection, selectionInfo } from '../src/selection.ts';
import { markers, type States } from '../src/views.ts';

const plan: Plan = {
  rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }],
  openings: [
    { kind: 'door', at: [400, 150], width: 90, contact: 'binary_sensor.front' },
    { kind: 'window', at: [200, 0], width: 120 },
  ],
  devices: [
    { entity: 'light.a', kind: 'light', position: [200, 150] },
    { entity: 'scene.a', kind: 'scene', position: [50, 250] },
    { entity: 'switch.a', kind: 'plug', position: [350, 250] },
    { entity: 'sensor.a_w', kind: 'power', position: [350, 250] },
    { entity: 'climate.a', kind: 'climate', position: [30, 30] },
  ],
};
const l = layout(plan);
const all = [...markers(l, 'light'), ...markers(l, 'energy'), ...markers(l, 'heating')];
const s = (state: string, attributes: Record<string, unknown> = {}) => ({ state, attributes });
const states: States = {
  'light.a': s('on', { friendly_name: 'Ceiling' }),
  'scene.a': s('unknown'),
  'switch.a': s('off'),
  'sensor.a_w': s('0', { unit_of_measurement: 'W' }),
  'climate.a': s('heat', { current_temperature: 19.5, temperature: 21 }),
  'binary_sensor.front': s('on', { friendly_name: 'Front door' }),
};
const info = (sel: Parameters<typeof selectionInfo>[0]) => selectionInfo(sel, all, l, states);

test('lights and switches toggle, scenes activate, others only show details', () => {
  assert.deepEqual(info({ type: 'marker', key: 'light.a' }), { entity: 'light.a', name: 'Ceiling', state: 'on', action: 'toggle' });
  assert.deepEqual(info({ type: 'marker', key: 'scene.a' }), { entity: 'scene.a', name: 'scene.a', state: 'unknown', action: 'activate' });
  assert.deepEqual(info({ type: 'marker', key: 'switch.a' }), { entity: 'switch.a', name: 'switch.a', state: '0 W', action: 'toggle' }, 'plug chip: switch toggles, state is the chip text');
  assert.deepEqual(info({ type: 'marker', key: 'climate.a' }), { entity: 'climate.a', name: 'climate.a', state: '19.5° → 21°', action: undefined });
});

test('doors and windows: details of their contact, open or closed; without a contact no details', () => {
  assert.deepEqual(info({ type: 'opening', index: 0 }), { entity: 'binary_sensor.front', name: 'Front door', state: 'open' });
  assert.deepEqual(info({ type: 'opening', index: 1 }), { name: 'Window', state: 'no contact' });
});

test('same selection: a second tap on the selected item clears it', () => {
  assert.equal(sameSelection({ type: 'marker', key: 'light.a' }, { type: 'marker', key: 'light.a' }), true);
  assert.equal(sameSelection({ type: 'opening', index: 0 }, { type: 'opening', index: 1 }), false);
  assert.equal(sameSelection({ type: 'opening', index: 0 }, { type: 'marker', key: 'light.a' }), false);
  assert.equal(sameSelection(undefined, { type: 'opening', index: 0 }), false);
});

test('a heater with an entity selects as that thermostat; one without is not selectable (dsn~heaters-on-walls~2)', () => {
  const hp: Plan = {
    rooms: plan.rooms,
    heaters: [{ at: [200, 0], width: 100, room: 'a', entity: 'climate.a' }, { at: [200, 300], width: 100, room: 'a' }],
  };
  const hl = layout(hp);
  assert.equal(hl.heaters.length, 2);
  assert.deepEqual(selectionInfo({ type: 'heater', index: 0 }, [], hl, states), { entity: 'climate.a', name: 'climate.a', state: '19.5° → 21°' });
  assert.equal(selectionInfo({ type: 'heater', index: 1 }, [], hl, states), undefined);
});
