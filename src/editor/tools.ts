/**
 * What the drawing tools do with a pointer's plan positions, without DOM: rectangles and polygons
 * drawn, corners and edges dragged, doors and windows placed, and the hit tests behind them. Free
 * coordinates are rounded to whole cm; snapped ones are copied from their target, so shared walls
 * stay bit-identical. [impl->dsn~editor-drawing~2]
 */
import { distance, distanceToSegment, edges, fitsOnSegment, inside, signedArea, type Point, type Segment } from '../geometry.ts';
import { bounds, centroid, heaterRect } from '../layout.ts';
import { planWalls, type Heater, type OpeningKind, type Plan } from '../plan.ts';
import type { Bounds } from '../transform.ts';
import { addHeater, addOpening, moveEdge, moveHeater, moveVertex, resizeHeater, translatePlan } from './model.ts';
import type { Matrix } from '../transform.ts';
import { apply, invert } from '../transform.ts';
import { snapPoint, snapRectangle, type Snap } from './snap.ts';

/** Snap reach on screen, in px. */
export const SNAP_PX = 12;
/** Smallest touch target, in px; handles and taps on walls and openings reach half of it. */
export const HANDLE_PX = 44;
/** Plan extent an empty plan opens with: 10 × 8 m. */
export const DEFAULT_EXTENT: Bounds = { x0: 0, y0: 0, x1: 1000, y1: 800 };
export const DEFAULT_WIDTH: Record<OpeningKind, number> = { door: 90, window: 120 };
/** Smallest rectangle side and opening width, in cm. */
export const MIN_CM = 30;

type Space = Plan['rooms'][number];
const spaces = (plan: Plan): Space[] => [...plan.rooms, ...(plan.outdoor ?? [])];
export const roundPoint = (p: Point): Point => [Math.round(p[0]), Math.round(p[1])];

/** Extent the editor fits to when it opens: the plan with 50 cm around it, or 10 × 8 m when empty. */
export function editorBounds(plan: Plan): Bounds {
  if (spaces(plan).length === 0) return DEFAULT_EXTENT;
  const b = bounds(plan);
  return { x0: b.x0 - 50, y0: b.y0 - 50, x1: b.x1 + 50, y1: b.y1 + 50 };
}

/** Rectangle dragged from a to b; sides near a neighbour's parallel edge take its coordinate. Undefined when a side is under MIN_CM. */
export function rectangle(plan: Plan, a: Point, b: Point, radiusCm: number): Point[] | undefined {
  const r = snapRectangle(plan, roundPoint(a), roundPoint(b), radiusCm);
  const [x0, y0] = r[0]!;
  const [x1, y1] = r[2]!;
  return x1 - x0 >= MIN_CM && y1 - y0 >= MIN_CM ? r : undefined;
}

export interface DraftStep {
  draft: Point[];
  /** The draft is a closed polygon now, ready for addSpace. */
  closed: boolean;
  snap: Snap;
}

/** A tap while drawing corner by corner: adds the snapped corner; only a tap on the first corner closes the shape. */
export function draftTap(plan: Plan, draft: readonly Point[], p: Point, radiusCm: number, angle: boolean): DraftStep {
  const snap = draftSnap(plan, draft, p, radiusCm, angle);
  if (snap.target?.draft !== undefined) return { draft: [...draft], closed: snap.target.draft === 0 && draft.length >= 3, snap };
  const last = draft[draft.length - 1];
  if (last && last[0] === snap.point[0] && last[1] === snap.point[1]) return { draft: [...draft], closed: false, snap };
  return { draft: [...draft, snap.point], closed: false, snap };
}

/** Where the next corner would go: the snapped point from the last corner. */
export const draftSnap = (plan: Plan, draft: readonly Point[], p: Point, radiusCm: number, angle: boolean): Snap =>
  snapPoint(plan, roundPoint(p), { radius: radiusCm, from: draft[draft.length - 1], angle, draft });

/** A corner dragged to p: snapped to other corners and edges, then moved with its coincident neighbours. */
export function dragVertex(base: Plan, id: string, index: number, p: Point, radiusCm: number): { plan: Plan; snap: Snap } {
  const snap = snapPoint(base, roundPoint(p), { radius: radiusCm, ignore: { space: id, vertex: index } });
  return { plan: moveVertex(base, id, index, snap.point, { linked: true }), snap };
}

