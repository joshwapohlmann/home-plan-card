/** Drawing data derived once per plan: bounds, opening placement, device rooms, label points. */
import { EPS, directionFromStart, distance, distanceToSegment, edges, fitsOnSegment, inside, insideOrOnBoundary, signedArea, type Point } from './geometry.ts';
import { planWalls, type Device, type Heater, type Opening, type Plan, type Room } from './plan.ts';
import type { Bounds } from './transform.ts';

/** Wall thickness drawn, in cm: inner walls, and outer walls (a room on one side only), 1.67 times as thick. */
export const WALL = 12;
export const OUTER_WALL = 20;

/** A stretch of wall and whether it is an outer wall: no room of the plan on one side. */
export interface WallPiece {
  from: Point;
  to: Point;
  outer: boolean;
}

export interface PlacedOpening {
  opening: Opening;
  /** Unit vector along the wall from the hinge to the other end of the gap. */
  along: Point;
  /** Unit vector to the side the door swings to or the window faces inwards. */
  into: Point;
  /** Hinge end of the gap: `at` minus half the width along the wall. */
  hinge: Point;
  /** Rooms on either side of the opening. */
  rooms: string[];
  /** One side is not a room: an outdoor area or beyond the plan's outer boundary. */
  outside: boolean;
}

/** A heater with its drawn rectangle (cm), or none when the plan does not carry it on an edge of its room. */
export interface PlacedHeater {
  heater: Heater;
  rect: Point[];
}

export interface PlacedDevice {
  device: Device;
  /** Room the device sits in, if any. */
  room?: string;
  /** Outdoor area the device sits in, when it is in no room. */
  outdoor?: string;
  /** Slot among devices at the same position: 0 alone, else -1, 0, 1 ... spread sideways. */
  spread: number;
}

export interface Layout {
  bounds: Bounds;
  openings: PlacedOpening[];
  devices: PlacedDevice[];
  heaters: PlacedHeater[];
  /** Point for the room's name. */
  labels: { id: string; name: string; at: Point; outdoor: boolean }[];
  /** Entities of occupancy devices per room id. */
  presence: Map<string, string[]>;
  /** Rooms and outdoor areas. */
  spaces: { id: string; polygon: Point[]; outdoor: boolean }[];
}

/** Box around every room and outdoor area; a plan without any is the empty box at the origin. */
export function bounds(plan: Plan): Bounds {
  const pts = [...plan.rooms, ...(plan.outdoor ?? [])].flatMap((s) => s.polygon);
  if (pts.length === 0) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** Area-weighted centroid; for a concave room it can fall outside the room. */
export function centroid(polygon: readonly Point[]): Point {
  const a = signedArea(polygon);
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [x0, y0] = polygon[i]!;
    const [x1, y1] = polygon[(i + 1) % polygon.length]!;
    const k = x0 * y1 - x1 * y0;
    cx += (x0 + x1) * k;
    cy += (y0 + y1) * k;
  }
  return [cx / (6 * a), cy / (6 * a)];
}

/** Room containing p, strictly inside first, else on its edge. */
function roomAt(p: Point, rooms: readonly Room[]): Room | undefined {
  return rooms.find((r) => inside(p, r.polygon)) ?? rooms.find((r) => insideOrOnBoundary(p, r.polygon));
}

function placeOpening(opening: Opening, plan: Plan, walls: ReturnType<typeof planWalls>): PlacedOpening {
  const wall = walls.find((w) => fitsOnSegment(opening.at, opening.width, w))!;
  const u = directionFromStart(wall);
  const normals: Point[] = [[-u[1], u[0]], [u[1], -u[0]]];
  const probe = (n: Point): Point => [opening.at[0] + n[0] * 20, opening.at[1] + n[1] * 20];
  let into: Point;
  const named = opening.swing && plan.rooms.find((r) => r.id === opening.swing!.into);
  if (named) {
    into = normals.find((n) => inside(probe(n), named.polygon)) ?? normals[0]!;
  } else {
    // Swing into a room rather than outdoors or outside; between two rooms into the smaller one.
    const size = (n: Point) => {
      const room = plan.rooms.find((r) => inside(probe(n), r.polygon));
      return room ? Math.abs(signedArea(room.polygon)) : Infinity;
    };
    into = size(normals[0]!) <= size(normals[1]!) ? normals[0]! : normals[1]!;
  }
  const along: Point = opening.swing?.hinge === 'end' ? [-u[0], -u[1]] : u;
  const hinge: Point = [opening.at[0] - (along[0] * opening.width) / 2, opening.at[1] - (along[1] * opening.width) / 2];
  const rooms = normals.flatMap((n) => plan.rooms.filter((r) => inside(probe(n), r.polygon)).map((r) => r.id));
  return { opening, along, into, hinge, rooms, outside: normals.some((n) => !plan.rooms.some((r) => inside(probe(n), r.polygon))) };
}

