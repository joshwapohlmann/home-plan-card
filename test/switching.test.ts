import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOLD_MS, ItemGesture, switchCall } from '../src/switching.ts';

// Service names and data keys: Home Assistant service documentation (light/switch/fan/input_boolean
// `toggle`, `scene.turn_on`, `climate.set_hvac_mode` with `hvac_mode`). Thresholds: dsn~hold-to-switch~2
// (500 ms, 10 px, double tap 350 ms and 30 px).
const st = (state: string, attributes: Record<string, unknown> = {}) => ({ state, attributes });

test('lights, switches, fans and input booleans toggle, scenes turn on', () => {
  for (const d of ['light', 'switch', 'fan', 'input_boolean']) {
    assert.deepEqual(switchCall(`${d}.a`, st('on')), { domain: d, service: 'toggle', data: { entity_id: `${d}.a` } });
  }
  assert.deepEqual(switchCall('scene.a', st('unknown')), { domain: 'scene', service: 'turn_on', data: { entity_id: 'scene.a' } });
});

const mode = (c: ReturnType<typeof switchCall>) => (typeof c === 'string' ? c : c.data.hvac_mode);

test('climate: on goes to off; off goes to the remembered mode, else heat, else the first non-off', () => {
  const modes = ['off', 'cool', 'heat', 'auto'];
  assert.deepEqual(switchCall('climate.a', st('heat', { hvac_modes: modes })), { domain: 'climate', service: 'set_hvac_mode', data: { entity_id: 'climate.a', hvac_mode: 'off' } });
  assert.equal(mode(switchCall('climate.a', st('off', { hvac_modes: modes }), 'cool')), 'cool');
  assert.equal(mode(switchCall('climate.a', st('off', { hvac_modes: modes }))), 'heat');
  assert.equal(mode(switchCall('climate.a', st('off', { hvac_modes: ['off', 'cool', 'auto'] }))), 'cool');
  assert.equal(switchCall('climate.a', st('off', { hvac_modes: ['off'] })), 'settings');
});

test('anything else opens settings', () => {
  for (const e of ['sensor.a', 'camera.a', 'binary_sensor.door', 'cover.a']) assert.equal(switchCall(e, st('on')), 'settings');
  assert.equal(switchCall('light.a', undefined), 'settings');
  assert.equal(switchCall('light.a', st('unavailable')), 'settings');
});

const hold = (move: number, ms: number, second = false) => {
  const g = new ItemGesture();
  g.down(1, 0, 0, 1000, 'k');
  if (second) g.down(2, 50, 50, 1100, undefined);
  g.move(1, move, 0);
  return g.hold(1000 + ms);
};

test('hold: 500 ms under 10 px acts', () => {
  assert.deepEqual(hold(9, HOLD_MS), { type: 'act', key: 'k' });
  assert.equal(hold(11, HOLD_MS), undefined);
  assert.equal(hold(0, 499), undefined);
  assert.equal(hold(0, HOLD_MS, true), undefined, 'a second pointer cancels');
});

test('the pointer-up ending a hold is not a tap, and the hold acts once', () => {
  const g = new ItemGesture();
  g.down(1, 0, 0, 0, 'k');
  assert.ok(g.hold(500));
  assert.equal(g.hold(600), undefined);
  assert.deepEqual(g.up(1, 0, 0, 700, undefined), []);
});

test('tap on empty plan clears; a pan is no tap', () => {
  const g = new ItemGesture();
  g.down(1, 0, 0, 0);
  assert.deepEqual(g.up(1, 0, 0, 50), [{ type: 'clear' }]);
  g.down(1, 0, 0, 100);
  g.move(1, 20, 0);
  assert.deepEqual(g.up(1, 20, 0, 150), []);
});

const tap = (g: ItemGesture, t: number, selected?: string, x = 0) => {
  g.down(1, x, 0, t, 'k');
  return g.up(1, x, 0, t + 40, selected);
};

test('double tap on an unselected item selects, then acts', () => {
  const g = new ItemGesture();
  assert.deepEqual(tap(g, 0, undefined), [{ type: 'select', key: 'k' }]);
  assert.deepEqual(tap(g, 200, 'k'), [{ type: 'act', key: 'k' }]);
});

test('double tap on the selected item acts and leaves the selection; a lone re-tap clears after 350 ms', () => {
  const g = new ItemGesture();
  assert.deepEqual(tap(g, 0, 'k'), [{ type: 'clear-later', ms: 350 }]);
  assert.deepEqual(tap(g, 200, 'k'), [{ type: 'act', key: 'k' }]);
  const h = new ItemGesture();
  assert.deepEqual(tap(h, 0, 'k'), [{ type: 'clear-later', ms: 350 }]);
  assert.deepEqual(tap(h, 400, 'k'), [{ type: 'clear-later', ms: 350 }], 'a second tap after 350 ms is a new first tap');
});

test('two taps 31 px apart are no double tap', () => {
  const g = new ItemGesture();
  tap(g, 0, undefined);
  assert.deepEqual(tap(g, 100, 'k', 31), [{ type: 'clear-later', ms: 350 }]);
});
