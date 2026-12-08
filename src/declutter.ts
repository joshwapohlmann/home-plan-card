/**
 * Keeps device markers clear of the drawing on screen: each box keeps GAP px from every wall as
 * drawn, every door and window with its swing, every room name and every other marker. A marker
 * stays where it is when that spot is free; otherwise it takes the nearest free spot whose centre
 * lies in its own room or outdoor area, searched outward in steps of half its size up to the
 * room's extent and at most MAX_RINGS steps; when its room has none, the free spot outside the
 * plan's outline nearest its device point by straight-line distance whose whole box lies in the
 * visible part of the plan, clear of the controls drawn over it; with none either, the spot in its
 * room that overlaps least. A box without a positive size (not laid out yet) stays where it is.
 * [impl->dsn~markers-clear~3]
 */
import type { Point } from './geometry.ts';

/** Screen box: centre and size in px. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * A marker's box, whether a screen point lies in its own room or outdoor area, that room's extent
 * in px, and its screen bounding box, outside which `home` is false.
 */
export interface Movable extends Box {
  home?: (x: number, y: number) => boolean;
  extent?: number;
  area?: Box;
  /** The device's screen point, from which the outside spot's distance counts; the box centre when absent. */
  at?: Point;
}

/** A wall as drawn: a segment in screen px and half its stroke width. */
export interface Wall {
  from: Point;
  to: Point;
  half: number;
}

export interface Options {
  walls?: readonly Wall[];
  /** True for a screen point inside the plan's outline (any room or outdoor area). */
  inPlan?: (x: number, y: number) => boolean;
  /** How far, in px, the search for a spot outside the outline reaches. */
  reach?: number;
  /** Screen box of the part of the card that shows the plan; a spot outside the outline must lie wholly in it. */
  visible?: Box;
  /** Controls drawn over the plan (tabs, legend, bar row, inspector); a spot outside the outline must not meet one. */
  covers?: readonly Box[];
}

/** Free space kept between boxes, in px. */
const GAP = 2;
/** Search extent in px when a marker's room has none given. */
const DEFAULT_EXTENT = 400;
/**
 * Most rings one search walks, whatever the extent and the marker's size: ring r holds 8r spots,
 * so a search tests at most 4 * 64 * 65 = 16 640 spots, and a step of 12 px (a 24 px icon) reaches 768 px.
 */
const MAX_RINGS = 64;

/** Distance from a point to a segment. */
function pointSegment(px: number, py: number, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / len2));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}

/** Whether segments p1p2 and q1q2 cross. */
function crosses(p1: Point, p2: Point, q1: Point, q2: Point): boolean {
  const o = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return o(p1, p2, q1) * o(p1, p2, q2) < 0 && o(q1, q2, p1) * o(q1, q2, p2) < 0;
}

