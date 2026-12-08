import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fade, heatColour, heatGeometry, heatPixels, sensorDistance, solveHeat } from '../src/heat.ts';
import type { Plan } from '../src/plan.ts';

/**
 * Rooms A (0..300) and B (300..600), 200 deep, door 0 between them; room C (600..900) behind
 * door 1; window 2 on A's left wall; balcony left of A.
 */
const plan: Plan = {
  rooms: [
    { id: 'a', name: 'A', polygon: [[100, 0], [400, 0], [400, 200], [100, 200]] },
    { id: 'b', name: 'B', polygon: [[400, 0], [700, 0], [700, 200], [400, 200]] },
    { id: 'c', name: 'C', polygon: [[700, 0], [1000, 0], [1000, 200], [700, 200]] },
  ],
  outdoor: [{ id: 'out', name: 'Out', polygon: [[0, 0], [100, 0], [100, 200], [0, 200]] }],
  openings: [
    { kind: 'door', at: [400, 100], width: 80 },
    { kind: 'door', at: [700, 100], width: 80 },
    { kind: 'window', at: [100, 100], width: 100 },
  ],
};
const g = heatGeometry(plan, 10);
const A = { at: [200, 100] as [number, number], value: 18 };
const B = { at: [600, 100] as [number, number], value: 24 };
/** Values of the cells whose centres lie in x range [x0, x1). */
const cells = (v: Float32Array, x0: number, x1: number) => {
  const out: number[] = [];
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      const x = g.x0 + (c + 0.5) * g.cell;
      if (x >= x0 && x < x1) out.push(v[r * g.cols + c]!);
    }
  }
  return out;
};
const open = (...ks: number[]) => (k: number) => ks.includes(k);

test('grid: 10 cm cells over the bounds, cells outside rooms marked -1', () => {
  assert.deepEqual([g.cols, g.rows, g.x0, g.y0], [100, 20, 0, 0]);
  assert.equal(g.room[5], -1, 'cell centre (55, 5) lies on the balcony');
  assert.equal(g.room[15], 0, 'cell centre (155, 5) lies in A');
});

test('closed door: each room keeps its own sensor value', () => {
  const v = solveHeat(g, { sensors: [A, B], open: open() });
  for (const t of cells(v, 100, 400)) assert.ok(Math.abs(t - 18) < 1e-3, `A ${t}`);
  for (const t of cells(v, 400, 700)) assert.ok(Math.abs(t - 24) < 1e-3, `B ${t}`);
});

test('open door: the rooms blend; cells at the door lie strictly between the sensors', () => {
  const v = solveHeat(g, { sensors: [A, B], open: open(0) });
  const nearDoor = [v[10 * g.cols + 39]!, v[10 * g.cols + 40]!]; // centres (395, 105) and (405, 105)
  for (const t of nearDoor) assert.ok(t > 18.5 && t < 23.5, `door cell ${t}`);
  assert.ok(nearDoor[0]! < nearDoor[1]!, 'warmer on B side');
  const meanA = cells(v, 100, 400).reduce((a, b) => a + b) / 30 / 20;
  assert.ok(meanA > 18.2, `A warmed by B: mean ${meanA}`);
});

test('a room no sensor reaches stays uncoloured; opening its door colours it', () => {
  const closed = solveHeat(g, { sensors: [A, B], open: open(0) });
  assert.ok(cells(closed, 700, 1000).every(Number.isNaN), 'C behind a closed door');
  assert.ok(cells(closed, 0, 100).every(Number.isNaN), 'balcony is not part of the field');
  const opened = solveHeat(g, { sensors: [A, B], open: open(0, 1) });
  // C has no sensor and only B as neighbour: it settles at B's side of the field.
  assert.ok(cells(opened, 700, 1000).every((t) => !Number.isNaN(t) && t > 23), 'C reached through door 1');
});

test('maximum principle: every value lies between the lowest and highest source', () => {
  const v = solveHeat(g, { sensors: [A, B], open: open(0, 1, 2), outdoor: 5 });
  const vals = [...v].filter((t) => !Number.isNaN(t));
  assert.ok(vals.length > 0);
  assert.ok(Math.min(...vals) >= 5 - 1e-3 && Math.max(...vals) <= 24 + 1e-3, `${Math.min(...vals)}..${Math.max(...vals)}`);
});

test('open window pulls its cells toward the outdoor value; closed or without outdoor value it does not', () => {
  const sensors = [{ at: [300, 100] as [number, number], value: 20 }];
  const windowCell = 10 * g.cols + 10; // centre (105, 105), next to the window
  const pulled = solveHeat(g, { sensors, open: open(2), outdoor: 5 });
  assert.ok(pulled[windowCell]! < 15 && pulled[windowCell]! >= 5, `window cell ${pulled[windowCell]}`);
  const closed = solveHeat(g, { sensors, open: open(), outdoor: 5 });
  assert.ok(Math.abs(closed[windowCell]! - 20) < 1e-3);
  const noOutdoor = solveHeat(g, { sensors, open: open(2) });
  assert.ok(Math.abs(noOutdoor[windowCell]! - 20) < 1e-3);
});

test('colour scale: blue at 16 °C, green at 21 °C, red at 26 °C, clamped', () => {
  assert.deepEqual(heatColour(16), [33, 102, 255]);
  assert.deepEqual(heatColour(21), [30, 190, 90]);
  assert.deepEqual(heatColour(26), [230, 40, 40]);
  assert.deepEqual(heatColour(10), heatColour(16));
  assert.deepEqual(heatColour(30), heatColour(26));
});

test('fade: full up to 2 m, linear to a quarter at 8 m, a quarter beyond', () => {
  assert.deepEqual([0, 200, 500, 800, 1500].map(fade), [1, 1, 0.625, 0.25, 0.25]);
});

test('walking distance to the nearest sensor: 0 at the sensor, 800 cm eight metres along through open doors', () => {
  // Sensor in the cell centred (105, 105); row 10 (y 100..110) passes both door gaps (y 60..140).
  const src = { sensors: [{ at: [105, 105] as [number, number], value: 20 }], open: open(0, 1) };
  const d = sensorDistance(g, src);
  const at = (x: number) => d[10 * g.cols + Math.floor(x / 10)]!;
  assert.deepEqual([at(105), at(305), at(605), at(905)], [0, 200, 500, 800]);
  const px = heatPixels(solveHeat(g, src), 200, d);
  const alpha = (x: number) => px[(10 * g.cols + Math.floor(x / 10)) * 4 + 3];
  assert.deepEqual([alpha(105), alpha(305), alpha(605), alpha(905)], [200, 200, 125, 50], 'full, full, 0.625, a quarter');
});

test('walking distance: a closed door still blocks, cells behind it have none and stay uncoloured', () => {
  const src = { sensors: [{ at: [105, 105] as [number, number], value: 20 }], open: open(0) };
  const d = sensorDistance(g, src);
  assert.ok(cells(d, 700, 1000).every((t) => t === Infinity));
  const px = heatPixels(solveHeat(g, src), 200, d);
  assert.equal(px[(10 * g.cols + 85) * 4 + 3], 0, 'C transparent');
});
