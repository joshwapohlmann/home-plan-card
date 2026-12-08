/**
 * Entities the picker lists, from Home Assistant's states and its entity, device and area
 * registries: each entity whose domain and device class give a device kind, with its area (its
 * own, else its device's) and whether the plan already places it. Grouped by area, the selected
 * room's area first, filtered by kind and text. [impl->dsn~editor-entity-picker~2]
 */
import type { DeviceKind, Plan } from '../plan.ts';
import { entityKind, unplaced } from './model.ts';

/** The registry parts of Home Assistant's `hass` object the picker reads. */
export interface Registries {
  states: Record<string, { attributes: Record<string, unknown> } | undefined>;
  entities?: Record<string, { entity_id: string; device_id?: string | null; area_id?: string | null; hidden?: boolean }>;
  devices?: Record<string, { id: string; area_id?: string | null }>;
  areas?: Record<string, { area_id: string; name: string }>;
}

export interface EntityItem {
  entity: string;
  name: string;
  kind: DeviceKind;
  area?: string;
  placed: boolean;
}

export interface EntityGroup {
  area?: string;
  name: string;
  items: EntityItem[];
}

/** Area of an entity: its own registry area, else its device's area. */
export function areaOf(hass: Registries, entity: string): string | undefined {
  const e = hass.entities?.[entity];
  return e?.area_id ?? (e?.device_id ? (hass.devices?.[e.device_id]?.area_id ?? undefined) : undefined);
}

const deviceClass = (hass: Registries, entity: string): string | undefined => {
  const c = hass.states[entity]?.attributes.device_class;
  return typeof c === 'string' ? c : undefined;
};

/** Every entity with a device kind, sorted by name; `placed` is true when the plan uses it as a device or contact. */
export function entityItems(hass: Registries, plan: Plan): EntityItem[] {
  const all = Object.keys(hass.states).map((entity_id) => ({ entity_id, device_class: deviceClass(hass, entity_id) }));
  const open = new Set(unplaced(plan, all).map((e) => e.entity_id));
  const items: EntityItem[] = [];
  for (const { entity_id, device_class } of all) {
    if (hass.entities?.[entity_id]?.hidden) continue;
    const kind = entityKind(entity_id, device_class);
    if (!kind) continue;
    const name = hass.states[entity_id]?.attributes.friendly_name;
    const area = areaOf(hass, entity_id);
    items.push({ entity: entity_id, name: typeof name === 'string' ? name : entity_id, kind, ...(area ? { area } : {}), placed: !open.has(entity_id) });
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

/** Binary sensors a door or window can take as its contact: device class door, window, garage_door or opening. */
export function contactItems(hass: Registries): { entity: string; name: string; area?: string }[] {
  return Object.keys(hass.states)
    .filter((e) => e.startsWith('binary_sensor.') && ['door', 'window', 'garage_door', 'opening'].includes(deviceClass(hass, e) ?? ''))
    .map((entity) => {
      const name = hass.states[entity]?.attributes.friendly_name;
      const area = areaOf(hass, entity);
      return { entity, name: typeof name === 'string' ? name : entity, ...(area ? { area } : {}) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Items matching the kind and the text (in name or entity id, any case), grouped by area: the first area leads, then by name, "No area" last. */
export function groupItems<T extends { entity: string; name: string; area?: string; kind?: DeviceKind }>(
  hass: Registries,
  items: readonly T[],
  filter: { text?: string; kind?: DeviceKind; firstArea?: string },
): { area?: string; name: string; items: T[] }[] {
  const text = filter.text?.trim().toLowerCase() ?? '';
  const groups = new Map<string, T[]>();
  for (const it of items) {
    if (filter.kind && it.kind !== filter.kind) continue;
    if (text && !it.name.toLowerCase().includes(text) && !it.entity.includes(text)) continue;
    const key = it.area ?? '';
    groups.set(key, [...(groups.get(key) ?? []), it]);
  }
  const name = (area: string) => (area ? (hass.areas?.[area]?.name ?? area) : 'No area');
  const rank = (area: string) => (area === (filter.firstArea ?? '\0') ? 0 : area ? 1 : 2);
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || name(a).localeCompare(name(b)))
    .map(([area, list]) => ({ ...(area ? { area } : {}), name: name(area), items: list }));
}

/** Number of listed entities the plan does not place yet. */
export const unplacedCount = (items: readonly EntityItem[]): number => items.filter((i) => !i.placed).length;

/** Entities the toolbar's Devices badge counts: those the list shows and the plan does not place. [impl->dsn~editor-entity-picker~2] */
export const unplacedTotal = (hass: Registries, plan: Plan): number => unplacedCount(entityItems(hass, plan));
