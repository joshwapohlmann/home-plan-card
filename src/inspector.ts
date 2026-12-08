/**
 * The inspector column of a wide landscape card: the selection's attributes, 24 h history of its
 * main value, controls and buttons. Row and control extraction is pure; the Lit template follows.
 * [impl->dsn~inspector~1]
 */
import { html, nothing, svg, type TemplateResult } from 'lit';
import type { ServiceCall } from './switching.ts';
import type { EntityState, States } from './views.ts';

export const INSPECTOR_WIDTH = 320;
/** Card width from which the inspector replaces the action bar (landscape cards only). */
export const INSPECTOR_MIN_CARD = 900;

export interface Row {
  label: string;
  value: string;
}

/** A state object as Home Assistant sends it, with its timestamp. */
export type StampedState = EntityState & { last_changed?: string };

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
const unitOf = (s: EntityState) => (typeof s.attributes.unit_of_measurement === 'string' ? ` ${s.attributes.unit_of_measurement}` : '');
const domain = (e: string) => e.split('.')[0]!;

/** Attribute rows for the selected item; entities after the first (a plug's power sensor) add their value. */
export function inspectorRows(entities: readonly string[], states: States): Row[] {
  const rows: Row[] = [];
  const first = entities[0];
  const s = first ? states[first] : undefined;
  if (first && s) {
    const a = s.attributes;
    switch (domain(first)) {
      case 'light': {
        const b = num(a.brightness);
        if (s.state === 'on' && b !== undefined) rows.push({ label: 'Brightness', value: `${Math.round((b / 255) * 100)} %` });
        if (s.state === 'on' && Array.isArray(a.rgb_color)) rows.push({ label: 'Colour', value: `rgb(${(a.rgb_color as number[]).join(', ')})` });
        else if (s.state === 'on' && num(a.color_temp_kelvin) !== undefined) rows.push({ label: 'Colour', value: `${a.color_temp_kelvin} K` });
        break;
      }
      case 'climate': {
        const cur = num(a.current_temperature);
        const target = num(a.temperature);
        if (cur !== undefined) rows.push({ label: 'Current temperature', value: `${cur}°` });
        if (target !== undefined) rows.push({ label: 'Target temperature', value: `${target}°` });
        rows.push({ label: 'Mode', value: s.state });
        if (typeof a.hvac_action === 'string') rows.push({ label: 'Action', value: a.hvac_action });
        break;
      }
      case 'binary_sensor': {
        const dc = a.device_class;
        const contact = dc === 'door' || dc === 'window' || dc === 'opening' || dc === 'garage_door';
        rows.push({ label: contact ? 'Contact' : typeof dc === 'string' ? cap(dc) : 'State', value: contact ? (s.state === 'on' ? 'open' : s.state === 'off' ? 'closed' : s.state) : s.state });
        break;
      }
      case 'sensor':
        rows.push({ label: typeof a.device_class === 'string' ? cap(a.device_class) : 'Value', value: `${s.state}${unitOf(s)}` });
        break;
    }
  }
  for (const e of entities.slice(1)) {
    const x = states[e];
    if (!x) continue;
    const label = typeof x.attributes.device_class === 'string' ? cap(x.attributes.device_class) : ((x.attributes.friendly_name as string | undefined) ?? e);
    rows.push({ label, value: `${x.state}${unitOf(x)}` });
  }
  return rows;
}

/** How an item's main value is drawn: a climate's current temperature, a numeric state, or an on/off step line. */
export type HistoryKind = 'climate' | 'number' | 'step';

const ON_STATES = new Set(['on', 'open', 'opening', 'home', 'unlocked']);
const OFF_STATES = new Set(['off', 'closed', 'closing', 'not_home', 'locked']);
const STEP_DOMAINS = new Set(['light', 'switch', 'fan', 'input_boolean', 'binary_sensor', 'cover']);

export function historyKind(entity: string, s: EntityState | undefined): HistoryKind | undefined {
  if (!s) return undefined;
  if (domain(entity) === 'climate') return 'climate';
  if (num(s.state) !== undefined) return 'number';
  if (STEP_DOMAINS.has(domain(entity))) return 'step';
  return undefined;
}

/** The entity whose history is the item's main value: a climate, else the first numeric one, else the first on/off one. */
export function mainEntity(entities: readonly string[], states: States): string | undefined {
  const first = entities[0];
  if (first && domain(first) === 'climate' && states[first]) return first;
  return entities.find((e) => historyKind(e, states[e]) === 'number') ?? entities.find((e) => historyKind(e, states[e]) === 'step');
}

