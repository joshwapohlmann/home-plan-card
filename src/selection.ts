/**
 * What is selected on the plan and what the action bar shows for it: name, state, and a toggle or
 * activate action for lights, switches and scenes. [impl->dsn~selection-action-bar~3]
 */
import type { Layout } from './layout.ts';
import { chipText, type Marker, type States } from './views.ts';

export type Selection = { type: 'marker'; key: string } | { type: 'opening'; index: number } | { type: 'heater'; index: number };

export interface SelectionInfo {
  /** Entity the details button opens; none for an opening without a contact. */
  entity?: string;
  name: string;
  state: string;
  action?: 'toggle' | 'activate';
}

const domain = (entity: string) => entity.split('.')[0]!;

export function sameSelection(a?: Selection, b?: Selection): boolean {
  if (!a || !b || a.type !== b.type) return false;
  return a.type === 'marker' ? a.key === (b as typeof a).key : a.index === (b as { index?: number }).index;
}

export function selectionInfo(sel: Selection, markers: readonly Marker[], layout: Layout, states: States): SelectionInfo | undefined {
  if (sel.type === 'heater') {
    // A heater with an entity is that thermostat: its name, its state as the thermostat chip shows it. [impl->dsn~heaters-on-walls~3]
    const entity = layout.heaters[sel.index]?.heater.entity;
    if (!entity) return undefined;
    const s = states[entity];
    const name = (s?.attributes.friendly_name as string | undefined) ?? entity;
    return { entity, name, state: s ? chipText({ kind: 'climate', entities: [entity] } as Marker, states) : 'not in Home Assistant' };
  }
  if (sel.type === 'opening') {
    const o = layout.openings[sel.index]?.opening;
    if (!o) return undefined;
    const kind = o.kind === 'door' ? 'Door' : 'Window';
    if (!o.contact) return { name: kind, state: 'no contact' };
    const s = states[o.contact];
    const name = (s?.attributes.friendly_name as string | undefined) ?? o.contact;
    const state = !s ? 'not in Home Assistant' : s.state === 'on' ? 'open' : s.state === 'off' ? 'closed' : s.state;
    return { entity: o.contact, name, state };
  }
  const m = markers.find((x) => x.key === sel.key);
  if (!m) return undefined;
  const entity = m.entities[0]!;
  const s = states[entity];
  const name = (s?.attributes.friendly_name as string | undefined) ?? entity;
  const unit = s?.attributes.unit_of_measurement;
  const state = !s ? 'not in Home Assistant' : m.type === 'chip' ? chipText(m, states) : `${s.state}${typeof unit === 'string' ? ` ${unit}` : ''}`;
  const d = domain(entity);
  const action = d === 'light' || d === 'switch' || d === 'fan' || d === 'input_boolean' ? 'toggle' : d === 'scene' ? 'activate' : undefined;
  return { entity, name, state, action };
}
