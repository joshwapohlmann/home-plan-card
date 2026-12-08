/** Plane geometry on plan coordinates (cm, origin top-left, y down). */

export type Point = readonly [x: number, y: number];
export interface Segment {
  readonly from: Point;
  readonly to: Point;
}

/** Distances below this count as equal; one plan unit is 1 cm. */
export const EPS = 0.5;

const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Point, b: Point): number => a[0] * b[1] - a[1] * b[0];
export const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Signed shoelace area; its magnitude is the polygon's area. */
export function signedArea(polygon: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

export function edges(polygon: readonly Point[]): Segment[] {
  return polygon.map((from, i) => ({ from, to: polygon[(i + 1) % polygon.length]! }));
}

/** Parameter t of the projection of p onto the segment's line, in cm from `from`. */
function along(p: Point, s: Segment): number {
  const d = sub(s.to, s.from);
  return dot(sub(p, s.from), d) / Math.hypot(d[0], d[1]);
}

export function distanceToSegment(p: Point, s: Segment): number {
  const len = distance(s.from, s.to);
  if (len === 0) return distance(p, s.from);
  const t = Math.min(Math.max(along(p, s), 0), len);
  const d = sub(s.to, s.from);
  return distance(p, [s.from[0] + (d[0] * t) / len, s.from[1] + (d[1] * t) / len]);
}

/** Distance of p from the infinite line through s. */
function distanceToLine(p: Point, s: Segment): number {
  const d = sub(s.to, s.from);
  return Math.abs(cross(d, sub(p, s.from))) / Math.hypot(d[0], d[1]);
}

/** Even-odd test; points on the boundary may land on either side, use onBoundary for them. */
export function inside(p: Point, polygon: readonly Point[]): boolean {
  let result = false;
  for (const { from: a, to: b } of edges(polygon)) {
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      result = !result;
    }
  }
  return result;
}

export function onBoundary(p: Point, polygon: readonly Point[]): boolean {
  return edges(polygon).some((e) => distanceToSegment(p, e) <= EPS);
}

export function insideOrOnBoundary(p: Point, polygon: readonly Point[]): boolean {
  return inside(p, polygon) || onBoundary(p, polygon);
}

/** True when two closed segments share at least one point. */
export function segmentsIntersect(s: Segment, t: Segment): boolean {
  const d1 = cross(sub(t.to, t.from), sub(s.from, t.from));
  const d2 = cross(sub(t.to, t.from), sub(s.to, t.from));
  const d3 = cross(sub(s.to, s.from), sub(t.from, s.from));
  const d4 = cross(sub(s.to, s.from), sub(t.to, s.from));
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (
    distanceToSegment(s.from, t) <= EPS ||
    distanceToSegment(s.to, t) <= EPS ||
    distanceToSegment(t.from, s) <= EPS ||
    distanceToSegment(t.to, s) <= EPS
  );
}

/** True when two edges that are not neighbours in the polygon touch or cross. */
export function selfIntersects(polygon: readonly Point[]): boolean {
  const es = edges(polygon);
  const n = es.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const neighbours = j === i + 1 || (i === 0 && j === n - 1);
      if (!neighbours && segmentsIntersect(es[i]!, es[j]!)) return true;
    }
  }
  return false;
}

function collinear(s: Segment, t: Segment): boolean {
  return distanceToLine(t.from, s) <= EPS && distanceToLine(t.to, s) <= EPS;
}

/** Union of two collinear segments whose extents overlap or touch, else undefined. */
function merge(s: Segment, t: Segment): Segment | undefined {
  if (!collinear(s, t)) return undefined;
  const len = distance(s.from, s.to);
  const a = along(t.from, s);
  const b = along(t.to, s);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (hi < -EPS || lo > len + EPS) return undefined;
  const start = Math.min(0, lo);
  const end = Math.max(len, hi);
  const at = (u: number): Point => [
    s.from[0] + ((s.to[0] - s.from[0]) * u) / len,
    s.from[1] + ((s.to[1] - s.from[1]) * u) / len,
  ];
  return { from: start === 0 ? s.from : at(start), to: end === len ? s.to : at(end) };
}

