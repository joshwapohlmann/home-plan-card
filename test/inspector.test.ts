import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brightnessCall, colourCall, historyKind, historyPolyline, historyRequest, inspectorControls, inspectorRows, mainEntity, modeCall, parseHistory, relativeTime, targetCall } from '../src/inspector.ts';
import type { States } from '../src/views.ts';

// Service names and data keys: Home Assistant service documentation (light.turn_on brightness_pct,
// rgb_color; climate.set_temperature temperature; climate.set_hvac_mode hvac_mode). Brightness is
// 0..255 in light attributes, percent in brightness_pct. Colour modes: dsn~inspector~1.
const s = (state: string, attributes: Record<string, unknown> = {}) => ({ state, attributes });
const states: States = {
  'light.a': s('on', { brightness: 128, rgb_color: [255, 0, 0], supported_color_modes: ['xy'] }),
  'light.w': s('on', { brightness: 255, supported_color_modes: ['brightness'] }),
  'climate.a': s('heat', { current_temperature: 19.5, temperature: 21, hvac_action: 'heating', hvac_modes: ['off', 'heat'], target_temp_step: 1 }),
  'sensor.t': s('21.5', { unit_of_measurement: '°C', device_class: 'temperature' }),
  'switch.p': s('on'),
  'sensor.p_w': s('42', { unit_of_measurement: 'W', device_class: 'power' }),
  'binary_sensor.door': s('on', { device_class: 'door' }),
};

test('rows: light, climate, temperature sensor, plug with power, door contact', () => {
  assert.deepEqual(inspectorRows(['light.a'], states), [{ label: 'Brightness', value: '50 %' }, { label: 'Colour', value: 'rgb(255, 0, 0)' }]);
  assert.deepEqual(inspectorRows(['climate.a'], states), [
    { label: 'Current temperature', value: '19.5°' },
    { label: 'Target temperature', value: '21°' },
    { label: 'Mode', value: 'heat' },
    { label: 'Action', value: 'heating' },
  ]);
  assert.deepEqual(inspectorRows(['sensor.t'], states), [{ label: 'Temperature', value: '21.5 °C' }]);
  assert.deepEqual(inspectorRows(['switch.p', 'sensor.p_w'], states), [{ label: 'Power', value: '42 W' }]);
  assert.deepEqual(inspectorRows(['binary_sensor.door'], states), [{ label: 'Contact', value: 'open' }]);
});

test('main value entity is the first numeric one', () => {
  assert.equal(mainEntity(['switch.p', 'sensor.p_w'], states), 'sensor.p_w');
  assert.equal(mainEntity(['light.a'], states), 'light.a', 'an on/off state is drawn as a step line');
  assert.equal(mainEntity(['climate.a'], states), 'climate.a');
  assert.equal(mainEntity(['camera.a'], { 'camera.a': s('idle') }), undefined);
  assert.equal(historyKind('binary_sensor.door', states['binary_sensor.door']), 'step');
  assert.equal(historyKind('cover.a', s('open')), 'step');
});

test('controls: colour only for hs, rgb, rgbw, rgbww or xy; thermostat step defaults to 0.5', () => {
  assert.equal(inspectorControls('light.a', states['light.a']).light?.colour, '#ff0000');
  assert.equal(inspectorControls('light.w', states['light.w']).light?.colour, undefined);
  assert.equal(inspectorControls('light.w', states['light.w']).light?.brightness, 100);
  assert.deepEqual(inspectorControls('climate.a', states['climate.a']).climate, { target: 21, step: 1, modes: ['off', 'heat'], mode: 'heat' });
  assert.equal(inspectorControls('climate.a', s('heat', { temperature: 20 })).climate?.step, 0.5);
  assert.deepEqual(inspectorControls('sensor.t', states['sensor.t']), {});
});

