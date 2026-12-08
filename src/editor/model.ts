/**
 * Pure edits of a plan for the editor: every function returns a new Plan and leaves its input
 * untouched. No DOM, no rendering.
 * [impl->dsn~editor-plan-format~1]
 */
import { EPS, directionFromStart, distance, edges, distanceToSegment, fitsOnSegment, inside, insideOrOnBoundary, type Point, type Segment } from '../geometry.ts';
import { centroid } from '../layout.ts';
import { DEVICE_KINDS, planEntities, planWalls, validatePlan } from '../plan.ts';
import type { Backdrop, Device, DeviceKind, Heater, Opening, OpeningKind, OutdoorArea, Plan, Room } from '../plan.ts';

type Space = Room | OutdoorArea;
export type SpaceKind = 'room' | 'outdoor';

const MAX_UNDO = 200;

function findSpace(plan: Plan, id: string): { kind: SpaceKind; index: number; space: Space } {
  let index = plan.rooms.findIndex((r) => r.id === id);
  if (index >= 0) return { kind: 'room', index, space: plan.rooms[index]! };
  index = (plan.outdoor ?? []).findIndex((o) => o.id === id);
  if (index >= 0) return { kind: 'outdoor', index, space: plan.outdoor![index]! };
  throw new Error(`no space "${id}"`);
}

function withSpace(plan: Plan, id: string, change: (s: Space) => Space): Plan {
  const { kind, index } = findSpace(plan, id);
  const swap = <T extends Space>(list: T[]): T[] => list.map((s, i) => (i === index ? (change(s) as T) : s));
  return kind === 'room' ? { ...plan, rooms: swap(plan.rooms) } : { ...plan, outdoor: swap(plan.outdoor!) };
}

function slug(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'space';
}

export function addSpace(plan: Plan, kind: SpaceKind, polygon: readonly Point[], name?: string): { plan: Plan; id: string } {
  const label = name?.trim() || (kind === 'room' ? 'Room' : 'Outdoor');
  const taken = new Set([...plan.rooms, ...(plan.outdoor ?? [])].map((s) => s.id));
  const base = slug(label);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  const space = { id, name: label, polygon: polygon.map((p): Point => [p[0], p[1]]) };
  return {
    id,
    plan: kind === 'room' ? { ...plan, rooms: [...plan.rooms, space] } : { ...plan, outdoor: [...(plan.outdoor ?? []), space] },
  };
}

/** A key present in the patch with the value undefined removes `area`. */
export function updateSpace(plan: Plan, id: string, patch: { name?: string; area?: string | undefined; polygon?: readonly Point[] }): Plan {
  return withSpace(plan, id, (s) => {
    const next: Space = { ...s };
    if (patch.name !== undefined) next.name = patch.name;
    if ('area' in patch) {
      if (patch.area === undefined) delete next.area;
      else next.area = patch.area;
    }
    if (patch.polygon) next.polygon = patch.polygon.map((p): Point => [p[0], p[1]]);
    return next;
  });
}

export interface MoveOptions {
  /** Move the coincident vertices of other spaces too and keep openings on their walls (default true). */
  linked?: boolean;
}

interface EdgePair {
  old: Segment;
  now: Segment;
  follow: boolean;
}

/** Edges that changed between two plans, spaces matched by index; `only` limits it to one space id. */
function movedEdges(before: Plan, after: Plan, only?: string): EdgePair[] {
  const pairs: EdgePair[] = [];
  const spaces = (p: Plan) => [...p.rooms, ...(p.outdoor ?? [])];
  const was = spaces(before);
  spaces(after).forEach((s, i) => {
    const prev = was[i]!;
    if (only !== undefined && prev.id !== only) return;
    edges(prev.polygon).forEach((old, e) => {
      if (s.polygon.length !== prev.polygon.length) return;
      const now = edges(s.polygon)[e]!;
      if (old.from[0] === now.from[0] && old.from[1] === now.from[1] && old.to[0] === now.to[0] && old.to[1] === now.to[1]) return;
      const dFrom = [now.from[0] - old.from[0], now.from[1] - old.from[1]];
      const dTo = [now.to[0] - old.to[0], now.to[1] - old.to[1]];
      const translated = dFrom[0] === dTo[0] && dFrom[1] === dTo[1];
      const o = [old.to[0] - old.from[0], old.to[1] - old.from[1]];
      const n = [now.to[0] - now.from[0], now.to[1] - now.from[1]];
      const turned = Math.abs(o[0]! * n[1]! - o[1]! * n[0]!) > 1e-9 * Math.hypot(o[0]!, o[1]!) * Math.hypot(n[0]!, n[1]!);
      pairs.push({ old, now, follow: translated || turned });
    });
  });
  return pairs;
}

