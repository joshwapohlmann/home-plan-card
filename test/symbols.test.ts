import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ICONS, legend } from '../src/symbols.ts';
import { VIEWS, VIEW_KINDS, type ViewName } from '../src/views.ts';

test('every device kind a view shows has a legend entry in that view', () => {
  for (const { name } of VIEWS) {
    const kinds = new Set(legend(name, false).flatMap((i) => ('kind' in i && i.type !== 'opening' ? [i.kind] : i.type === 'camera' ? ['camera'] : [])));
    for (const k of VIEW_KINDS[name]) assert.ok(kinds.has(k), `${name}: ${k}`);
  }
});

test('every view lists its underlay, the presence frame and leaders', () => {
  const underlay = { light: 'glow', heating: 'scale', security: 'tint', energy: 'glow' } as const;
  for (const { name } of VIEWS) {
    const types = legend(name, false).map((i) => i.type);
    assert.ok(types.includes(underlay[name]), name);
    assert.ok(types.includes('presence') && types.includes('leader'), name);
  }
});

test('security lists closed, open and unknown openings in their colours; heating shows open ones', () => {
  const states = (v: ViewName, coded = false) => legend(v, coded).flatMap((i) => (i.type === 'opening' ? [`${i.kind} ${i.state}${i.coded ? ' coded' : ''}`] : []));
  assert.deepEqual(states('security'), ['door closed coded', 'door open coded', 'window closed coded', 'window open coded', 'door unknown coded']);
  assert.deepEqual(states('security', true), ['door closed coded', 'door open coded', 'window closed coded', 'window open coded', 'door unknown coded']);
  assert.deepEqual(states('heating'), ['door open', 'door closed']);
  // With the option on, every view lists the colours, as it draws them.
  const coded = ['door closed coded', 'door open coded', 'window closed coded', 'window open coded', 'door unknown coded'];
  assert.deepEqual(states('heating', true), coded);
  assert.deepEqual(states('light', true), coded);
});

test('every icon in the legend comes from the icon table', () => {
  for (const { name } of VIEWS) for (const i of legend(name, false)) if (i.type === 'icon' || i.type === 'chip') assert.ok(ICONS[i.kind], i.kind);
});

test('every view lists the radiator off, on and heating (dsn~heaters-on-walls~2)', () => {
  for (const { name } of VIEWS) {
    const states = legend(name, false).flatMap((i) => (i.type === 'heater' ? [i.state] : []));
    assert.deepEqual(states, ['off', 'warm', 'heating'], name);
  }
});