export function layout(plan: Plan): Layout {
  const walls = planWalls(plan);
  const groups = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const d of plan.devices ?? []) counts.set(d.position.join(), (counts.get(d.position.join()) ?? 0) + 1);
  const devices = (plan.devices ?? []).map((device): PlacedDevice => {
    const key = device.position.join();
    const i = groups.get(key) ?? 0;
    groups.set(key, i + 1);
    const room = roomAt(device.position, plan.rooms)?.id;
    const outdoor = room ? undefined : (plan.outdoor ?? []).find((o) => insideOrOnBoundary(device.position, o.polygon))?.id;
    return { device, room, outdoor, spread: i - (counts.get(key)! - 1) / 2 };
  });
  const presence = new Map<string, string[]>();
  for (const d of devices) {
    if (d.device.kind !== 'occupancy' || !d.room) continue;
    presence.set(d.room, [...(presence.get(d.room) ?? []), d.device.entity]);
  }
  return {
    bounds: bounds(plan),
    openings: (plan.openings ?? []).map((o) => placeOpening(o, plan, walls)),
    devices,
    heaters: (plan.heaters ?? []).flatMap((heater) => {
      const rect = heaterRect(plan, heater);
      return rect ? [{ heater, rect }] : [];
    }),
    labels: [
      ...plan.rooms.map((r) => ({ id: r.id, name: r.name, at: centroid(r.polygon), outdoor: false })),
      ...(plan.outdoor ?? []).map((o) => ({ id: o.id, name: o.name, at: centroid(o.polygon), outdoor: true })),
    ],
    presence,
    spaces: [
      ...plan.rooms.map((r) => ({ id: r.id, polygon: r.polygon, outdoor: false })),
      ...(plan.outdoor ?? []).map((o) => ({ id: o.id, polygon: o.polygon, outdoor: true })),
    ],
  };
}

/**
 * Walls cut at every room corner lying on them, each piece marked outer when a point 2 cm to one
 * side lies in no room (an outdoor area or beyond the plan). [impl->dsn~appealing-look~2]
 */
export function wallPieces(plan: Plan): WallPiece[] {
  const corners = plan.rooms.flatMap((r) => r.polygon);
  const inRoom = (p: Point) => plan.rooms.some((r) => inside(p, r.polygon));
  const pieces: WallPiece[] = [];
  for (const w of planWalls(plan)) {
    const len = distance(w.from, w.to);
    if (len <= EPS) continue;
    const u: Point = [(w.to[0] - w.from[0]) / len, (w.to[1] - w.from[1]) / len];
    const at = (t: number): Point => [w.from[0] + u[0] * t, w.from[1] + u[1] * t];
    const cuts = [0, len];
    for (const c of corners) {
      if (distanceToSegment(c, w) <= EPS) cuts.push((c[0] - w.from[0]) * u[0] + (c[1] - w.from[1]) * u[1]);
    }
    cuts.sort((a, b) => a - b);
    const first = pieces.length;
    for (let i = 1; i < cuts.length; i++) {
      const [a, b] = [Math.max(0, cuts[i - 1]!), Math.min(len, cuts[i]!)];
      if (b - a <= EPS) continue;
      const m = at((a + b) / 2);
      const sides: Point[] = [[m[0] - u[1] * 2, m[1] + u[0] * 2], [m[0] + u[1] * 2, m[1] - u[0] * 2]];
      const outer = !sides.every(inRoom);
      const last = pieces.at(-1);
      // Neighbouring pieces of one kind on the same wall join into one.
      if (pieces.length > first && last && last.outer === outer && distance(last.to, at(a)) <= EPS) last.to = at(b);
      else pieces.push({ from: at(a), to: at(b), outer });
    }
  }
  return pieces;
}

/**
 * Walls as drawn with butt caps: each piece reaches half its width past its ends (where a square
 * cap would) and the openings' gaps are cut out of that, so no mask is needed to open them.
 * [impl->dsn~appealing-look~2]
 */
export function wallLines(plan: Plan): WallPiece[] {
  const lines: WallPiece[] = [];
  for (const p of wallPieces(plan)) {
    const len = distance(p.from, p.to);
    const u: Point = [(p.to[0] - p.from[0]) / len, (p.to[1] - p.from[1]) / len];
    const half = (p.outer ? OUTER_WALL : WALL) / 2;
    const gaps: [number, number][] = [];
    for (const o of plan.openings ?? []) {
      const rel: Point = [o.at[0] - p.from[0], o.at[1] - p.from[1]];
      if (Math.abs(rel[0] * u[1] - rel[1] * u[0]) > EPS) continue;
      const t = rel[0] * u[0] + rel[1] * u[1];
      gaps.push([t - o.width / 2, t + o.width / 2]);
    }
    gaps.sort((a, b) => a[0] - b[0]);
    let start = -half;
    const end = len + half;
    const at = (t: number): Point => [p.from[0] + u[0] * t, p.from[1] + u[1] * t];
    for (const [a, b] of gaps) {
      if (b <= start || a >= end) continue;
      if (a - start > EPS) lines.push({ from: at(start), to: at(a), outer: p.outer });
      start = Math.max(start, b);
    }
    if (end - start > EPS) lines.push({ from: at(start), to: at(end), outer: p.outer });
  }
  return lines;
}