/**
 * Walls as the union of the polygons' edges: collinear edges that overlap or touch, such as the
 * shared edge of two adjacent rooms, become one wall.
 */
export function wallsFromPolygons(polygons: readonly (readonly Point[])[]): Segment[] {
  const walls: Segment[] = [];
  for (const edge of polygons.flatMap(edges)) {
    let current = edge;
    let found = true;
    while (found) {
      found = false;
      for (let i = 0; i < walls.length; i++) {
        const merged = merge(walls[i]!, current);
        if (merged) {
          current = merged;
          walls.splice(i, 1);
          found = true;
          break;
        }
      }
    }
    walls.push(current);
  }
  return walls;
}

/** True when the stretch of `width` centred on `at` lies on the segment. */
export function fitsOnSegment(at: Point, width: number, s: Segment): boolean {
  if (distanceToSegment(at, s) > EPS) return false;
  const t = along(at, s);
  return t - width / 2 >= -EPS && t + width / 2 <= distance(s.from, s.to) + EPS;
}

/** True when the segments cross at a point inside both; touching and collinear contact excluded. */
function properlyCross(s: Segment, t: Segment): boolean {
  if ([s.from, s.to].some((p) => distanceToSegment(p, t) <= EPS)) return false;
  if ([t.from, t.to].some((p) => distanceToSegment(p, s) <= EPS)) return false;
  const d1 = cross(sub(t.to, t.from), sub(s.from, t.from));
  const d2 = cross(sub(t.to, t.from), sub(s.to, t.from));
  const d3 = cross(sub(s.to, s.from), sub(t.from, s.from));
  const d4 = cross(sub(s.to, s.from), sub(t.to, s.from));
  return d1 * d2 < 0 && d3 * d4 < 0;
}

const strictlyInside = (p: Point, polygon: readonly Point[]) => inside(p, polygon) && !onBoundary(p, polygon);

/**
 * True when some stretch of a's boundary lies inside b, or runs along b's boundary with both
 * interiors on the same side. a's edges are cut at b's vertices, so each piece lies wholly
 * inside, outside or on b's boundary once no edges properly cross.
 */
function boundaryEntersOrShares(a: readonly Point[], b: readonly Point[]): boolean {
  const ccw = signedArea(a) > 0;
  for (const e of edges(a)) {
    const len = distance(e.from, e.to);
    const cuts = [0, len];
    for (const v of b) if (distanceToSegment(v, e) <= EPS) cuts.push(Math.min(Math.max(along(v, e), 0), len));
    cuts.sort((x, y) => x - y);
    const ux = (e.to[0] - e.from[0]) / len;
    const uy = (e.to[1] - e.from[1]) / len;
    // Normal towards a's interior: with y down, a positive shoelace area turns left of the edge into the interior.
    const [nx, ny] = ccw ? [-uy, ux] : [uy, -ux];
    for (let i = 1; i < cuts.length; i++) {
      if (cuts[i]! - cuts[i - 1]! <= EPS) continue;
      const t = (cuts[i]! + cuts[i - 1]!) / 2;
      const m: Point = [e.from[0] + ux * t, e.from[1] + uy * t];
      if (strictlyInside(m, b)) return true;
      if (onBoundary(m, b) && strictlyInside([m[0] + nx * 2 * EPS, m[1] + ny * 2 * EPS], b)) return true;
    }
  }
  return false;
}

/** True when two simple polygons share area; a shared edge or corner alone is no overlap. */
export function overlap(a: readonly Point[], b: readonly Point[]): boolean {
  for (const s of edges(a)) for (const t of edges(b)) if (properlyCross(s, t)) return true;
  return boundaryEntersOrShares(a, b) || boundaryEntersOrShares(b, a);
}

/**
 * Unit vector along the segment, pointing away from its start: the end with the smaller x, or on a
 * vertical segment the smaller y (the end nearer the plan's top-left).
 */
export function directionFromStart(s: Segment): Point {
  const [a, b] = s.from[0] < s.to[0] - EPS || (Math.abs(s.from[0] - s.to[0]) <= EPS && s.from[1] < s.to[1]) ? [s.from, s.to] : [s.to, s.from];
  const len = distance(a, b);
  return [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
}