/** Distance between a box and a segment: 0 when they touch or cross. */
function boxSegment(b: Box, a: Point, c: Point): number {
  const [x0, x1, y0, y1] = [b.x - b.w / 2, b.x + b.w / 2, b.y - b.h / 2, b.y + b.h / 2];
  const inBox = (p: Point) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
  if (inBox(a) || inBox(c)) return 0;
  const corners: Point[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  if (corners.some((k, i) => crosses(a, c, k, corners[(i + 1) % 4]!))) return 0;
  return Math.min(...corners.map((k) => pointSegment(k[0], k[1], a, c)), ...[a, c].map((e) => Math.hypot(Math.max(x0 - e[0], 0, e[0] - x1), Math.max(y0 - e[1], 0, e[1] - y1))));
}

/** Area in px² that box b shares with box a grown by GAP on every side. */
function overlap(b: Box, a: Box): number {
  const span = (c: number, size: number, d: number, other: number) => Math.max(0, Math.min(c + size / 2, d + other / 2 + GAP) - Math.max(c - size / 2, d - other / 2 - GAP));
  return span(b.x, b.w, a.x, a.w) * span(b.y, b.h, a.y, a.h);
}

/** Whether two boxes, less than GAP apart, overlap. */
function blocks(a: Box, b: Box): boolean {
  return Math.abs(a.x - b.x) < (a.w + b.w) / 2 + GAP && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + GAP;
}

/** Sorted rings by marker size, kept across passes; cleared when it holds more than RING_SIZES sizes. */
const RING_SIZES = 16;
const ringsBySize = new Map<string, Float64Array[]>();

/**
 * Ring r for half sizes sx, sy: the offsets whose larger index is r, nearest first, as x, y pairs.
 * A full set of 64 rings for one size is 16 640 pairs, 266 kB.
 */
function ringOf(r: number, sx: number, sy: number): Float64Array {
  const key = `${sx},${sy}`;
  let list = ringsBySize.get(key);
  if (!list) {
    if (ringsBySize.size >= RING_SIZES) ringsBySize.clear();
    list = [];
    ringsBySize.set(key, list);
  }
  if (!list[r]) {
    const ring: [number, number, number][] = [];
    for (let i = -r; i <= r; i++) {
      for (let j = -r; j <= r; j++) if (Math.max(Math.abs(i), Math.abs(j)) === r) ring.push([i * sx, j * sy, Math.hypot(i * sx, j * sy)]);
    }
    ring.sort((p, q) => p[2] - q[2]);
    const flat = new Float64Array(ring.length * 2);
    ring.forEach(([x, y], k) => ((flat[2 * k] = x), (flat[2 * k + 1] = y)));
    list[r] = flat;
  }
  return list[r]!;
}

/**
 * Offset in px for each movable box, in order. `fixed` boxes (names, doors, windows with their
 * swings) never move; each movable box is an obstacle to the ones after it.
 */
export function declutter(fixed: readonly Box[], movable: readonly Movable[], options: Options = {}): [number, number][] {
  const placed: Box[] = [...fixed];
  const walls = options.walls ?? [];
  // A wall whose bounding box lies further than half + GAP from a box cannot block it: the segment
  // lies inside its bounding box. Rejecting those first skips the exact test for most walls.
  const reach = walls.map((w) => {
    const pad = w.half + GAP;
    return [Math.min(w.from[0], w.to[0]) - pad, Math.max(w.from[0], w.to[0]) + pad, Math.min(w.from[1], w.to[1]) - pad, Math.max(w.from[1], w.to[1]) + pad] as const;
  });
  const near = (b: Box, i: number) => {
    const [x0, x1, y0, y1] = reach[i]!;
    return b.x + b.w / 2 > x0 && b.x - b.w / 2 < x1 && b.y + b.h / 2 > y0 && b.y - b.h / 2 < y1;
  };
  const free = (b: Box) => !placed.some((p) => blocks(b, p)) && !walls.some((w, i) => near(b, i) && boxSegment(b, w.from, w.to) < w.half + GAP);
  // How much a box overlaps the others, in px²: its area within GAP of each placed box, and for each
  // wall it comes nearer than half + GAP, that shortfall times the box's mean side.
  const clash = (b: Box) =>
    placed.reduce((sum, p) => sum + overlap(b, p), 0) +
    walls.reduce((sum, w, i) => sum + (near(b, i) ? Math.max(0, w.half + GAP - boxSegment(b, w.from, w.to)) * ((b.w + b.h) / 2) : 0), 0);
  return movable.map((m) => {
    let best: [number, number] = [0, 0];
    const [sx, sy] = [m.w / 2, m.h / 2];
    const step = Math.min(sx, sy);
    // A step of 0 or NaN never leaves the spot, and limit / 0 would make the ring count infinite.
    if (measured(m) && !free(m)) {
      // The room's screen box, grown by 1 px against rounding between screen and plan coordinates.
      const a = m.area && [m.area.x - m.area.w / 2 - 1, m.area.x + m.area.w / 2 + 1, m.area.y - m.area.h / 2 - 1, m.area.y + m.area.h / 2 + 1];
      const inArea = (x: number, y: number) => !a || (x >= a[0] && x <= a[1] && y >= a[2] && y <= a[3]);
      // Ring r's spots lie on the rectangle of half sizes r * sx, r * sy: once it encloses the
      // room's box, no spot of this ring or a later one lies in the room.
      const beyond = (r: number) => !!a && m.x - r * sx < a[0] && m.x + r * sx > a[1] && m.y - r * sy < a[2] && m.y + r * sy > a[3];
      const inHome = (o: [number, number]) => !m.home || (inArea(m.x + o[0], m.y + o[1]) && m.home(m.x + o[0], m.y + o[1]));
      const outside = (o: [number, number]) => !!options.inPlan && !options.inPlan(m.x + o[0], m.y + o[1]);
      const rings = (limit: number) => Math.min(MAX_RINGS, Math.ceil(limit / step));
      const search = (limit: number, accept: (o: [number, number]) => boolean, stop?: (r: number) => boolean): [number, number] | undefined => {
        for (let r = 1; r <= rings(limit); r++) {
          if (stop?.(r)) break;
          const ring = ringOf(r, sx, sy);
          for (let k = 0; k < ring.length; k += 2) {
            const o: [number, number] = [ring[k]!, ring[k + 1]!];
            if (accept(o) && free({ ...m, x: m.x + o[0], y: m.y + o[1] })) return o;
          }
        }
        return undefined;
      };
      const [ax, ay] = m.at ?? [m.x, m.y];
      const shown = (b: Box) => {
        const v = options.visible;
        const inside = !v || (b.x - b.w / 2 >= v.x - v.w / 2 && b.x + b.w / 2 <= v.x + v.w / 2 && b.y - b.h / 2 >= v.y - v.h / 2 && b.y + b.h / 2 <= v.y + v.h / 2);
        return inside && !(options.covers ?? []).some((c) => overlap(b, c) > 0);
      };
      // Outside the outline: of the free spots wholly shown, the one nearest the device point. A
      // spot of ring r lies at least r * step from the box centre, so once r * step less the
      // centre's distance from the device point exceeds the best distance no later ring can win.
      const nearestOutside = (): [number, number] | undefined => {
        let found: [number, number] | undefined;
        let bestDistance = Infinity;
        const lead = Math.hypot(m.x - ax, m.y - ay);
        const v = options.visible;
        for (let r = 1; r <= rings(options.reach ?? DEFAULT_EXTENT * 2); r++) {
          if (r * step - lead > bestDistance) break;
          // Once ring r's rectangle encloses the visible box, no spot's centre, let alone its box, is in it.
          if (v && m.x - r * sx < v.x - v.w / 2 && m.x + r * sx > v.x + v.w / 2 && m.y - r * sy < v.y - v.h / 2 && m.y + r * sy > v.y + v.h / 2) break;
          const ring = ringOf(r, sx, sy);
          for (let k = 0; k < ring.length; k += 2) {
            const o: [number, number] = [ring[k]!, ring[k + 1]!];
            const d = Math.hypot(m.x + o[0] - ax, m.y + o[1] - ay);
            if (d >= bestDistance) continue;
            const b = { ...m, x: m.x + o[0], y: m.y + o[1] };
            // Cheapest test first: the outline test runs the polygon test of every space.
            if (shown(b) && free(b) && outside(o)) [found, bestDistance] = [o, d];
          }
        }
        return found;
      };
      // No free spot anywhere: the spot in its room, its own first, then ring by ring, that overlaps least.
      const leastOverlap = (): [number, number] | undefined => {
        let found: [number, number] | undefined;
        let least = Infinity;
        const consider = (o: [number, number]) => {
          if (!m.home || !inHome(o)) return;
          const v = clash({ ...m, x: m.x + o[0], y: m.y + o[1] });
          if (v < least) [found, least] = [o, v];
        };
        consider([0, 0]);
        for (let r = 1; r <= rings(m.extent ?? DEFAULT_EXTENT) && !beyond(r); r++) {
          const ring = ringOf(r, sx, sy);
          for (let k = 0; k < ring.length; k += 2) consider([ring[k]!, ring[k + 1]!]);
        }
        return found;
      };
      best = (m.home ? search(m.extent ?? DEFAULT_EXTENT, inHome, beyond) : undefined) ?? (options.inPlan ? nearestOutside() : undefined) ?? leastOverlap() ?? [0, 0];
    }
    placed.push({ ...m, x: m.x + best[0], y: m.y + best[1] });
    return best;
  });
}

/** Displacement in px from a marker's device point beyond which the marker counts as moved. */
export const MOVED = 0.5;

/**
 * Leader of a moved marker [impl->dsn~markers-clear~3]: when the box's centre lies more than MOVED px
 * from the device's screen point, a segment from that point (the dot) to the nearest point of the
 * box, which is the point itself, a zero-length leader, while the box still covers it.
 */
export function leader(device: Point, box: Box): [Point, Point] | undefined {
  if (Math.hypot(box.x - device[0], box.y - device[1]) <= MOVED) return undefined;
  const clamp = (v: number, c: number, size: number) => Math.max(c - size / 2, Math.min(c + size / 2, v));
  return [device, [clamp(device[0], box.x, box.w), clamp(device[1], box.y, box.h)]];
}

/** Whether a box has a layout: a positive, finite width and height. */
export const measured = (b: Box): boolean => b.w > 0 && b.h > 0 && Number.isFinite(b.w) && Number.isFinite(b.h);

/** Reruns of the declutter pass, one per layout change of unmeasured markers, before it gives up. */
export const MEASURE_RERUNS = 4;

/**
 * Whether a declutter pass that saw `unmeasured` markers without a layout waits for their layout
 * and reruns, given the reruns already made for it.
 */
export const rerunOnLayout = (unmeasured: number, reruns: number): boolean => unmeasured > 0 && reruns < MEASURE_RERUNS;
