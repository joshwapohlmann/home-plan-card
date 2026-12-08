import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maxZoom } from '../src/view.ts';

// dsn~gestures-pointer-events~3: 4 bytes per pixel, 256 MB budget (256e6 bytes), so the plan's layer
// W x H cm at s CSS px per cm and dpr device px per CSS px fits when 4 (s dpr)^2 W H <= 256e6,
// i.e. sMax = sqrt(64e6 / (W H)) / dpr. The cap relative to the fit is sMax / fitScale, at most 12, at least 1.
const near = (a: number, b: number, tol = 1e-3) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test('an invented plan, 900 x 1200 cm at dpr 2: sMax is about 7.7 times a 0.5 px/cm fit', () => {
  // W H = 1 080 000; 64e6 / 1 080 000 = 59.2593; sqrt = 7.6980; / 2 = 3.8490 px/cm.
  // Fit of 0.5 px/cm (a small card): 3.8490 / 0.5 = 7.6980 times the fit, below 12.
  near(maxZoom({ width: 900, height: 1200 }, 0.5, 2), 7.698, 5e-3);
});

test('demo plan, 1400 x 1100 cm at dpr 2: sMax is about 3.2 px/cm', () => {
  // W H = 1 540 000; 64e6 / 1 540 000 = 41.558; sqrt = 6.4466; / 2 = 3.2233 px/cm.
  // Fit of 0.55 px/cm: 3.2233 / 0.55 = 5.861 times the fit.
  near(maxZoom({ width: 1400, height: 1100 }, 0.55, 2), 3.2233 / 0.55, 5e-3);
});

test('a cap above 12 times the fit leaves 12', () => {
  // Demo at dpr 2 with a fit of 0.2 px/cm: 3.2233 / 0.2 = 16.1 > 12.
  assert.equal(maxZoom({ width: 1400, height: 1100 }, 0.2, 2), 12);
});

test('the cap never goes below the fit', () => {
  // Demo at dpr 2 with a fit of 4 px/cm: 3.2233 / 4 = 0.81 < 1, so 1.
  assert.equal(maxZoom({ width: 1400, height: 1100 }, 4, 2), 1);
});
