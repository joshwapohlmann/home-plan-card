/**
 * What each view shows: its device kinds as icons, value chips or camera thumbnails, and the texts
 * of the chips. [impl->dsn~view-contents~3]
 */
import { inside, type Point } from './geometry.ts';
import { centroid, type Layout } from './layout.ts';
import type { DeviceKind } from './plan.ts';

export type ViewName = 'light' | 'heating' | 'security' | 'energy';

export const VIEWS: readonly { name: ViewName; label: string; icon: string }[] = [
  { name: 'light', label: 'Light', icon: 'mdi:lightbulb-group' },
  { name: 'heating', label: 'Heating', icon: 'mdi:radiator' },
  { name: 'security', label: 'Security', icon: 'mdi:shield-home' },
  { name: 'energy', label: 'Energy', icon: 'mdi:flash' },
];

export const VIEW_KINDS: Record<ViewName, readonly DeviceKind[]> = {
  light: ['light', 'scene'],
  heating: ['climate', 'temperature', 'humidity'],
  security: ['camera'],
  energy: ['plug', 'power'],
};

/** Door and window contacts show their state in these views. */
export const CONTACT_VIEWS: ReadonlySet<ViewName> = new Set(['heating', 'security']);

export interface EntityState {
  state: string;
  attributes: Record<string, unknown>;
}
export type States = Record<string, EntityState | undefined>;

export interface Marker {
  key: string;
  type: 'icon' | 'chip' | 'camera';
  /** Kind of the first entity, which a tap acts on. */
  kind: DeviceKind;
  /** Entities shown, the one a tap acts on first. */
  entities: string[];
  position: Point;
  room?: string;
  /** Outdoor area, for markers in no room. */
  outdoor?: string;
  /** Slot among markers at the same position: 0 alone, else -1, 0, 1 ... spread sideways. */
  spread: number;
  /** Cameras: diagonal (±1, ±1) in plan axes from the camera to its thumbnail's centre. */
  toward?: [number, number];
  /** Index of the heater carrying this chip in `layout.heaters`; it selects and switches as that heater. */
  heater?: number;
}

/** Camera thumbnail size on screen, in px. */
export const THUMBNAIL: readonly [width: number, height: number] = [96, 54];
/** Plan scale assumed when keeping a thumbnail off openings, in px per cm. */
const THUMBNAIL_SCALE = 0.5;

/**
 * Diagonal for a camera's thumbnail: its centre inside the camera's own room or outdoor area, and
 * covering the fewest door and window openings at the assumed scale.
 */
export function cameraDirection(at: Point, layout: Layout, space?: string): [number, number] {
  const polygon = layout.spaces.find((s) => s.id === space)?.polygon;
  const [hw, hh] = [THUMBNAIL[0] / 2 / THUMBNAIL_SCALE, THUMBNAIL[1] / 2 / THUMBNAIL_SCALE];
  let best: [number, number] = [1, 1];
  let bestScore = Infinity;
  for (const d of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as [number, number][]) {
    const c: Point = [at[0] + d[0] * hw, at[1] + d[1] * hh];
    let score = polygon && !inside(c, polygon) ? 100 : 0;
    for (const o of layout.openings) {
      const r = o.opening.width / 2;
      if (Math.abs(o.opening.at[0] - c[0]) <= hw + r && Math.abs(o.opening.at[1] - c[1]) <= hh + r) score++;
    }
    if (score < bestScore) (best = d), (bestScore = score);
  }
  return best;
}

/** Pairs merged into one chip when they share a position: [first kind, second kind]. */
const PAIRS: readonly [DeviceKind, DeviceKind][] = [
  ['temperature', 'humidity'],
  ['plug', 'power'],
];
const CHIP_KINDS: ReadonlySet<DeviceKind> = new Set(['climate', 'temperature', 'humidity', 'power']);

