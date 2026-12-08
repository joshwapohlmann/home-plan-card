/**
 * Floor plan of the home, stored in the card's config (dashboard YAML).
 * Units are cm; the origin is the plan's top-left corner, x grows to the right, y downwards.
 * Each device's position is stored here, bound to its entity; Home Assistant areas carry none.
 * [impl->dsn~positions-in-the-plan~1]
 */
import {
  EPS,
  directionFromStart,
  inside,
  fitsOnSegment,
  insideOrOnBoundary,
  edges,
  overlap,
  selfIntersects,
  signedArea,
  wallsFromPolygons,
  type Point,
  type Segment,
} from './geometry.ts';

export type { Point } from './geometry.ts';

export interface Room {
  id: string;
  name: string;
  /** Home Assistant area id of the room. */
  area?: string;
  polygon: Point[];
}

/** Balcony, terrace or garden: drawn, but contributes no walls. */
export interface OutdoorArea {
  id: string;
  name: string;
  area?: string;
  polygon: Point[];
}

export interface Wall {
  from: Point;
  to: Point;
}

export type OpeningKind = 'door' | 'window';

/** Door or window on a wall, centred on `at`. */
export interface Opening {
  kind: OpeningKind;
  at: Point;
  width: number;
  /** binary_sensor reporting the opening as open. */
  contact?: string;
  /**
   * Doors only: hinge end and the room the leaf swings into. The start is the end nearer the plan's
   * top-left (smaller x, or smaller y on a vertical wall). Without it the hinge is at the start
   * and the door swings into a room rather than outdoors, the smaller of two rooms.
   */
  swing?: { hinge: 'start' | 'end'; into: string };
}

/** Radiator against a room's wall, centred on `at` on an edge of the room `room`, `width` cm along the edge. */
export interface Heater {
  at: Point;
  width: number;
  /** Id of a room of the plan. */
  room: string;
  /** climate entity switched by the heater. */
  entity?: string;
  /** Fixed anchor of the thermostat chip in cm, inside the heater's room; without it the chip starts at the shape's centre. */
  label?: Point;
}

/** Device kinds and the entity domains each accepts. */
export const DEVICE_KINDS = {
  light: ['light'],
  scene: ['scene'],
  climate: ['climate'],
  temperature: ['sensor'],
  humidity: ['sensor'],
  occupancy: ['binary_sensor'],
  plug: ['switch'],
  power: ['sensor'],
  energy: ['sensor'],
  camera: ['camera'],
} as const satisfies Record<string, readonly string[]>;

export type DeviceKind = keyof typeof DEVICE_KINDS;

export interface Device {
  entity: string;
  kind: DeviceKind;
  position: Point;
  /** Degrees clockwise. */
  rotation?: number;
}

/** Picture under the plan in the editor: top-left corner, scale, turn in degrees clockwise, opacity 0 to 1. The card's viewer ignores it. */
export interface Backdrop {
  at: Point;
  cmPerPx: number;
  rotation: number;
  opacity: number;
}

export interface Plan {
  rooms: Room[];
  outdoor?: OutdoorArea[];
  /** Explicit walls; when absent, the walls are derived from the room edges. */
  walls?: Wall[];
  openings?: Opening[];
  heaters?: Heater[];
  devices?: Device[];
  /** Preferred quarter turn among turns that fit the card equally well. */
  orientation?: 0 | 90 | 180 | 270;
  backdrop?: Backdrop;
}

export type Validation = { ok: true; plan: Plan } | { ok: false; errors: string[] };

const ID = /^[a-z0-9_-]+$/;
const AREA_ID = /^[a-z0-9_]+$/;
const ENTITY_ID = /^([a-z0-9_]+)\.[a-z0-9_]+$/;

/** Walls of the plan: the explicit ones, else the union of the room edges. */
export function planWalls(plan: Plan): Segment[] {
  return plan.walls ?? wallsFromPolygons(plan.rooms.map((r) => r.polygon));
}