/** New centre of a stretch of `width` centred on `at` after its edge moved; `holds` says whether it still fits where it is. */
function followCentre(pairs: readonly EdgePair[], at: Point, width: number, holds: () => boolean): Point {
  const hit = pairs.find((p) => distanceToSegment(at, p.old) <= EPS);
  if (!hit) return at;
  const { old, now, follow } = hit;
  if (!follow) {
    // The edge only grew or shrank along itself: the stretch stays unless nothing holds it any more.
    if (holds()) return at;
    const l = distance(now.from, now.to);
    if (l === 0) return at;
    const u: Point = [(now.to[0] - now.from[0]) / l, (now.to[1] - now.from[1]) / l];
    const t = (at[0] - now.from[0]) * u[0] + (at[1] - now.from[1]) * u[1];
    const c = l >= width ? Math.min(Math.max(t, width / 2), l - width / 2) : l / 2;
    return [now.from[0] + u[0] * c, now.from[1] + u[1] * c];
  }
  const oldLen = distance(old.from, old.to);
  const len = distance(now.from, now.to);
  if (oldLen === 0 || len === 0) return at;
  const f = distance(old.from, at) / oldLen;
  if (len === oldLen && now.from[0] - old.from[0] === now.to[0] - old.to[0] && now.from[1] - old.from[1] === now.to[1] - old.to[1]) {
    return [at[0] + now.from[0] - old.from[0], at[1] + now.from[1] - old.from[1]];
  }
  const t = len >= width ? Math.min(Math.max(f * len, width / 2), len - width / 2) : len / 2;
  return [now.from[0] + ((now.to[0] - now.from[0]) * t) / len, now.from[1] + ((now.to[1] - now.from[1]) * t) / len];
}

/** Openings whose centre lay on an edge that moved or turned follow it, by fraction along the edge, clamped to fit their width; on an edge that only grew or shrank they stay, clamped only when no wall holds them any more. */
function followOpenings(before: Plan, after: Plan): Plan {
  if (!before.openings) return after;
  const pairs = movedEdges(before, after);
  const walls = planWalls(after);
  const openings = before.openings.map((o): Opening => {
    const at = followCentre(pairs, o.at, o.width, () => walls.some((w) => fitsOnSegment(o.at, o.width, w)));
    return at === o.at ? o : { ...o, at };
  });
  return { ...after, openings };
}

/** Heaters follow the moved edge of their own room the way openings follow a wall, whether or not the move is linked. */
function followHeaters(before: Plan, after: Plan): Plan {
  if (!before.heaters) return after;
  const heaters = before.heaters.map((h): Heater => {
    const room = after.rooms.find((r) => r.id === h.room);
    if (!room) return h;
    const at = followCentre(movedEdges(before, after, h.room), h.at, h.width, () => edges(room.polygon).some((e) => fitsOnSegment(h.at, h.width, e)));
    return at === h.at ? h : { ...h, at };
  });
  return { ...after, heaters };
}

/** With `linked`, vertices of other spaces bit-identical to the old vertex move to `to` too. */
export function moveVertex(plan: Plan, id: string, index: number, to: Point, options: MoveOptions = {}): Plan {
  const old = findSpace(plan, id).space.polygon[index]!;
  const dest: Point = [to[0], to[1]];
  const hop = (s: Space): Space => ({ ...s, polygon: s.polygon.map((p) => (p[0] === old[0] && p[1] === old[1] ? dest : p)) });
  let next = withSpace(plan, id, (s) => ({ ...s, polygon: s.polygon.map((p, i) => (i === index ? dest : p)) }));
  if (options.linked ?? true) {
    next = {
      ...next,
      rooms: next.rooms.map((r) => (r.id === id ? r : (hop(r) as Room))),
      ...(next.outdoor ? { outdoor: next.outdoor.map((o) => (o.id === id ? o : (hop(o) as OutdoorArea))) } : {}),
    };
    next = followOpenings(plan, next);
  }
  return followHeaters(plan, next);
}