export function markers(layout: Layout, view: ViewName): Marker[] {
  const kinds = VIEW_KINDS[view];
  const shown = layout.devices.filter((d) => kinds.includes(d.device.kind));
  const groups = new Map<string, typeof shown>();
  for (const d of shown) {
    const k = d.device.position.join();
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  const out: Marker[] = [];
  for (const group of groups.values()) {
    const rest = [...group];
    const here: Marker[] = [];
    for (const [a, b] of PAIRS) {
      for (;;) {
        const i = rest.findIndex((d) => d.device.kind === a);
        const j = rest.findIndex((d) => d.device.kind === b);
        if (i < 0 || j < 0) break;
        const [first, second] = [rest[i]!, rest[j]!];
        rest.splice(Math.max(i, j), 1);
        rest.splice(Math.min(i, j), 1);
        here.push({ key: first.device.entity, type: 'chip', kind: a, entities: [first.device.entity, second.device.entity], position: first.device.position, room: first.room, outdoor: first.outdoor, spread: 0 });
      }
    }
    for (const d of rest) {
      const type = d.device.kind === 'camera' ? 'camera' : CHIP_KINDS.has(d.device.kind) ? 'chip' : 'icon';
      const toward = type === 'camera' ? cameraDirection(d.device.position, layout, d.room ?? d.outdoor) : undefined;
      here.push({ key: d.device.entity, type, kind: d.device.kind, entities: [d.device.entity], position: d.device.position, room: d.room, outdoor: d.outdoor, spread: 0, toward });
    }
    here.forEach((m, i) => (m.spread = i - (here.length - 1) / 2));
    out.push(...here);
  }
  // A heater with a thermostat carries that thermostat's chip in the heating view, anchored at its
  // label or at the centre of its shape. The shape's centre is the cm rectangle's centroid: the
  // drawn depth follows the zoom, an anchor in the plan must not. [impl->dsn~heaters-on-walls~3]
  if (view === 'heating') {
    layout.heaters.forEach((h, i) => {
      const entity = h.heater.entity;
      if (!entity) return;
      out.push({
        key: `heater:${i}`,
        type: 'chip',
        kind: 'climate',
        entities: [entity],
        position: h.heater.label ?? centroid(h.rect),
        room: h.heater.room,
        spread: 0,
        heater: i,
      });
    });
  }
  return out;
}

const num = (s: EntityState | undefined): number | undefined => {
  const v = s ? Number(s.state) : NaN;
  return Number.isFinite(v) ? v : undefined;
};
const degrees = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(1)}°` : '–');

/** Text of a value chip from the states of its entities. */
export function chipText(m: Marker, states: States): string {
  const [a, b] = m.entities.map((e) => states[e]);
  switch (m.kind) {
    case 'climate': {
      const current = a?.attributes.current_temperature;
      const target = a?.attributes.temperature;
      return `${degrees(current)} → ${typeof target === 'number' ? `${target}°` : '–'}`;
    }
    case 'temperature':
      return degrees(num(a)) + (m.entities.length > 1 ? ` · ${num(b) === undefined ? '–' : `${Math.round(num(b)!)}%`}` : '');
    case 'humidity':
      return num(a) === undefined ? '–' : `${Math.round(num(a)!)}%`;
    case 'plug':
      return watts(num(b));
    case 'power':
      return watts(num(a));
    default:
      return a?.state ?? '–';
  }
}

const watts = (w: number | undefined) => (w === undefined ? '– W' : `${Math.round(w)} W`);

/** Sum of the power sensors placed in each room, in W. */
export function roomPower(layout: Layout, states: States): Map<string, number> {
  const totals = new Map<string, number>();
  for (const d of layout.devices) {
    if (d.device.kind !== 'power' || !d.room) continue;
    totals.set(d.room, (totals.get(d.room) ?? 0) + (num(states[d.device.entity]) ?? 0));
  }
  return totals;
}

/** Screen size in px a marker takes, for keeping markers inside the card. */
export function markerSize(m: Marker): [width: number, height: number] {
  // A camera's thumbnail sits beside its anchor on any diagonal: reserve both sides.
  if (m.type === 'camera') return [2 * THUMBNAIL[0] + 8, 2 * THUMBNAIL[1] + 8];
  if (m.type === 'icon') return [32, 32];
  return [m.kind === 'climate' ? 112 : 92, 28];
}