export interface Controls {
  light?: { brightness: number; colour?: string };
  climate?: { target?: number; step: number; modes: string[]; mode: string };
}

const COLOUR_MODES = ['hs', 'rgb', 'rgbw', 'rgbww', 'xy'];
const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

export function inspectorControls(entity: string, s: EntityState | undefined): Controls {
  if (!s || s.state === 'unavailable') return {};
  const a = s.attributes;
  if (domain(entity) === 'light') {
    const b = num(a.brightness);
    const modes = Array.isArray(a.supported_color_modes) ? (a.supported_color_modes as string[]) : [];
    const rgb = Array.isArray(a.rgb_color) ? (a.rgb_color as number[]) : undefined;
    return {
      light: {
        brightness: b === undefined ? (s.state === 'on' ? 100 : 0) : Math.round((b / 255) * 100),
        colour: modes.some((m) => COLOUR_MODES.includes(m)) ? `#${hex2(rgb?.[0] ?? 255)}${hex2(rgb?.[1] ?? 255)}${hex2(rgb?.[2] ?? 255)}` : undefined,
      },
    };
  }
  if (domain(entity) === 'climate') {
    return { climate: { target: num(a.temperature), step: num(a.target_temp_step) ?? 0.5, modes: Array.isArray(a.hvac_modes) ? (a.hvac_modes as string[]) : [], mode: s.state } };
  }
  return {};
}

export const brightnessCall = (entity: string, pct: number): ServiceCall => ({ domain: 'light', service: 'turn_on', data: { entity_id: entity, brightness_pct: Math.round(pct) } });
export const colourCall = (entity: string, hex: string): ServiceCall => ({
  domain: 'light',
  service: 'turn_on',
  data: { entity_id: entity, rgb_color: [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) },
});
export const targetCall = (entity: string, temperature: number): ServiceCall => ({ domain: 'climate', service: 'set_temperature', data: { entity_id: entity, temperature: Math.round(temperature * 100) / 100 } });
export const modeCall = (entity: string, mode: string): ServiceCall => ({ domain: 'climate', service: 'set_hvac_mode', data: { entity_id: entity, hvac_mode: mode } });