/**
 * Moves both ends of the edge from vertex `edgeIndex` to the next along the edge's normal by the
 * projection of `delta` on it. With `linked`, vertices of other spaces lying on the old edge
 * (ends or interior) move by the same vector, and openings on the edge move with it.
 */
export function moveEdge(plan: Plan, id: string, edgeIndex: number, delta: Point, options: MoveOptions = {}): Plan {
  const { space } = findSpace(plan, id);
  const n = space.polygon.length;
  const a = space.polygon[edgeIndex]!;
  const b = space.polygon[(edgeIndex + 1) % n]!;
  const len = distance(a, b);
  if (len === 0) return plan;
  const nx = -(b[1] - a[1]) / len;
  const ny = (b[0] - a[0]) / len;
  const d = delta[0] * nx + delta[1] * ny;
  const shift = (p: Point): Point => [p[0] + nx * d, p[1] + ny * d];
  const old: Segment = { from: a, to: b };
  let next = withSpace(plan, id, (s) => ({ ...s, polygon: s.polygon.map((p, i) => (i === edgeIndex || i === (edgeIndex + 1) % n ? shift(p) : p)) }));
  if (options.linked ?? true) {
    const hop = (s: Space): Space => ({ ...s, polygon: linkedRing(s.polygon, old, shift) });
    next = {
      ...next,
      rooms: next.rooms.map((r) => (r.id === id ? r : (hop(r) as Room))),
      ...(next.outdoor ? { outdoor: next.outdoor.map((o) => (o.id === id ? o : (hop(o) as OutdoorArea))) } : {}),
    };
    next = followOpenings(plan, next);
  }
  return followHeaters(plan, next);
}

/**
 * The ring of a neighbour after the edge `old` moved by `shift`. Where one of its collinear edges
 * extends beyond an end of `old`, two copies of that end are inserted (coordinates copied), the one
 * beside the shared stretch moves and the other stays, which leaves a right-angled notch. Then every
 * vertex on `old` moves that is inside its span or has a collinear edge running into the span.
 */
function linkedRing(ring: readonly Point[], old: Segment, shift: (p: Point) => Point): Point[] {
  const len = distance(old.from, old.to);
  const ux = (old.to[0] - old.from[0]) / len;
  const uy = (old.to[1] - old.from[1]) / len;
  const param = (p: Point) => (p[0] - old.from[0]) * ux + (p[1] - old.from[1]) * uy;
  const offLine = (p: Point) => Math.abs((p[0] - old.from[0]) * uy - (p[1] - old.from[1]) * ux);
  const pts: { p: Point; stay?: boolean }[] = [];
  ring.forEach((P, i) => {
    pts.push({ p: P });
    const Q = ring[(i + 1) % ring.length]!;
    if (offLine(P) > EPS || offLine(Q) > EPS) return;
    const [tp, tq] = [param(P), param(Q)];
    const cuts = [old.from, old.to]
      .filter((e) => Math.min(tp, tq) + EPS < param(e) && param(e) < Math.max(tp, tq) - EPS)
      .sort((x, y) => (Math.abs(param(x) - tp) - Math.abs(param(y) - tp)));
    let prev = tp;
    for (const e of cuts) {
      const mid = (prev + param(e)) / 2;
      const shared = mid >= 0 && mid <= len;
      const [x, y]: Point = [e[0], e[1]];
      pts.push(shared ? { p: [x, y] } : { p: [x, y], stay: true }, shared ? { p: [x, y], stay: true } : { p: [x, y] });
      prev = param(e);
    }
  });
  return pts.map(({ p, stay }, i): Point => {
    if (stay || offLine(p) > EPS) return p;
    const t = param(p);
    if (t < -EPS || t > len + EPS) return p;
    if (t > EPS && t < len - EPS) return shift(p);
    const runsInto = [pts[(i + pts.length - 1) % pts.length]!.p, pts[(i + 1) % pts.length]!.p].some((q) => {
      if (offLine(q) > EPS) return false;
      return t <= EPS ? param(q) > t + EPS : param(q) < t - EPS;
    });
    return runsInto ? shift(p) : p;
  });
}