/** Entity ids the plan refers to, in plan order. */
export function planEntities(plan: Plan): string[] {
  return [
    ...(plan.devices ?? []).map((d) => d.entity),
    ...(plan.openings ?? []).flatMap((o) => (o.contact ? [o.contact] : [])),
    ...(plan.heaters ?? []).flatMap((h) => (h.entity ? [h.entity] : [])),
  ];
}

/** Checks an untrusted value (parsed card config) against the plan schema. */
export function validatePlan(input: unknown): Validation {
  const errors: string[] = [];
  const err = (path: string, message: string) => errors.push(`${path}: ${message}`);

  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);

  const object = (v: unknown, path: string, required: string[], optional: string[]): v is Record<string, unknown> => {
    if (!isObject(v)) {
      err(path, 'must be a mapping');
      return false;
    }
    for (const key of required) if (!(key in v)) err(path, `missing "${key}"`);
    for (const key of Object.keys(v)) {
      if (!required.includes(key) && !optional.includes(key)) err(path, `unknown key "${key}"`);
    }
    return true;
  };

  const string = (v: unknown, path: string, pattern?: RegExp): v is string => {
    if (typeof v !== 'string' || v === '') return (err(path, 'must be a non-empty string'), false);
    if (pattern && !pattern.test(v)) return (err(path, `"${v}" does not match ${pattern}`), false);
    return true;
  };

  const number = (v: unknown, path: string, min?: number, exclusive = false): v is number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return (err(path, 'must be a finite number'), false);
    if (min !== undefined && (exclusive ? v <= min : v < min)) {
      return (err(path, `must be ${exclusive ? 'greater than' : 'at least'} ${min}`), false);
    }
    return true;
  };

  const point = (v: unknown, path: string): v is Point => {
    if (!Array.isArray(v) || v.length !== 2) return (err(path, 'must be [x, y]'), false);
    const x = number(v[0], `${path}[0]`, 0);
    const y = number(v[1], `${path}[1]`, 0);
    return x && y;
  };

  const entity = (v: unknown, path: string, domains: readonly string[]): v is string => {
    if (!string(v, path, ENTITY_ID)) return false;
    const domain = ENTITY_ID.exec(v)![1]!;
    if (!domains.includes(domain)) return (err(path, `domain "${domain}" must be one of ${domains.join(', ')}`), false);
    return true;
  };

  const list = (v: unknown, path: string): v is unknown[] => {
    if (!Array.isArray(v)) return (err(path, 'must be a list'), false);
    return true;
  };

  const polygon = (v: unknown, path: string): v is Point[] => {
    if (!list(v, path)) return false;
    if (v.length < 3) return (err(path, 'needs at least 3 points'), false);
    if (!v.map((p, i) => point(p, `${path}[${i}]`)).every(Boolean)) return false;
    const pts = v as Point[];
    if (Math.abs(signedArea(pts)) < EPS) return (err(path, 'has no area'), false);
    if (selfIntersects(pts)) return (err(path, 'edges cross or touch'), false);
    return true;
  };

  const ids = new Set<string>();
  const space = (v: unknown, path: string): boolean => {
    if (!object(v, path, ['id', 'name', 'polygon'], ['area'])) return false;
    let ok = string(v.id, `${path}.id`, ID);
    if (ok && ids.has(v.id as string)) ok = (err(`${path}.id`, `duplicate id "${v.id}"`), false);
    if (ok) ids.add(v.id as string);
    ok = string(v.name, `${path}.name`) && ok;
    if ('area' in v) ok = string(v.area, `${path}.area`, AREA_ID) && ok;
    return polygon(v.polygon, `${path}.polygon`) && ok;
  };

  if (!object(input, 'plan', ['rooms'], ['outdoor', 'walls', 'openings', 'heaters', 'devices', 'orientation', 'backdrop'])) return { ok: false, errors };
  if ('orientation' in input && ![0, 90, 180, 270].includes(input.orientation as number)) {
    err('plan.orientation', 'must be 0, 90, 180 or 270');
  }

  // [impl->dsn~editor-backdrop~1]
  if ('backdrop' in input && object(input.backdrop, 'plan.backdrop', ['at', 'cmPerPx', 'rotation', 'opacity'], [])) {
    const b = input.backdrop as Record<string, unknown>;
    if (!Array.isArray(b.at) || b.at.length !== 2) err('plan.backdrop.at', 'must be [x, y]');
    else b.at.forEach((c, i) => number(c, `plan.backdrop.at[${i}]`));
    number(b.cmPerPx, 'plan.backdrop.cmPerPx', 0, true);
    number(b.rotation, 'plan.backdrop.rotation');
    if (number(b.opacity, 'plan.backdrop.opacity', 0) && (b.opacity as number) > 1) err('plan.backdrop.opacity', 'must be at most 1');
  }

  let spacesOk = false;
  if (list(input.rooms, 'plan.rooms')) {
    // An empty plan is valid: the editor starts from one. [impl->dsn~editor-visual-editor~1]
    spacesOk = input.rooms.map((r, i) => space(r, `plan.rooms[${i}]`)).every(Boolean);
  }
  if ('outdoor' in input && list(input.outdoor, 'plan.outdoor')) {
    spacesOk = input.outdoor.map((o, i) => space(o, `plan.outdoor[${i}]`)).every(Boolean) && spacesOk;
  }

  let wallsOk = true;
  if ('walls' in input) {
    wallsOk = list(input.walls, 'plan.walls');
    if (wallsOk) {
      for (const [i, w] of (input.walls as unknown[]).entries()) {
        const path = `plan.walls[${i}]`;
        if (!object(w, path, ['from', 'to'], [])) {
          wallsOk = false;
          continue;
        }
        const ends = point(w.from, `${path}.from`) && point(w.to, `${path}.to`);
        if (ends && (w.from as Point)[0] === (w.to as Point)[0] && (w.from as Point)[1] === (w.to as Point)[1]) {
          err(path, 'has zero length');
          wallsOk = false;
        }
        wallsOk = ends && wallsOk;
      }
    }
  }

  // Geometry checks against walls and spaces need the shapes themselves to be valid.
  const shaped = spacesOk && wallsOk;
  const plan = input as unknown as Plan;
  const walls = shaped ? planWalls(plan) : [];
  const spaces = shaped ? [...plan.rooms, ...(plan.outdoor ?? [])] : [];

  // Rooms and outdoor areas may share edges and corners, never area.
  const spacePath = (i: number) =>
    i < plan.rooms.length ? `plan.rooms[${i}]` : `plan.outdoor[${i - plan.rooms.length}]`;
  for (let i = 0; i < spaces.length; i++) {
    for (let j = i + 1; j < spaces.length; j++) {
      if (overlap(spaces[i]!.polygon, spaces[j]!.polygon)) err(spacePath(j), `overlaps "${spaces[i]!.id}"`);
    }
  }

  const contacts = new Set<string>();
  if ('openings' in input && list(input.openings, 'plan.openings')) {
    for (const [i, o] of input.openings.entries()) {
      const path = `plan.openings[${i}]`;
      if (!object(o, path, ['kind', 'at', 'width'], ['contact', 'swing'])) continue;
      let ok = true;
      if (o.kind !== 'door' && o.kind !== 'window') ok = (err(`${path}.kind`, 'must be "door" or "window"'), false);
      ok = point(o.at, `${path}.at`) && ok;
      ok = number(o.width, `${path}.width`, 0, true) && ok;
      if ('contact' in o && entity(o.contact, `${path}.contact`, ['binary_sensor'])) {
        if (contacts.has(o.contact as string)) err(`${path}.contact`, `"${o.contact}" is used twice`);
        contacts.add(o.contact as string);
      }
      const wall = ok && shaped ? walls.find((w) => fitsOnSegment(o.at as Point, o.width as number, w)) : undefined;
      if (ok && shaped && !wall) err(path, 'does not lie on a wall with room for its width');
      if ('swing' in o) {
        const sp = `${path}.swing`;
        if (o.kind !== 'door') err(sp, 'applies to doors only');
        else if (object(o.swing, sp, ['hinge', 'into'], [])) {
          const swing = o.swing as Record<string, unknown>;
          if (swing.hinge !== 'start' && swing.hinge !== 'end') err(`${sp}.hinge`, 'must be "start" or "end"');
          if (string(swing.into, `${sp}.into`)) {
            const room = Array.isArray(input.rooms) ? (input.rooms as Room[]).find((r) => r?.id === swing.into) : undefined;
            if (!room) err(`${sp}.into`, `no room "${swing.into}"`);
            else if (wall) {
              const [ux, uy] = directionFromStart(wall);
              const at = o.at as Point;
              const sides = [1, -1].map((k): Point => [at[0] - uy * 20 * k, at[1] + ux * 20 * k]);
              if (!sides.some((p) => inside(p, room.polygon))) err(`${sp}.into`, `room "${swing.into}" is on neither side of the door`);
            }
          }
        }
      }
    }
  }

  const entities = new Set<string>();
  if ('devices' in input && list(input.devices, 'plan.devices')) {
    for (const [i, d] of input.devices.entries()) {
      const path = `plan.devices[${i}]`;
      if (!object(d, path, ['entity', 'kind', 'position'], ['rotation'])) continue;
      const kindOk = typeof d.kind === 'string' && Object.hasOwn(DEVICE_KINDS, d.kind);
      if (!kindOk) err(`${path}.kind`, `must be one of ${Object.keys(DEVICE_KINDS).join(', ')}`);
      if (kindOk && entity(d.entity, `${path}.entity`, DEVICE_KINDS[d.kind as DeviceKind])) {
        if (entities.has(d.entity as string)) err(`${path}.entity`, `"${d.entity}" is placed twice`);
        entities.add(d.entity as string);
      }
      if ('rotation' in d) number(d.rotation, `${path}.rotation`);
      if (point(d.position, `${path}.position`) && shaped) {
        if (!spaces.some((s) => insideOrOnBoundary(d.position as Point, s.polygon))) {
          err(`${path}.position`, 'lies outside every room and outdoor area');
        }
      }
    }
  }

  if ('heaters' in input && list(input.heaters, 'plan.heaters')) {
    for (const [i, h] of input.heaters.entries()) {
      const path = `plan.heaters[${i}]`;
      if (!object(h, path, ['at', 'width', 'room'], ['entity', 'label'])) continue;
      let ok = point(h.at, `${path}.at`);
      ok = number(h.width, `${path}.width`, 0, true) && ok;
      const roomOk = string(h.room, `${path}.room`);
      const room = roomOk && Array.isArray(input.rooms) ? (input.rooms as Room[]).find((r) => r?.id === h.room) : undefined;
      if (roomOk && !room) err(`${path}.room`, `no room "${h.room}"`);
      if ('label' in h && point(h.label, `${path}.label`) && room && shaped && !inside(h.label as Point, room.polygon)) {
        err(`${path}.label`, `lies outside room "${room.id}"`);
      }
      if ('entity' in h && entity(h.entity, `${path}.entity`, ['climate'])) {
        if (entities.has(h.entity as string)) err(`${path}.entity`, `"${h.entity}" is placed twice`);
        entities.add(h.entity as string);
      }
      if (ok && room && shaped && !edges(room.polygon).some((e) => fitsOnSegment(h.at as Point, h.width as number, e))) {
        err(path, `does not lie on an edge of room "${room.id}" with room for its width`);
      }
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, plan };
}