/**
 * An edge dragged by delta: an axis-aligned edge takes the coordinate of a parallel edge of
 * another space within reach, else moves by the rounded delta; its neighbours follow (moveEdge, linked).
 */
export function dragEdge(base: Plan, id: string, edge: number, delta: Point, radiusCm: number): { plan: Plan; target?: Segment } {
  const space = spaces(base).find((s) => s.id === id)!;
  const a = space.polygon[edge]!;
  const b = space.polygon[(edge + 1) % space.polygon.length]!;
  const d: [number, number] = [Math.round(delta[0]), Math.round(delta[1])];
  const axis = a[0] === b[0] ? 0 : a[1] === b[1] ? 1 : undefined;
  let target: Segment | undefined;
  if (axis !== undefined) {
    const o = 1 - axis;
    const lo = Math.min(a[o], b[o]);
    const hi = Math.max(a[o], b[o]);
    const want = a[axis] + d[axis];
    let best = radiusCm;
    for (const s of spaces(base)) {
      if (s.id === id) continue;
      for (const e of edges(s.polygon)) {
        // Parallel edges only; those on the dragged edge's own line move with it (linked).
        if (e.from[axis] !== e.to[axis] || e.from[axis] === a[axis]) continue;
        if (Math.max(e.from[o], e.to[o]) < lo - radiusCm || Math.min(e.from[o], e.to[o]) > hi + radiusCm) continue;
        const gap = Math.abs(e.from[axis] - want);
        if (gap <= best) (best = gap), (target = e);
      }
    }
    if (target) d[axis] = target.from[axis] - a[axis];
    d[o] = 0;
  }
  return { plan: moveEdge(base, id, edge, d, { linked: true }), target };
}

/** Nearest wall within reach of p. */
export function nearestWall(plan: Plan, p: Point, radiusCm: number): Segment | undefined {
  let best: { d: number; w: Segment } | undefined;
  for (const w of planWalls(plan)) {
    const d = distanceToSegment(p, w);
    if (d <= radiusCm && (!best || d < best.d)) best = { d, w };
  }
  return best?.w;
}

const unit = (s: Segment): Point => {
  const len = distance(s.from, s.to);
  return [(s.to[0] - s.from[0]) / len, (s.to[1] - s.from[1]) / len];
};

/**
 * A door or window placed by a tap at p0 (default width) or a drag from p0 to p1 along a wall
 * (the drag's length along the wall is the width, its middle the centre).
 */
export function placeOpening(plan: Plan, kind: OpeningKind, p0: Point, p1: Point | undefined, radiusCm: number): { plan: Plan; index: number } | { error: string } {
  const wall = nearestWall(plan, p0, radiusCm);
  const fail = { error: `A ${kind} needs a wall` };
  if (!wall) return fail;
  let at = p0;
  let width = DEFAULT_WIDTH[kind];
  if (p1) {
    const u = unit(wall);
    const along = (p1[0] - p0[0]) * u[0] + (p1[1] - p0[1]) * u[1];
    width = Math.min(Math.max(Math.round(Math.abs(along)), MIN_CM), Math.floor(distance(wall.from, wall.to)));
    at = [p0[0] + (u[0] * along) / 2, p0[1] + (u[1] * along) / 2];
  } else {
    width = Math.min(width, Math.floor(distance(wall.from, wall.to)));
  }
  const result = addOpening(plan, kind, roundPoint(at), width, radiusCm);
  return 'error' in result ? fail : result;
}

/** The opening's extent along its wall. */
export function openingSegment(plan: Plan, index: number): Segment | undefined {
  const o = plan.openings?.[index];
  if (!o) return undefined;
  const wall = nearestWall(plan, o.at, Infinity);
  if (!wall) return undefined;
  const u = unit(wall);
  const h = o.width / 2;
  return { from: [o.at[0] - u[0] * h, o.at[1] - u[1] * h], to: [o.at[0] + u[0] * h, o.at[1] + u[1] * h] };
}