/** Inserts a vertex on the edge from vertex `edgeIndex` to the next, so it gets index `edgeIndex + 1`. */
export function insertVertex(plan: Plan, id: string, edgeIndex: number, at: Point): Plan {
  return withSpace(plan, id, (s) => ({ ...s, polygon: [...s.polygon.slice(0, edgeIndex + 1), [at[0], at[1]] as Point, ...s.polygon.slice(edgeIndex + 1)] }));
}

/** Returns the plan unchanged when the space would drop below 3 vertices. */
export function removeVertex(plan: Plan, id: string, index: number): Plan {
  if (findSpace(plan, id).space.polygon.length <= 3) return plan;
  return withSpace(plan, id, (s) => ({ ...s, polygon: s.polygon.filter((_, i) => i !== index) }));
}

/** Removes the space, its heaters, the openings no longer on any wall, the swings into a removed room and the devices lying in it and in no other space. */
export function deleteSpace(plan: Plan, id: string): Plan {
  const { kind } = findSpace(plan, id);
  let next: Plan = kind === 'room' ? { ...plan, rooms: plan.rooms.filter((r) => r.id !== id) } : { ...plan, outdoor: plan.outdoor!.filter((o) => o.id !== id) };
  if (next.outdoor?.length === 0) delete next.outdoor;
  if (plan.openings) {
    const walls = planWalls(next);
    const kept = plan.openings
      .filter((o) => walls.some((w) => fitsOnSegment(o.at, o.width, w)))
      .map((o): Opening => {
        if (o.swing?.into !== id) return o;
        const { swing: _swing, ...rest } = o;
        return rest;
      });
    next = { ...next, openings: kept };
  }
  if (plan.heaters) next = { ...next, heaters: plan.heaters.filter((h) => h.room !== id) };
  if (plan.devices) {
    const rest = [...next.rooms, ...(next.outdoor ?? [])];
    const gone = findSpace(plan, id).space.polygon;
    next = { ...next, devices: plan.devices.filter((d) => !(insideOrOnBoundary(d.position, gone) && !rest.some((s) => insideOrOnBoundary(d.position, s.polygon)))) };
  }
  return next;
}

/** Wall, position along it and the point on it nearest to `p`; the axis coordinate of an axis-aligned wall is copied. */
function projectOnWall(p: Point, width: number, w: Segment): Point | undefined {
  const len = distance(w.from, w.to);
  if (len < width - EPS || len === 0) return undefined;
  const ux = (w.to[0] - w.from[0]) / len;
  const uy = (w.to[1] - w.from[1]) / len;
  const t = Math.min(Math.max((p[0] - w.from[0]) * ux + (p[1] - w.from[1]) * uy, width / 2), len - width / 2);
  return [w.from[0] + ux * t, w.from[1] + uy * t];
}

function nearestOnWalls(plan: Plan, p: Point, width: number, radius: number): Point | undefined {
  return nearestOnSegments(planWalls(plan), p, width, radius);
}

function nearestOnSegments(segments: readonly Segment[], p: Point, width: number, radius: number): Point | undefined {
  let best: { d: number; at: Point } | undefined;
  for (const w of segments) {
    const d = distanceToSegment(p, w);
    if (d > radius || (best && d >= best.d)) continue;
    const at = projectOnWall(p, width, w);
    if (at) best = { d, at };
  }
  return best?.at;
}

export function addOpening(plan: Plan, kind: OpeningKind, at: Point, width: number, radiusCm: number): { plan: Plan; index: number } | { error: 'no wall within reach' } {
  const centre = nearestOnWalls(plan, at, width, radiusCm);
  if (!centre) return { error: 'no wall within reach' };
  const openings = [...(plan.openings ?? []), { kind, at: centre, width }];
  return { plan: { ...plan, openings }, index: openings.length - 1 };
}

function withOpening(plan: Plan, index: number, change: (o: Opening) => Opening): Plan {
  if (!plan.openings?.[index]) throw new Error(`no opening ${index}`);
  return { ...plan, openings: plan.openings.map((o, i) => (i === index ? change(o) : o)) };
}