test('service calls', () => {
  assert.deepEqual(brightnessCall('light.a', 40.4), { domain: 'light', service: 'turn_on', data: { entity_id: 'light.a', brightness_pct: 40 } });
  assert.deepEqual(colourCall('light.a', '#00ff80'), { domain: 'light', service: 'turn_on', data: { entity_id: 'light.a', rgb_color: [0, 255, 128] } });
  assert.deepEqual(targetCall('climate.a', 21.5), { domain: 'climate', service: 'set_temperature', data: { entity_id: 'climate.a', temperature: 21.5 } });
  assert.deepEqual(modeCall('climate.a', 'off'), { domain: 'climate', service: 'set_hvac_mode', data: { entity_id: 'climate.a', hvac_mode: 'off' } });
});

test('history request, parsing and polyline', () => {
  const now = Date.parse('2026-01-02T00:00:00Z');
  const r = historyRequest('sensor.t', now);
  assert.equal(r.start_time, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(r.entity_ids, ['sensor.t']);
  const samples = parseHistory({ 'sensor.t': [{ s: '10', lu: now / 1000 - 86400 }, { s: 'unavailable', lu: now / 1000 - 50000 }, { s: '20', lu: now / 1000 - 43200 }] }, 'sensor.t');
  assert.deepEqual(samples.map((x) => x[1]), [10, 20]);
  assert.deepEqual(historyPolyline(samples, now, 100, 50), { points: '0.0,50.0 50.0,0.0 100,0.0', min: 10, max: 20 });
  assert.equal(historyPolyline([], now, 100, 50), null);
  assert.equal(parseHistory([[{ state: '3', last_changed: '2026-01-01T12:00:00Z' }]], 'x').length, 1);
});

test('relative time', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  assert.equal(relativeTime('2026-01-01T11:57:00Z', now), '3 min ago');
  assert.equal(relativeTime('2026-01-01T09:00:00Z', now), '3 h ago');
  assert.equal(relativeTime(undefined, now), undefined);
});

// Fixtures are shapes this card accepts; Home Assistant's websocket history response is unverified
// against a running instance (minimal_response items: s state, a attributes, lu epoch seconds).
test('climate history asks for attributes and reads current_temperature', () => {
  const now = Date.parse('2026-01-02T00:00:00Z');
  assert.equal('no_attributes' in historyRequest('climate.a', now, 'climate'), false);
  assert.equal(historyRequest('sensor.t', now, 'number').no_attributes, true);
  const modern = { 'climate.a': [{ s: 'heat', a: { current_temperature: 19.5 }, lu: now / 1000 - 7200 }, { s: 'heat', a: { current_temperature: 20 }, lu: now / 1000 - 3600 }, { s: 'unavailable', lu: now / 1000 - 60 }] };
  assert.deepEqual(parseHistory(modern, 'climate.a', 'climate').map((x) => x[1]), [19.5, 20]);
  const legacy = [[{ state: 'heat', attributes: { current_temperature: 18 }, last_changed: '2026-01-01T12:00:00Z' }]];
  assert.deepEqual(parseHistory(legacy, 'climate.a', 'climate'), [[Date.parse('2026-01-01T12:00:00Z'), 18]]);
});

test('on/off history maps to 1 and 0 and draws a step line', () => {
  const now = Date.parse('2026-01-02T00:00:00Z');
  const modern = { 'light.a': [{ s: 'off', lu: now / 1000 - 86400 }, { s: 'on', lu: now / 1000 - 43200 }, { s: 'unavailable', lu: now / 1000 - 40000 }, { s: 'off', lu: now / 1000 - 21600 }] };
  const samples = parseHistory(modern, 'light.a', 'step');
  assert.deepEqual(samples.map((x) => x[1]), [0, 1, 0]);
  assert.deepEqual(historyPolyline(samples, now, 100, 50, true)?.points, '0.0,50.0 50.0,50.0 50.0,0.0 75.0,0.0 75.0,50.0 100,50.0');
  const legacy = [[{ state: 'open', last_changed: '2026-01-01T12:00:00Z' }, { state: 'closed', last_changed: '2026-01-01T18:00:00Z' }]];
  assert.deepEqual(parseHistory(legacy, 'cover.a', 'step').map((x) => x[1]), [1, 0]);
});