/** Index of the opening nearest to p within reach. */
export function openingAt(plan: Plan, p: Point, radiusCm: number): number | undefined {
  let best: { d: number; i: number } | undefined;
  (plan.openings ?? []).forEach((_, i) => {
    const s = openingSegment(plan, i);
    const d = s ? distanceToSegment(p, s) : Infinity;
    if (d <= radiusCm && (!best || d < best.d)) best = { d, i };
  });
  return best?.i;
}

/** The smallest room or outdoor area holding p. */
export function spaceAt(plan: Plan, p: Point): string | undefined {
  const hits = spaces(plan).filter((s) => inside(p, s.polygon));
  hits.sort((a, b) => Math.abs(signedArea(a.polygon)) - Math.abs(signedArea(b.polygon)));
  return hits[0]?.id;
}

/** Rooms with an edge through p: the rooms a door at p can swing into. */
export function roomsBeside(plan: Plan, p: Point): string[] {
  return plan.rooms.filter((r) => edges(r.polygon).some((e) => distanceToSegment(p, e) < 0.5)).map((r) => r.id);
}

/** Edges of the plan's spaces lying on an axis-aligned side of the polygon, sharing its coordinate exactly: the snapped neighbours shown while drawing. */
export function sharedEdges(plan: Plan, polygon: readonly Point[]): Segment[] {
  const out: Segment[] = [];
  for (const side of edges(polygon)) {
    for (const axis of [0, 1] as const) {
      if (side.from[axis] !== side.to[axis]) continue;
      const o = 1 - axis;
      const [lo, hi] = [Math.min(side.from[o], side.to[o]), Math.max(side.from[o], side.to[o])];
      for (const s of spaces(plan)) {
        for (const e of edges(s.polygon)) {
          if (e.from[axis] !== side.from[axis] || e.to[axis] !== side.from[axis]) continue;
          if (Math.max(e.from[o], e.to[o]) > lo && Math.min(e.from[o], e.to[o]) < hi) out.push(e);
        }
      }
    }
  }
  return out;
}

/** Length in metres with 2 decimals, as the editor shows and takes it. */
export const metres = (cm: number): string => `${(cm / 100).toFixed(2)} m`;

/**
 * Sets the length of the space's edge from vertex `edge` to the next, keeping its start corner:
 * when the following edge is perpendicular, that edge moves along this one's direction (moveEdge,
 * linked), which keeps both right angles; otherwise the end corner moves along the edge
 * (moveVertex, linked). The length is rounded to whole cm.
 */
export function setEdgeLength(plan: Plan, id: string, edge: number, lengthCm: number): Plan {
  const space = spaces(plan).find((s) => s.id === id);
  if (!space || !(lengthCm >= 1)) return plan;
  const n = space.polygon.length;
  const a = space.polygon[edge]!;
  const b = space.polygon[(edge + 1) % n]!;
  const c = space.polygon[(edge + 2) % n]!;
  const len = distance(a, b);
  if (len === 0) return plan;
  const want = Math.round(lengthCm);
  const axisAligned = a[0] === b[0] || a[1] === b[1];
  const nextPerpendicular = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) === 0;
  if (axisAligned && nextPerpendicular) {
    // Along an axis the shift is the exact difference of whole numbers.
    const sign = a[0] === b[0] ? Math.sign(b[1] - a[1]) : Math.sign(b[0] - a[0]);
    const d = (want - len) * sign;
    return moveEdge(plan, id, (edge + 1) % n, a[0] === b[0] ? [0, d] : [d, 0], { linked: true });
  }
  const u = unit({ from: a, to: b });
  return moveVertex(plan, id, (edge + 1) % n, [Math.round(a[0] + u[0] * want), Math.round(a[1] + u[1] * want)], { linked: true });
}