/** Moves the opening's centre to the nearest wall within `radiusCm` of `at`; stays put when none is in reach. A swing into a room no longer beside the opening is dropped. */
export function moveOpening(plan: Plan, index: number, at: Point, radiusCm: number): Plan {
  const o = plan.openings?.[index];
  if (!o) throw new Error(`no opening ${index}`);
  const centre = nearestOnWalls(plan, at, o.width, radiusCm);
  if (!centre) return plan;
  return withOpening(plan, index, (old) => {
    const moved: Opening = { ...old, at: centre };
    if (moved.swing) {
      const wall = planWalls(plan).find((w) => fitsOnSegment(centre, moved.width, w));
      const room = plan.rooms.find((r) => r.id === moved.swing!.into);
      if (wall && room) {
        const [ux, uy] = directionFromStart(wall);
        const beside = [1, -1].some((k) => inside([centre[0] - uy * 20 * k, centre[1] + ux * 20 * k], room.polygon));
        if (!beside) delete moved.swing;
      }
    }
    return moved;
  });
}

/** Sets the width, shifting the centre along its wall when the new width would overhang an end. */
export function resizeOpening(plan: Plan, index: number, width: number): Plan {
  return withOpening(plan, index, (o) => {
    const wall = planWalls(plan).find((w) => fitsOnSegment(o.at, o.width, w));
    const at = (wall && projectOnWall(o.at, width, wall)) || o.at;
    return { ...o, width, at };
  });
}

export function setSwing(plan: Plan, index: number, swing: Opening['swing'] | undefined): Plan {
  return withOpening(plan, index, (o) => {
    const { swing: _old, ...rest } = o;
    return swing ? { ...rest, swing: { ...swing } } : rest;
  });
}

export function setContact(plan: Plan, index: number, entity: string | undefined): Plan {
  return withOpening(plan, index, (o) => {
    const { contact: _old, ...rest } = o;
    return entity ? { ...rest, contact: entity } : rest;
  });
}

export function deleteOpening(plan: Plan, index: number): Plan {
  if (!plan.openings?.[index]) throw new Error(`no opening ${index}`);
  return { ...plan, openings: plan.openings.filter((_, i) => i !== index) };
}

function roomEdges(plan: Plan, room: string): Segment[] {
  const r = plan.rooms.find((x) => x.id === room);
  if (!r) throw new Error(`no room "${room}"`);
  return edges(r.polygon);
}

/** Centre of the heater on the edge of `room` nearest to `at` within `radiusCm`, else an error. */
export function addHeater(plan: Plan, at: Point, width: number, room: string, radiusCm: number): { plan: Plan; index: number } | { error: 'no edge within reach' } {
  const centre = nearestOnSegments(roomEdges(plan, room), at, width, radiusCm);
  if (!centre) return { error: 'no edge within reach' };
  const heaters = [...(plan.heaters ?? []), { at: centre, width, room }];
  return { plan: { ...plan, heaters }, index: heaters.length - 1 };
}

function withHeater(plan: Plan, index: number, change: (h: Heater) => Heater): Plan {
  if (!plan.heaters?.[index]) throw new Error(`no heater ${index}`);
  return { ...plan, heaters: plan.heaters.map((h, i) => (i === index ? change(h) : h)) };
}

/** Slides the heater to the nearest edge of its room within `radiusCm` of `at`; stays put when none is in reach. */
export function moveHeater(plan: Plan, index: number, at: Point, radiusCm: number): Plan {
  const h = plan.heaters?.[index];
  if (!h) throw new Error(`no heater ${index}`);
  const centre = nearestOnSegments(roomEdges(plan, h.room), at, h.width, radiusCm);
  return centre ? withHeater(plan, index, (old) => ({ ...old, at: centre })) : plan;
}

/** Sets the width, shifting the centre along its edge when the new width would overhang an end. */
export function resizeHeater(plan: Plan, index: number, width: number): Plan {
  return withHeater(plan, index, (h) => {
    const edge = roomEdges(plan, h.room).find((e) => fitsOnSegment(h.at, h.width, e));
    const at = (edge && projectOnWall(h.at, width, edge)) || h.at;
    return { ...h, width, at };
  });
}

