/**
 * Web Worker that solves the heat field off the main thread: a solve takes up to about 300 ms on a
 * slow phone, which on the main thread freezes gestures and taps. Bundled into the card as text
 * and started from a Blob URL, so the card stays one file and makes no network request.
 * [impl->dsn~heat-solve-in-worker~1]
 */
import { heatGeometry, sensorDistance, solveHeat, type HeatGeometry } from './heat.ts';
import type { HeatRequest, HeatResult } from './heat-runner.ts';

let geometry: HeatGeometry | undefined;
let geometryKey = '';

self.onmessage = (e: MessageEvent<HeatRequest>) => {
  const r = e.data;
  if (!geometry || geometryKey !== r.planKey) {
    geometry = heatGeometry(r.plan, r.cell);
    geometryKey = r.planKey;
  }
  const src = { sensors: r.sensors, open: (k: number) => r.open[k] === 1, outdoor: r.outdoor };
  const values = solveHeat(geometry, src);
  const distance = sensorDistance(geometry, src);
  const { cols, rows, cell, x0, y0 } = geometry;
  const result: HeatResult = { id: r.id, grid: { cols, rows, cell, x0, y0 }, values, distance };
  (self as unknown as Worker).postMessage(result, [values.buffer, distance.buffer]);
};
