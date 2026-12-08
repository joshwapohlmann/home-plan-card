/**
 * 2D affine transforms and the plan's fit to the card.
 * A matrix [a, b, c, d, e, f] maps (x, y) to (a x + c y + e, b x + d y + f), as CSS matrix() does.
 */
import type { Point } from './geometry.ts';

export type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];
export type Turn = 0 | 90 | 180 | 270;
export const TURNS: readonly Turn[] = [0, 90, 180, 270];

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface Size {
  width: number;
  height: number;
}

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** m·n: applies n first, then m. */
export function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export const compose = (...ms: Matrix[]): Matrix => ms.reduce(multiply, IDENTITY);
export const translate = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];
export const scale = (s: number): Matrix => [s, 0, 0, s, 0, 0];

/** Rotation by degrees, clockwise on screen (y down). Quarter turns are exact. */
export function rotate(deg: number): Matrix {
  const q = (((deg % 360) + 360) % 360) / 90;
  const exact: Record<number, [number, number]> = { 0: [1, 0], 1: [0, 1], 2: [-1, 0], 3: [0, -1] };
  const [cos, sin] = exact[q] ?? [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
  return [cos, sin, -sin, cos, 0, 0];
}

export function apply(m: Matrix, [x, y]: Point): Point {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function invert(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2];
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

/** m applied around point p instead of the origin. */
export const around = ([x, y]: Point, m: Matrix): Matrix => compose(translate(x, y), m, translate(-x, -y));

/** Uniform scale of a similarity transform. */
export const scaleOf = (m: Matrix): number => Math.hypot(m[0], m[1]);
/** Rotation of a similarity transform in degrees, clockwise on screen. */
export const angleOf = (m: Matrix): number => (Math.atan2(m[1], m[0]) * 180) / Math.PI;

/** Largest scale at which the bounds, turned by `turn`, fit into the view with `padding` on every side. */
export function fitScale(b: Bounds, view: Size, turn: Turn, padding: number): number {
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const [pw, ph] = turn % 180 === 0 ? [w, h] : [h, w];
  // A side of zero length sets no limit; with both zero (an empty plan) the scale is 1.
  const s = Math.min(pw > 0 ? (view.width - 2 * padding) / pw : Infinity, ph > 0 ? (view.height - 2 * padding) / ph : Infinity);
  return Number.isFinite(s) ? Math.max(0, s) : 1;
}

/**
 * The quarter turn that draws the plan largest; among equally large turns the preferred one,
 * else the first of 0, 90, 180, 270. [impl->dsn~orientation-best-fit~1]
 */
export function bestTurn(b: Bounds, view: Size, padding: number, preferred?: Turn): Turn {
  const scales = TURNS.map((t) => fitScale(b, view, t, padding));
  const best = Math.max(...scales);
  const tied = TURNS.filter((_, i) => scales[i]! >= best * (1 - 1e-9));
  return preferred !== undefined && tied.includes(preferred) ? preferred : tied[0]!;
}

/** Plan-to-view transform: the bounds turned, scaled to fit and centred in the view. */
export function fitMatrix(b: Bounds, view: Size, turn: Turn, padding: number): Matrix {
  return compose(
    translate(view.width / 2, view.height / 2),
    rotate(turn),
    scale(fitScale(b, view, turn, padding)),
    translate(-(b.x0 + b.x1) / 2, -(b.y0 + b.y1) / 2),
  );
}

/**
 * Screen-space change for a two-finger gesture: the midpoint moves from `from` to `to`, the
 * fingers' distance grows by `factor` and their direction turns by `degrees`.
 */
export const gestureDelta = (from: Point, to: Point, factor: number, degrees: number): Matrix =>
  compose(translate(to[0], to[1]), rotate(degrees), scale(factor), translate(-from[0], -from[1]));