export function setHeaterEntity(plan: Plan, index: number, entity: string | undefined): Plan {
  return withHeater(plan, index, (h) => {
    const { entity: _old, ...rest } = h;
    return entity ? { ...rest, entity } : rest;
  });
}

export function deleteHeater(plan: Plan, index: number): Plan {
  if (!plan.heaters?.[index]) throw new Error(`no heater ${index}`);
  return { ...plan, heaters: plan.heaters.filter((_, i) => i !== index) };
}

/** Fixes the thermostat chip's anchor in cm inside the heater's room; without a label the chip starts at the shape's centre. */
export function setHeaterLabel(plan: Plan, index: number, label: Point | undefined): Plan {
  return withHeater(plan, index, (h) => {
    const { label: _old, ...rest } = h;
    return label ? { ...rest, label } : rest;
  });
}

/** One position per entity: an existing device of the entity is replaced in place. */
export function placeDevice(plan: Plan, entity: string, kind: DeviceKind, position: Point, rotation?: number): Plan {
  const device: Device = { entity, kind, position: [position[0], position[1]], ...(rotation === undefined ? {} : { rotation }) };
  const devices = plan.devices ?? [];
  const at = devices.findIndex((d) => d.entity === entity);
  return { ...plan, devices: at < 0 ? [...devices, device] : devices.map((d, i) => (i === at ? device : d)) };
}

export function moveDevice(plan: Plan, entity: string, position: Point): Plan {
  if (!plan.devices?.some((d) => d.entity === entity)) throw new Error(`no device "${entity}"`);
  return { ...plan, devices: plan.devices.map((d) => (d.entity === entity ? { ...d, position: [position[0], position[1]] as Point } : d)) };
}

export function removeDevice(plan: Plan, entity: string): Plan {
  return { ...plan, devices: (plan.devices ?? []).filter((d) => d.entity !== entity) };
}

const round = (v: number): number => Math.round(v * 10) / 10;

/**
 * Scales every coordinate and length about (0, 0), rounded to 0.1 cm; the backdrop's scale
 * (cm per pixel) is scaled by the same factor and left unrounded.
 * [impl->dsn~editor-scale~1]
 */
export function scalePlan(plan: Plan, factor: number): Plan {
  const pt = (p: Point): Point => [round(p[0] * factor), round(p[1] * factor)];
  const space = <T extends Space>(s: T): T => ({ ...s, polygon: s.polygon.map(pt) });
  const next: Plan = { ...plan, rooms: plan.rooms.map(space) };
  if (plan.outdoor) next.outdoor = plan.outdoor.map(space);
  if (plan.walls) next.walls = plan.walls.map((w) => ({ from: pt(w.from), to: pt(w.to) }));
  if (plan.openings) next.openings = plan.openings.map((o) => ({ ...o, at: pt(o.at), width: round(o.width * factor) }));
  if (plan.heaters) next.heaters = plan.heaters.map((h) => ({ ...h, at: pt(h.at), width: round(h.width * factor), ...(h.label ? { label: pt(h.label) } : {}) }));
  if (plan.devices) next.devices = plan.devices.map((d) => ({ ...d, position: pt(d.position) }));
  if (plan.backdrop) next.backdrop = { ...plan.backdrop, at: [plan.backdrop.at[0] * factor, plan.backdrop.at[1] * factor], cmPerPx: plan.backdrop.cmPerPx * factor };
  return next;
}

/** Moves every coordinate by `delta`: rooms, outdoor areas, walls, openings, heaters, devices and the backdrop's corner. [impl->dsn~editor-drawing~2] */
export function translatePlan(plan: Plan, delta: Point): Plan {
  const [dx, dy] = delta;
  const mv = (p: Point): Point => [p[0] + dx, p[1] + dy];
  const space = <T extends Space>(s: T): T => ({ ...s, polygon: s.polygon.map(mv) });
  const next: Plan = { ...plan, rooms: plan.rooms.map(space) };
  if (plan.outdoor) next.outdoor = plan.outdoor.map(space);
  if (plan.walls) next.walls = plan.walls.map((w) => ({ ...w, from: mv(w.from), to: mv(w.to) }));
  if (plan.openings) next.openings = plan.openings.map((o) => ({ ...o, at: mv(o.at) }));
  if (plan.heaters) next.heaters = plan.heaters.map((h) => ({ ...h, at: mv(h.at), ...(h.label ? { label: mv(h.label) } : {}) }));
  if (plan.devices) next.devices = plan.devices.map((d) => ({ ...d, position: mv(d.position) }));
  if (plan.backdrop) next.backdrop = { ...plan.backdrop, at: mv(plan.backdrop.at) };
  return next;
}

