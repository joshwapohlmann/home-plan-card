import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardConfig } from '../src/config.ts';

const plan = { rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }] };

test('door and window states show in every view unless the card turns them off', () => {
  assert.equal(cardConfig({ type: 'custom:home-plan-card', plan }).openings_in_all_views, true, 'default');
  assert.equal(cardConfig({ type: 'custom:home-plan-card', plan, openings_in_all_views: true }).openings_in_all_views, true);
  assert.equal(cardConfig({ type: 'custom:home-plan-card', plan, openings_in_all_views: false }).openings_in_all_views, false);
});

test('an option that is not true or false is an error, and the plan is still validated', () => {
  assert.throws(() => cardConfig({ type: 'custom:home-plan-card', plan, openings_in_all_views: 'yes' }), /openings_in_all_views/);
  assert.throws(() => cardConfig({ type: 'custom:home-plan-card' }), /missing "plan"/);
  assert.throws(() => cardConfig({ type: 'custom:home-plan-card', plan: { rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [1, 1]] }] } }), /invalid plan/);
});