/** Depth of a radiator, in cm. */
export const HEATER_DEPTH = 25;
/** Least depth a radiator draws at rest, in screen px: 25 cm measured a few pixels at a phone's fit. */
export const HEATER_MIN_PX = 12;
/** Distance between a radiator's fins, in cm. */
export const FIN_SPACING = 6;

/** A radiator as drawn: off (no entity, unavailable, or its thermostat off), on but not heating, heating. */
export type HeaterState = 'off' | 'warm' | 'heating';

/** A heater's state from its thermostat: off when unavailable or its hvac_mode is off, heating from hvac_action, else on. */
export function heaterState(state?: { state: string; attributes: Readonly<Record<string, unknown>> }): HeaterState {
  if (!state || state.state === 'unavailable' || state.state === 'unknown' || state.state === 'off') return 'off';
  return state.attributes.hvac_action === 'heating' ? 'heating' : 'warm';
}

/**
 * A heater's rectangle as drawn at `scale` px per cm: HEATER_DEPTH cm, and at least HEATER_MIN_PX
 * screen pixels, away from the wall it stands at. Recomputed at rest, as other screen-space geometry.
 * [impl->dsn~heaters-on-walls~3]
 */
export function heaterDrawn(rect: readonly Point[], scale: number): Point[] {
  const [a, b, c, d] = rect as [Point, Point, Point, Point];
  const depth = distance(a, d);
  const want = Math.max(depth, HEATER_MIN_PX / scale);
  if (want <= depth + EPS) return [a, b, c, d];
  const n: Point = [(d[0] - a[0]) / depth, (d[1] - a[1]) / depth];
  return [a, b, [b[0] + n[0] * want, b[1] + n[1] * want], [a[0] + n[0] * want, a[1] + n[1] * want]];
}

/**
 * A heater's rectangle in cm: `width` long along the edge of its room that carries `at`, centred on
 * `at`, HEATER_DEPTH deep, on the side inside the room, starting at the wall's inner face (half the
 * drawn wall width from the edge: OUTER_WALL for an outer wall, WALL otherwise). Corners run along
 * the wall at the face, then along it at the far side. Undefined when no edge of the room carries it.
 * [impl->dsn~heaters-on-walls~3]
 */
export function heaterRect(plan: Plan, heater: Heater): Point[] | undefined {
  const room = plan.rooms.find((r) => r.id === heater.room);
  const edge = room && edges(room.polygon).find((e) => fitsOnSegment(heater.at, heater.width, e));
  if (!room || !edge) return undefined;
  const u = directionFromStart(edge);
  const normals: Point[] = [[-u[1], u[0]], [u[1], -u[0]]];
  // The side inside this room, whatever else lies beyond a shared edge.
  const n = normals.find((v) => inside([heater.at[0] + v[0] * 5, heater.at[1] + v[1] * 5], room.polygon)) ?? normals[0]!;
  const piece = wallPieces(plan).find((p) => distanceToSegment(heater.at, p) <= EPS);
  const face = (piece?.outer ? OUTER_WALL : WALL) / 2;
  const half = heater.width / 2;
  const corner = (t: number, d: number): Point => [heater.at[0] + u[0] * t + n[0] * d, heater.at[1] + u[1] * t + n[1] * d];
  return [corner(-half, face), corner(half, face), corner(half, face + HEATER_DEPTH), corner(-half, face + HEATER_DEPTH)];
}

/** Fin lines across a radiator rectangle, every FIN_SPACING cm along it, clear of its ends. */
export function heaterFins(rect: readonly Point[]): [Point, Point][] {
  const [a, b, c, d] = rect as [Point, Point, Point, Point];
  const length = distance(a, b);
  const count = Math.max(0, Math.floor(length / FIN_SPACING) - 1);
  const fins: [Point, Point][] = [];
  for (let i = 1; i <= count; i++) {
    const t = (i * length) / (count + 1) / length;
    fins.push([[a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], [d[0] + (c[0] - d[0]) * t, d[1] + (c[1] - d[1]) * t]]);
  }
  return fins;
}

/** Least size of a heater's hit area on screen, in px. */
export const HIT_PX = 44;

/**
 * Hit polygon of a heater at a zoom of `scale` px per cm: its rectangle grown into its room, away
 * from the wall, to at least HIT_PX deep, and along the wall to at least HIT_PX long. It starts at
 * the rectangle's face, so it never crosses the wall's centre line, and a door or window keeps the
 * wall. [impl->dsn~heaters-on-walls~3]
 */
export function heaterHit(rect: readonly Point[], scale: number): Point[] {
  const [a, b, , d] = rect as [Point, Point, Point, Point];
  const length = distance(a, b);
  const depth = distance(a, d);
  const u: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const n: Point = [(d[0] - a[0]) / depth, (d[1] - a[1]) / depth];
  const grow = Math.max(0, HIT_PX / scale - length) / 2;
  const deep = Math.max(depth, HIT_PX / scale);
  const at = (t: number, v: number): Point => [a[0] + u[0] * t + n[0] * v, a[1] + u[1] * t + n[1] * v];
  return [at(-grow, 0), at(length + grow, 0), at(length + grow, deep), at(-grow, deep)];
}