/** "3 min ago" style age of an ISO timestamp. */
export function relativeTime(iso: string | undefined, now: number): string | undefined {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return undefined;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const HISTORY_MS = 24 * 3600 * 1000;

/**
 * The request for the last 24 h of one entity (unverified against a running Home Assistant).
 * A climate's history carries attributes, since its main value is `current_temperature`.
 */
export const historyRequest = (entity: string, now: number, kind: HistoryKind = 'number') => ({
  type: 'history/history_during_period',
  start_time: new Date(now - HISTORY_MS).toISOString(),
  end_time: new Date(now).toISOString(),
  entity_ids: [entity],
  minimal_response: true,
  ...(kind === 'climate' ? {} : { no_attributes: true }),
});

/**
 * Samples [ms, value] from the websocket result: an object keyed by entity id whose items carry
 * `s` (state), `a` (attributes) and `lu` (epoch seconds), or, in the older shape, arrays of state
 * objects with `state`, `attributes` and `last_changed`. A climate's value is `current_temperature`;
 * an on/off state is 1 for on, open, home and unlocked, 0 for off, closed, not_home and locked; other
 * states (unavailable, unknown) are skipped.
 */
export function parseHistory(result: unknown, entity: string, kind: HistoryKind = 'number'): [number, number][] {
  const list = Array.isArray(result) ? (result as unknown[])[0] : (result as Record<string, unknown> | undefined)?.[entity];
  if (!Array.isArray(list)) return [];
  const out: [number, number][] = [];
  for (const item of list as Record<string, unknown>[]) {
    const state = String(item.s ?? item.state);
    const attrs = (item.a ?? item.attributes) as Record<string, unknown> | undefined;
    const v = kind === 'climate' ? num(attrs?.current_temperature) : kind === 'step' ? (ON_STATES.has(state) ? 1 : OFF_STATES.has(state) ? 0 : undefined) : num(state);
    const t = typeof item.lu === 'number' ? item.lu * 1000 : typeof item.lc === 'number' ? item.lc * 1000 : Date.parse(String(item.last_changed ?? item.last_updated));
    if (v !== undefined && Number.isFinite(t)) out.push([t, v]);
  }
  return out.sort((x, y) => x[0] - y[0]);
}

/** Points of a polyline for samples over the 24 h before `now`, in a w by h box; null below two samples. */
export function historyPolyline(samples: readonly [number, number][], now: number, w: number, h: number, step = false): { points: string; min: number; max: number } | null {
  if (samples.length < 1) return null;
  const from = now - HISTORY_MS;
  const vs = samples.map((s) => s[1]);
  const min = Math.min(...vs);
  const max = Math.max(...vs);
  const span = max - min || 1;
  const x = (t: number) => Math.max(0, Math.min(w, ((t - from) / HISTORY_MS) * w));
  const y = (v: number) => (max === min ? h / 2 : h - ((v - min) / span) * h);
  const pts: string[] = [];
  samples.forEach(([t, v], i) => {
    // A step line holds the previous value up to the new sample.
    if (step && i > 0) pts.push(`${x(t).toFixed(1)},${y(samples[i - 1]![1]).toFixed(1)}`);
    pts.push(`${x(t).toFixed(1)},${y(v).toFixed(1)}`);
  });
  pts.push(`${w},${y(samples[samples.length - 1]![1]).toFixed(1)}`);
  return { points: pts.join(' '), min, max };
}

export interface InspectorView {
  name: string;
  room?: string;
  state: string;
  changed?: string;
  rows: Row[];
  entity?: string;
  action?: 'toggle' | 'activate';
  controls: Controls;
  image?: string;
  history?: { points: string; min: number; max: number; unit: string; step?: boolean };
}

export interface InspectorHandlers {
  call(c: ServiceCall): void;
  act(): void;
  details(): void;
}

export function inspectorTemplate(v: InspectorView | undefined, h: InspectorHandlers): TemplateResult {
  if (!v) return html`<aside class="inspector empty"><p>Select an item on the plan to see its details.</p></aside>`;
  const e = v.entity;
  const light = v.controls.light;
  const climate = v.controls.climate;
  return html`<aside class="inspector">
    <div class="head"><span class="name">${v.name}</span><span class="state">${v.state}</span></div>
    <dl>
      ${v.room ? html`<dt>Room</dt><dd>${v.room}</dd>` : nothing}
      ${v.changed ? html`<dt>Changed</dt><dd>${v.changed}</dd>` : nothing}
      ${v.rows.map((r) => html`<dt>${r.label}</dt><dd>${r.value}</dd>`)}
    </dl>
    ${v.image ? html`<img class="live" alt="" src=${v.image} />` : nothing}
    ${v.history
      ? html`<div class="history">
          <svg viewBox="0 0 280 70" preserveAspectRatio="none">${svg`<polyline points=${v.history.points}></polyline>`}</svg>
          <div class="axis"><span>24 h ago</span><span>${v.history.step ? 'off to on' : html`${v.history.min}${v.history.unit} to ${v.history.max}${v.history.unit}`}</span><span>now</span></div>
        </div>`
      : nothing}
    ${e && light
      ? html`<label class="control">Brightness
          <input type="range" min="1" max="100" .value=${String(light.brightness)} @change=${(ev: Event) => h.call(brightnessCall(e, Number((ev.target as HTMLInputElement).value)))} />
        </label>
        ${light.colour ? html`<label class="control">Colour<input type="color" .value=${light.colour} @change=${(ev: Event) => h.call(colourCall(e, (ev.target as HTMLInputElement).value))} /></label>` : nothing}`
      : nothing}
    ${e && climate
      ? html`${climate.target !== undefined
            ? html`<div class="control">Target
                <button class="step" @click=${() => h.call(targetCall(e, climate.target! - climate.step))}>-</button>
                <span class="target">${climate.target}°</span>
                <button class="step" @click=${() => h.call(targetCall(e, climate.target! + climate.step))}>+</button>
              </div>`
            : nothing}
          ${climate.modes.length
            ? html`<label class="control">Mode
                <select @change=${(ev: Event) => h.call(modeCall(e, (ev.target as HTMLSelectElement).value))}>
                  ${climate.modes.map((m) => html`<option value=${m} ?selected=${m === climate.mode}>${m}</option>`)}
                </select>
              </label>`
            : nothing}`
      : nothing}
    <div class="buttons">
      ${v.action ? html`<button class="action" @click=${() => h.act()}>${v.action === 'toggle' ? 'Toggle' : 'Activate'}</button>` : nothing}
      ${e ? html`<button class="details" @click=${() => h.details()}>Details</button>` : nothing}
    </div>
  </aside>`;
}