/** The plan rectangle the viewport shows: bounds of its four corners mapped back through the view. */
export function visibleBounds(m: Matrix, width: number, height: number): Bounds {
  const inv = invert(m);
  const corners = ([[0, 0], [width, 0], [width, height], [0, height]] as Point[]).map((p) => apply(inv, p));
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** 1 m grid lines over the visible bounds; none when a metre is under 8 px or more than 400 lines would show. */
export function gridLines(b: Bounds, pxPerM: number): Segment[] {
  if (pxPerM < 8) return [];
  const xs: number[] = [];
  const ys: number[] = [];
  for (let x = Math.ceil(b.x0 / 100) * 100; x <= b.x1; x += 100) xs.push(x);
  for (let y = Math.ceil(b.y0 / 100) * 100; y <= b.y1; y += 100) ys.push(y);
  if (xs.length + ys.length > 400) return [];
  return [...xs.map((x): Segment => ({ from: [x, b.y0], to: [x, b.y1] })), ...ys.map((y): Segment => ({ from: [b.x0, y], to: [b.x1, y] }))];
}

/** Scale bar: the longest of 0.5, 1, 2, 5, 10, 20, 50 m drawn no longer than `maxPx`. */
export function scaleBar(pxPerCm: number, maxPx = 120): { cm: number; px: number; label: string } {
  const steps = [50, 100, 200, 500, 1000, 2000, 5000];
  const cm = [...steps].reverse().find((s) => s * pxPerCm <= maxPx) ?? steps[0]!;
  return { cm, px: cm * pxPerCm, label: cm < 100 ? `${cm} cm` : `${cm / 100} m` };
}

/** Entity of the device nearest to p within reach. */
export function deviceAt(plan: Plan, p: Point, radiusCm: number): string | undefined {
  let best: { d: number; e: string } | undefined;
  for (const d of plan.devices ?? []) {
    const dist = distance(p, d.position);
    if (dist <= radiusCm && (!best || dist < best.d)) best = { d: dist, e: d.entity };
  }
  return best?.e;
}

/**
 * The plan moved by whole cm so no coordinate is below 0, as the plan format requires; the
 * backdrop's placement moves with it. The same plan object when nothing lies below 0.
 */
export function shiftToOrigin(plan: Plan): Plan {
  const pts: Point[] = [
    ...spaces(plan).flatMap((s) => s.polygon),
    ...(plan.walls ?? []).flatMap((w) => [w.from, w.to]),
    ...(plan.openings ?? []).map((o) => o.at),
    ...(plan.heaters ?? []).map((h) => h.at),
    ...(plan.devices ?? []).map((d) => d.position),
  ];
  if (!pts.length) return plan;
  const dx = Math.max(0, -Math.floor(Math.min(...pts.map((p) => p[0]))));
  const dy = Math.max(0, -Math.floor(Math.min(...pts.map((p) => p[1]))));
  return dx === 0 && dy === 0 ? plan : translatePlan(plan, [dx, dy]);
}

// ---- heaters [impl->dsn~heaters-on-walls~3]

/** Width of a heater placed by a tap, in cm; narrower on a shorter edge. */
export const HEATER_WIDTH = 100;

/** The smallest room holding p. */
export function roomAt(plan: Plan, p: Point): string | undefined {
  const hits = plan.rooms.filter((r) => inside(p, r.polygon));
  hits.sort((a, b) => Math.abs(signedArea(a.polygon)) - Math.abs(signedArea(b.polygon)));
  return hits[0]?.id;
}

const heaterEdge = (plan: Plan, h: Heater): Segment | undefined =>
  edges(plan.rooms.find((r) => r.id === h.room)?.polygon ?? []).find((e) => fitsOnSegment(h.at, h.width, e));

/**
 * A tap inside a room near one of its edges: a heater HEATER_WIDTH wide, or as wide as a shorter
 * edge, centred where the tap projects onto the edge and shifted to fit. The tap's room decides
 * which side of a shared wall the heater stands on.
 */
export function placeHeater(plan: Plan, p: Point, radiusCm: number): { plan: Plan; index: number } | { error: string } {
  const room = roomAt(plan, p);
  const fail = { error: 'A heater needs a tap inside a room, near its wall' };
  if (!room) return fail;
  let best: { d: number; e: Segment } | undefined;
  for (const e of edges(plan.rooms.find((r) => r.id === room)!.polygon)) {
    const d = distanceToSegment(p, e);
    if (d <= radiusCm && (!best || d < best.d)) best = { d, e };
  }
  if (!best) return fail;
  const r = addHeater(plan, roundPoint(p), Math.min(HEATER_WIDTH, Math.floor(distance(best.e.from, best.e.to))), room, radiusCm);
  return 'error' in r ? fail : r;
}

/** The stretch of wall the heater covers, in the direction of its room's edge. */
export function heaterSegment(plan: Plan, index: number): Segment | undefined {
  const h = plan.heaters?.[index];
  const e = h && heaterEdge(plan, h);
  if (!h || !e) return undefined;
  const u = unit(e);
  const half = h.width / 2;
  return { from: [h.at[0] - u[0] * half, h.at[1] - u[1] * half], to: [h.at[0] + u[0] * half, h.at[1] + u[1] * half] };
}

/** Index of the heater nearest to p within reach. */
export function heaterAt(plan: Plan, p: Point, radiusCm: number): number | undefined {
  let best: { d: number; i: number } | undefined;
  (plan.heaters ?? []).forEach((_, i) => {
    const s = heaterSegment(plan, i);
    const d = s ? distanceToSegment(p, s) : Infinity;
    if (d <= radiusCm && (!best || d < best.d)) best = { d, i };
  });
  return best?.i;
}

/** The heater as drawn in the editor: the card's radiator rectangle (heaterRect), against its wall inside its room. */
export function heaterBody(plan: Plan, index: number): Point[] | undefined {
  const h = plan.heaters?.[index];
  return h && heaterRect(plan, h);
}

/**
 * Where a heater's thermostat chip sits, as the card places it: its label, else the centre of its
 * rectangle. [impl->dsn~heaters-on-walls~3]
 */
export function heaterLabelAnchor(plan: Plan, index: number): Point | undefined {
  const h = plan.heaters?.[index];
  if (!h) return undefined;
  if (h.label) return h.label;
  const body = heaterBody(plan, index);
  return body && centroid(body);
}

/**
 * A chip label dropped at p: whole cm, inside the heater's room. A point outside the room is pulled
 * back along the line from the heater's rectangle centre, which lies inside, to the last whole-cm
 * point still inside; the room's extent bounds the walk. [impl->dsn~heaters-on-walls~3]
 */
export function clampHeaterLabel(plan: Plan, index: number, p: Point): Point {
  const h = plan.heaters?.[index];
  const room = plan.rooms.find((r) => r.id === h?.room);
  const body = heaterBody(plan, index);
  const wanted = roundPoint(p);
  if (!room || !body) return wanted;
  const insideRoom = (q: Point) => inside(q, room.polygon);
  if (insideRoom(wanted)) return wanted;
  const [x0, y0] = centroid(body);
  const [dx, dy] = [wanted[0] - x0, wanted[1] - y0];
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
  for (let k = steps - 1; k >= 0; k--) {
    const q: Point = [Math.round(x0 + (dx * k) / steps), Math.round(y0 + (dy * k) / steps)];
    if (insideRoom(q)) return q;
  }
  return roundPoint(centroid(body));
}

/**
 * End `end` of the heater (0: its segment's start, 1: its end) dragged to p: the other end stays,
 * the width follows p along the edge, at least MIN_CM and no further than the edge's end.
 */
export function dragHeaterEnd(plan: Plan, index: number, end: 0 | 1, p: Point, radiusCm: number): Plan {
  const s = heaterSegment(plan, index);
  const e = s && heaterEdge(plan, plan.heaters![index]!);
  if (!s || !e) return plan;
  const u = unit(e);
  const dir = end === 1 ? 1 : -1;
  const fixed = end === 1 ? s.from : s.to;
  const fromStart = (fixed[0] - e.from[0]) * u[0] + (fixed[1] - e.from[1]) * u[1];
  const room = dir > 0 ? distance(e.from, e.to) - fromStart : fromStart;
  const along = ((p[0] - fixed[0]) * u[0] + (p[1] - fixed[1]) * u[1]) * dir;
  const width = Math.max(MIN_CM, Math.min(Math.round(along), Math.floor(room + 1e-6)));
  const centre: Point = [fixed[0] + (u[0] * dir * width) / 2, fixed[1] + (u[1] * dir * width) / 2];
  return moveHeater(resizeHeater(plan, index, width), index, centre, radiusCm);
}
