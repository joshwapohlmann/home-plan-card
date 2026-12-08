import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialPlacement, pictureCorners, pictureKey, scaleByLine, transformAbout } from '../src/editor/backdrop.ts';
import type { Backdrop, Plan } from '../src/plan.ts';

const size = { width: 1000, height: 500 };
const close = (a: readonly number[], b: readonly number[], eps = 1e-9) => a.every((v, i) => Math.abs(v - b[i]!) <= eps);

test('placement maps picture pixels to plan cm: corner, scale, then a clockwise turn about the corner', () => {
  const b: Backdrop = { at: [100, 50], cmPerPx: 2, rotation: 90, opacity: 0.5 };
  // Oracle by hand: pixel (1000, 0) is 2000 cm along x before the turn; a 90 degree clockwise turn (y down) puts it at +y.
  const c = pictureCorners(b, size);
  assert.deepEqual(c[0], [100, 50]);
  assert.ok(close(c[1]!, [100, 2050]));
  assert.ok(close(c[3]!, [-900, 50]));
});

test('a new picture fits 90 % of the extent, centred, upright, half transparent', () => {
  const b = initialPlacement(size, { x0: 0, y0: 0, x1: 1000, y1: 800 });
  assert.equal(b.cmPerPx, 0.9);
  assert.deepEqual(b.at, [50, 175]);
  assert.deepEqual([b.rotation, b.opacity], [0, 0.5]);
});

test('turning and sizing keep the picture centre in place', () => {
  const b: Backdrop = { at: [0, 0], cmPerPx: 1, rotation: 0, opacity: 1 };
  const centre = (x: Backdrop) => { const c = pictureCorners(x, size); return [(c[0]![0] + c[2]![0]) / 2, (c[0]![1] + c[2]![1]) / 2]; };
  const t = transformAbout(b, size, 90);
  assert.equal(t.rotation, 90);
  assert.ok(close(centre(t), [500, 250]));
  const s = transformAbout(b, size, -15, 2);
  assert.deepEqual([s.rotation, s.cmPerPx], [345, 2]);
  assert.ok(close(centre(s), [500, 250]));
});

test('scale tool without rooms: only the backdrop scales, about its corner, so the line gets the length', () => {
  const plan: Plan = { rooms: [], backdrop: { at: [10, 20], cmPerPx: 1, rotation: 0, opacity: 0.5 } };
  // A line over 250 px of the picture typed as 5 m: cm per pixel becomes 2.
  const r = scaleByLine(plan, [10, 20], [260, 20], 500)!;
  assert.equal(r.plan.backdrop!.cmPerPx, 2);
  assert.deepEqual(r.plan.backdrop!.at, [10, 20]);
  assert.deepEqual([r.a, r.b], [[10, 20], [510, 20]]);
  assert.equal(scaleByLine({ rooms: [] }, [0, 0], [1, 0], 100), undefined);
});

test('scale tool with rooms: a room 500 cm wide measured by a line typed 4.00 m becomes 400 cm', () => {
  // Oracle by hand: a room drawn 500 cm wide measured as 400 cm shrinks the plan by 400 / 500, so its
  // far corner moves from 500 to 400; the backdrop's 1 cm per pixel follows to 0.8, and its origin
  // (-60, -60) to (-60 * 0.8, -60 * 0.8) = (-48, -48).
  const plan: Plan = { rooms: [{ id: 'w', name: 'W', polygon: [[0, 0], [500, 0], [500, 300], [0, 300]] }], backdrop: { at: [-60, -60], cmPerPx: 1, rotation: 0, opacity: 0.5 } };
  const r = scaleByLine(plan, [0, 0], [500, 0], 400)!;
  assert.deepEqual(r.plan.rooms[0]!.polygon[1], [400, 0]);
  assert.equal(r.plan.backdrop!.cmPerPx, 0.8);
  assert.ok(close(r.plan.backdrop!.at, [-48, -48]));
});

test('the picture key is the dashboard view path', () => {
  assert.equal(pictureKey('/editor-test/t/'), 'backdrop:/editor-test/t');
});
