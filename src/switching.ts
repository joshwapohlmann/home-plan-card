/**
 * Switching an item from the plan: which service call a hold or double tap makes for an entity,
 * and the tap, double tap and hold classification, driven by timestamps (no timers) so it is
 * testable. [impl->dsn~hold-to-switch~2]
 */
import { DOUBLE_TAP_MS, DOUBLE_TAP_PX, TAP_SLOP } from './view.ts';
import type { EntityState } from './views.ts';

/** A pointer held this long, moving less than HOLD_PX, acts on the item. */
export const HOLD_MS = 500;
export const HOLD_PX = 10;
/** The ring around the marker fills from this time into a hold until HOLD_MS. */
export const RING_MS = 150;

export interface ServiceCall {
  domain: string;
  service: string;
  data: Record<string, unknown>;
}

/** Entities `<domain>.toggle` switches. */
const TOGGLED: ReadonlySet<string> = new Set(['light', 'switch', 'fan', 'input_boolean']);

/**
 * The call a hold or double tap makes, or 'settings' for an item that is not switchable (or whose
 * state is missing or unavailable). `lastMode` is the last non-off hvac_mode seen for a climate entity.
 */
export function switchCall(entity: string, state: EntityState | undefined, lastMode?: string): ServiceCall | 'settings' {
  const domain = entity.split('.')[0]!;
  if (!state || state.state === 'unavailable') return 'settings';
  if (TOGGLED.has(domain)) return { domain, service: 'toggle', data: { entity_id: entity } };
  if (domain === 'scene') return { domain, service: 'turn_on', data: { entity_id: entity } };
  if (domain === 'climate') {
    if (state.state !== 'off') return { domain, service: 'set_hvac_mode', data: { entity_id: entity, hvac_mode: 'off' } };
    const modes = Array.isArray(state.attributes.hvac_modes) ? (state.attributes.hvac_modes as string[]) : [];
    const mode = lastMode && lastMode !== 'off' ? lastMode : modes.includes('heat') ? 'heat' : modes.find((m) => m !== 'off');
    return mode ? { domain, service: 'set_hvac_mode', data: { entity_id: entity, hvac_mode: mode } } : 'settings';
  }
  return 'settings';
}

/** What the card does after a pointer event. */
export type Effect =
  | { type: 'select'; key: string }
  | { type: 'clear' }
  /** Clear the selection after DOUBLE_TAP_MS unless another effect arrives first. */
  | { type: 'clear-later'; ms: number }
  | { type: 'act'; key: string };

/**
 * One pointer on an item or on empty plan. A tap on an unselected item selects it; a tap on the
 * selected item clears it later, unless a second tap follows (which acts instead); a tap on empty
 * plan clears. A hold (HOLD_MS, under HOLD_PX of movement) acts and its pointer-up is no tap. A
 * second pointer, or movement of HOLD_PX, cancels the hold; movement of TAP_SLOP or a second
 * pointer makes the contact no tap.
 */
export class ItemGesture {
  private pointers = new Set<number>();
  private start?: { x: number; y: number; t: number; key?: string };
  private dead = false;
  private noTap = false;
  private fired = false;
  private last?: { key: string; x: number; y: number; t: number };

  /** True while a hold may still come: one pointer on an item, within bounds, not yet fired. */
  get holding(): boolean {
    return !!this.start?.key && !this.dead && !this.fired && this.pointers.size === 1;
  }

  down(id: number, x: number, y: number, t: number, key?: string): void {
    if (this.pointers.size === 0) {
      this.start = { x, y, t, key };
      this.dead = false;
      this.noTap = false;
      this.fired = false;
    } else {
      this.dead = true;
      this.noTap = true;
    }
    this.pointers.add(id);
  }

  move(id: number, x: number, y: number): void {
    if (!this.start || !this.pointers.has(id) || this.pointers.size !== 1) return;
    const d = Math.hypot(x - this.start.x, y - this.start.y);
    if (d >= HOLD_PX) this.dead = true;
    if (d >= TAP_SLOP) this.noTap = true;
  }

  /** The hold's timer fired at time t: the item to act on, once. */
  hold(t: number): Effect | undefined {
    if (!this.holding || t - this.start!.t < HOLD_MS) return undefined;
    this.fired = true;
    this.last = undefined;
    return { type: 'act', key: this.start!.key! };
  }

  /** Pointer up at t; `selected` is the key selected now. */
  up(id: number, x: number, y: number, t: number, selected?: string): Effect[] {
    if (!this.pointers.delete(id)) return [];
    const s = this.start;
    if (this.pointers.size > 0 || !s) return [];
    this.start = undefined;
    if (this.fired || this.noTap || this.dead || Math.hypot(x - s.x, y - s.y) >= TAP_SLOP) {
      if (this.fired || this.noTap) this.last = undefined;
      return [];
    }
    if (!s.key) {
      this.last = undefined;
      return [{ type: 'clear' }];
    }
    const prev = this.last;
    if (prev && prev.key === s.key && t - prev.t < DOUBLE_TAP_MS && Math.hypot(x - prev.x, y - prev.y) < DOUBLE_TAP_PX) {
      this.last = undefined;
      return [{ type: 'act', key: s.key }];
    }
    this.last = { key: s.key, x, y, t };
    return selected === s.key ? [{ type: 'clear-later', ms: DOUBLE_TAP_MS }] : [{ type: 'select', key: s.key }];
  }

  cancel(): void {
    this.pointers.clear();
    this.start = undefined;
    this.last = undefined;
  }
}