export function setBackdrop(plan: Plan, backdrop: Backdrop | undefined): Plan {
  const { backdrop: _old, ...rest } = plan;
  return backdrop ? { ...rest, backdrop: { ...backdrop } } : rest;
}

/** Undo and redo over whole plans; edits share structure, so 200 steps stay cheap. */
export class History {
  #past: Plan[] = [];
  #future: Plan[] = [];
  plan: Plan;

  constructor(initial: Plan) {
    this.plan = initial;
  }

  get canUndo(): boolean {
    return this.#past.length > 0;
  }

  get canRedo(): boolean {
    return this.#future.length > 0;
  }

  /** Makes `next` current; an identical object is no step. Drops the redo branch. */
  apply(next: Plan): void {
    if (next === this.plan) return;
    this.#past.push(this.plan);
    if (this.#past.length > MAX_UNDO) this.#past.shift();
    this.#future = [];
    this.plan = next;
  }

  undo(): void {
    const prev = this.#past.pop();
    if (!prev) return;
    this.#future.push(this.plan);
    this.plan = prev;
  }

  redo(): void {
    const next = this.#future.pop();
    if (!next) return;
    this.#past.push(this.plan);
    this.plan = next;
  }
}

/** Kind of device an entity becomes, or undefined when it has none (a door contact is an opening's contact). */
export function entityKind(entityId: string, deviceClass?: string): DeviceKind | undefined {
  const domain = entityId.split('.')[0]!;
  if (domain === 'sensor') {
    return deviceClass && ['temperature', 'humidity', 'power', 'energy'].includes(deviceClass) ? (deviceClass as DeviceKind) : undefined;
  }
  if (domain === 'binary_sensor') {
    return deviceClass && ['occupancy', 'motion', 'presence'].includes(deviceClass) ? 'occupancy' : undefined;
  }
  const kinds = (Object.keys(DEVICE_KINDS) as DeviceKind[]).filter((k) => (DEVICE_KINDS[k] as readonly string[]).includes(domain));
  return kinds.length === 1 ? kinds[0] : undefined;
}

/**
 * Entities that have a device kind and appear in the plan neither as a device nor as an opening contact.
 * [impl->dsn~editor-entity-picker~2]
 */
export function unplaced<T extends { entity_id: string; device_class?: string }>(plan: Plan, entities: readonly T[]): T[] {
  const used = new Set(planEntities(plan));
  return entities.filter((e) => !used.has(e.entity_id) && entityKind(e.entity_id, e.device_class) !== undefined);
}

export interface Problem {
  path: string;
  message: string;
  at?: Point;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPoint = (v: unknown): v is Point => Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);

/** validatePlan's error lines as records, each with the point the path names when it has one. */
export function problems(plan: Plan): Problem[] {
  const result = validatePlan(plan);
  if (result.ok) return [];
  return result.errors.map((line): Problem => {
    const cut = line.indexOf(': ');
    const path = cut < 0 ? line : line.slice(0, cut);
    const message = cut < 0 ? '' : line.slice(cut + 2);
    const m = /^plan\.(rooms|outdoor|devices|openings|heaters)\[(\d+)\]/.exec(path);
    let at: Point | undefined;
    if (m) {
      const item = (plan[m[1] as 'rooms' | 'outdoor' | 'devices' | 'openings' | 'heaters'] as unknown[] | undefined)?.[Number(m[2])] as Record<string, unknown> | undefined;
      if (m[1] === 'devices' || m[1] === 'openings' || m[1] === 'heaters') {
        const p = item?.[m[1] === 'devices' ? 'position' : 'at'];
        if (isPoint(p)) at = p;
      } else if (Array.isArray(item?.polygon) && item.polygon.length >= 3 && item.polygon.every(isPoint)) {
        const c = centroid(item.polygon);
        if (isPoint(c)) at = c;
      }
    }
    return at ? { path, message, at } : { path, message };
  });
}
