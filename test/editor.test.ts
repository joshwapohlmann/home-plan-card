import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heatersByRoom, isEmptyPlan, planSummary } from '../src/editor/editor-element.ts';
import type { Plan } from '../src/plan.ts';
import { demoPlan } from '../demo/home.ts';

test('summary of the demo plan: counts from its own arrays, no problems', () => {
  const plan = demoPlan();
  assert.deepEqual(planSummary(plan), { rooms: plan.rooms.length, devices: plan.devices!.length, openings: plan.openings!.length, heaters: plan.heaters?.length ?? 0, problems: [] });
});

test('an empty plan has no problems and opens into drawing', () => {
  // Source: validatePlan accepts a plan without rooms, which the editor starts from (dsn~editor-visual-editor~1).
  const s = planSummary({ rooms: [] });
  assert.deepEqual([s.rooms, s.devices, s.openings], [0, 0, 0]);
  assert.deepEqual(s.problems, []);
  assert.equal(isEmptyPlan({ rooms: [] }), true);
  assert.equal(isEmptyPlan(undefined), true);
  assert.equal(isEmptyPlan(demoPlan()), false);
});

test('heaters are listed under the room they stand in, rooms in plan order', () => {
  // Expected groups written out by hand from the plan below (dsn~heaters-on-walls~2: each heater names its room).
  const plan: Plan = {
    rooms: [
      { id: 'a', name: 'Living', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] },
      { id: 'b', name: 'Bath', polygon: [[400, 0], [600, 0], [600, 300], [400, 300]] },
    ],
    heaters: [
      { at: [500, 0], width: 80, room: 'b' },
      { at: [200, 300], width: 100, room: 'a', entity: 'climate.living' },
      { at: [0, 150], width: 60, room: 'a' },
    ],
  };
  assert.deepEqual(heatersByRoom(plan), [
    { room: 'a', name: 'Living', heaters: [{ width: 100, entity: 'climate.living' }, { width: 60 }] },
    { room: 'b', name: 'Bath', heaters: [{ width: 80 }] },
  ]);
  assert.equal(planSummary(plan).heaters, 3);
  assert.deepEqual(heatersByRoom({ rooms: [] }), []);
});
