/**
 * Snapping of drawn points to the corners and edges of the plan's spaces. A snapped coordinate is
 * copied from its target, never recomputed, so shared edges are bit-identical.
 * [impl->dsn~editor-drawing~2]
 */
import { distance, distanceToSegment, edges, type Point, type Segment } from '../geometry.ts';
import type { Plan } from '../plan.ts';

export interface SnapOptions {
  /** Snap distance in plan cm. */
  radius: number;
  /** Previous point of the shape being drawn; with it, the direction is locked to multiples of 90 degrees. */
  from?: Point;
  /** Set to false to switch the angle lock off. */
  angle?: boolean;
  /** Space being edited, and optionally the vertex being dragged; the vertex and its two edges are no targets. */
  ignore?: { space?: string; vertex?: number };
  /** Vertices placed so far of the polygon being drawn: snap targets like other vertices. */
  draft?: readonly Point[];
}

export interface Snap {
  point: Point;
  /** 'close': the corner where the axis line through `from` meets the perpendicular axis line through the draft's first vertex. */
  kind: 'vertex' | 'edge' | 'angle' | 'close' | 'none';
  /** The space the point snapped to, with the vertex or edge index, or the draft vertex index. */
  target?: { space?: string; vertex?: number; edge?: number; draft?: number };
}

function targets(plan: Plan, ignore: SnapOptions['ignore']) {
  const vertices: { p: Point; space: string; vertex: number }[] = [];
  const segments: { s: Segment; space: string; edge: number }[] = [];
  for (const space of [...plan.rooms, ...(plan.outdoor ?? [])]) {
    const own = ignore?.space === space.id;
    if (own && ignore?.vertex === undefined) continue;
    const n = space.polygon.length;
    space.polygon.forEach((p, vertex) => {
      if (!(own && vertex === ignore!.vertex)) vertices.push({ p, space: space.id, vertex });
    });
    edges(space.polygon).forEach((s, edge) => {
      if (!(own && (edge === ignore!.vertex || (edge + 1) % n === ignore!.vertex))) segments.push({ s, space: space.id, edge });
    });
  }
  return { vertices, segments };
}

/** Point on the segment nearest to p; the coordinate of an axis-aligned segment is copied from its end. */
function projection(p: Point, s: Segment): Point {
  if (s.from[0] === s.to[0]) return [s.from[0], Math.min(Math.max(p[1], Math.min(s.from[1], s.to[1])), Math.max(s.from[1], s.to[1]))];
  if (s.from[1] === s.to[1]) return [Math.min(Math.max(p[0], Math.min(s.from[0], s.to[0])), Math.max(s.from[0], s.to[0])), s.from[1]];
  const d = [s.to[0] - s.from[0], s.to[1] - s.from[1]] as const;
  const t = Math.min(Math.max(((p[0] - s.from[0]) * d[0] + (p[1] - s.from[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1]), 0), 1);
  return [s.from[0] + d[0] * t, s.from[1] + d[1] * t];
}

/** Where the horizontal (axis 1) or vertical (axis 0) line through `through` meets the segment; copies coordinates where it can. */
function axisCrossing(through: Point, axis: 0 | 1, s: Segment): Point | undefined {
  const fixed = through[axis === 1 ? 1 : 0]; // the coordinate the line holds
  const k = axis === 1 ? 1 : 0; // coordinate of the segment compared with it
  const [a, b] = [s.from, s.to];
  if (a[k] === b[k]) return undefined; // parallel to the line
  const t = (fixed - a[k]) / (b[k] - a[k]);
  if (t < 0 || t > 1) return undefined;
  const other = 1 - k;
  const free = a[other] === b[other] ? a[other] : a[other] + t * (b[other] - a[other]);
  return k === 1 ? [free, fixed] : [fixed, free];
}

/**
 * Priority: a corner within reach; else, with `from` and the angle lock, the point on the axis
 * line through `from` (where that line meets the nearest edge in reach, if any); else the
 * projection on the nearest edge; else the point itself.
 */
export function snapPoint(plan: Plan, p: Point, options: SnapOptions): Snap {
  const { radius, from, angle = true, ignore, draft } = options;
  const { vertices, segments } = targets(plan, ignore);

  let vertex: (typeof vertices)[number] | undefined;
  for (const v of vertices) if (distance(p, v.p) <= radius && (!vertex || distance(p, v.p) < distance(p, vertex.p))) vertex = v;
  let draftHit = -1;
  (draft ?? []).forEach((v, i) => {
    if (distance(p, v) <= radius && (draftHit < 0 || distance(p, v) < distance(p, draft![draftHit]!))) draftHit = i;
  });
  if (draftHit >= 0 && (!vertex || distance(p, draft![draftHit]!) < distance(p, vertex.p))) {
    return { point: draft![draftHit]!, kind: 'vertex', target: { draft: draftHit } };
  }
  if (vertex) return { point: vertex.p, kind: 'vertex', target: { space: vertex.space, vertex: vertex.vertex } };

  if (from && angle && draft && draft.length >= 2) {
    const d0 = draft[0]!;
    const corners: Point[] = [];
    if (Math.abs(p[1] - from[1]) <= radius && Math.abs(p[0] - d0[0]) <= radius) corners.push([d0[0], from[1]]);
    if (Math.abs(p[0] - from[0]) <= radius && Math.abs(p[1] - d0[1]) <= radius) corners.push([from[0], d0[1]]);
    const close = corners.filter((c) => c[0] !== from[0] || c[1] !== from[1]).sort((a, b) => distance(a, p) - distance(b, p))[0];
    if (close) return { point: close, kind: 'close' };
  }

  let edge: (typeof segments)[number] | undefined;
  for (const e of segments) if (distanceToSegment(p, e.s) <= radius && (!edge || distanceToSegment(p, e.s) < distanceToSegment(p, edge.s))) edge = e;

  if (from && angle) {
    const horizontal = Math.abs(p[0] - from[0]) >= Math.abs(p[1] - from[1]);
    const axis = horizontal ? 1 : 0;
    const locked: Point = horizontal ? [p[0], from[1]] : [from[0], p[1]];
    const crossing = edge && axisCrossing(from, axis, edge.s);
    if (crossing && distance(crossing, p) <= radius + distance(locked, p)) {
      return { point: crossing, kind: 'angle', target: { space: edge!.space, edge: edge!.edge } };
    }
    return { point: locked, kind: 'angle' };
  }

  if (edge) return { point: projection(p, edge.s), kind: 'edge', target: { space: edge.space, edge: edge.edge } };
  return { point: p, kind: 'none' };
}

/** Rectangle from corner a to corner b as 4 points; each side takes the coordinate of a neighbouring axis-aligned edge within `radius`. */
export function snapRectangle(plan: Plan, a: Point, b: Point, radius: number): Point[] {
  const all = [...plan.rooms, ...(plan.outdoor ?? [])].flatMap((s) => edges(s.polygon));
  const x = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const y = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  // axis 0: vertical edges give x coordinates; their span in y must come within radius of the rectangle.
  const take = (v: number, axis: 0 | 1, lo: number, hi: number): number => {
    const o = 1 - axis;
    let best = v;
    let bestD = radius;
    for (const e of all) {
      if (e.from[axis] !== e.to[axis]) continue;
      const [s0, s1] = [Math.min(e.from[o], e.to[o]), Math.max(e.from[o], e.to[o])];
      if (s1 < lo - radius || s0 > hi + radius) continue;
      const d = Math.abs(e.from[axis] - v);
      if (d <= bestD && (d < bestD || best === v)) (best = e.from[axis]), (bestD = d);
    }
    return best;
  };
  const sx = [take(x[0]!, 0, y[0]!, y[1]!), take(x[1]!, 0, y[0]!, y[1]!)];
  const sy = [take(y[0]!, 1, x[0]!, x[1]!), take(y[1]!, 1, x[0]!, x[1]!)];
  const [x0, x1] = sx[1]! > sx[0]! ? sx : x;
  const [y0, y1] = sy[1]! > sy[0]! ? sy : y;
  return [[x0!, y0!], [x1!, y0!], [x1!, y1!], [x0!, y1!]];
}
