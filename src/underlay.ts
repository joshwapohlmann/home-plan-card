/**
 * The data underlay per view, drawn on the canvas under walls and devices in plan coordinates
 * (cm): light glows, the heat field, open-opening tints, power glows. [impl->dsn~underlay-per-view~1]
 */
import type { Point } from './geometry.ts';
import type { HeatGeometry, HeatSources } from './heat.ts';
import { heatPixels } from './heat.ts';
import { centroid, type Layout } from './layout.ts';
import type { Plan } from './plan.ts';
import type { States } from './views.ts';

export type Rgb = [number, number, number];
const rgba = ([r, g, b]: Rgb, a: number) => `rgba(${r},${g},${b},${a})`;
/** Light without a colour of its own. */
export const WARM_WHITE: Rgb = [255, 196, 120];
/** Tint of a room with an open door or window to the outside. */
export const SECURITY_TINT = 'rgba(220, 40, 40, 0.22)';

/** Glow colour of a consumer drawing `w` watts: yellow, turning red towards 2000 W. */
export function energyColour(w: number): Rgb {
  const f = Math.min(w / 2000, 1);
  return [Math.round(255 - 25 * f), Math.round(215 - 185 * f), Math.round(30 * (1 - f))];
}

/** Colour of black-body light at `k` kelvin (Tanner Helland's fit, 1000 to 40000 K). */
export function kelvinToRgb(k: number): Rgb {
  const t = Math.min(Math.max(k, 1000), 40000) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [r, g, b].map((v) => Math.round(Math.min(Math.max(v, 0), 255))) as Rgb;
}

/** A light's colour from its state: rgb_color, else color_temp_kelvin, else warm white. */
export function lightColour(attributes: Record<string, unknown>): Rgb {
  const rgb = attributes.rgb_color;
  if (Array.isArray(rgb) && rgb.length === 3 && rgb.every((v) => typeof v === 'number')) return rgb as Rgb;
  const k = attributes.color_temp_kelvin;
  return typeof k === 'number' ? kelvinToRgb(k) : WARM_WHITE;
}

function polygonPath(ctx: CanvasRenderingContext2D, polygon: readonly Point[]): void {
  ctx.beginPath();
  polygon.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

/** Radial glow, clipped to a room so it stops at the walls. */
function glow(ctx: CanvasRenderingContext2D, at: Point, radius: number, colour: Rgb, alpha: number, clip?: readonly Point[]): void {
  ctx.save();
  if (clip) {
    polygonPath(ctx, clip);
    ctx.clip();
  }
  const g = ctx.createRadialGradient(at[0], at[1], 0, at[0], at[1], radius);
  g.addColorStop(0, rgba(colour, alpha));
  g.addColorStop(1, rgba(colour, 0));
  ctx.fillStyle = g;
  ctx.fillRect(at[0] - radius, at[1] - radius, radius * 2, radius * 2);
  ctx.restore();
}

const roomPolygon = (plan: Plan, id?: string) => plan.rooms.find((r) => r.id === id)?.polygon;
const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

/** Light: a glow around each light that is on, in its colour, sized and lit by its brightness. */
export function drawLight(ctx: CanvasRenderingContext2D, plan: Plan, l: Layout, states: States): void {
  for (const d of l.devices) {
    const s = states[d.device.entity];
    if (d.device.kind !== 'light' || s?.state !== 'on') continue;
    const b = Number.isFinite(num(s.attributes.brightness)) ? num(s.attributes.brightness) / 255 : 1;
    glow(ctx, d.device.position, 120 + 260 * b, lightColour(s.attributes), 0.2 + 0.45 * b, roomPolygon(plan, d.room));
  }
}

/** Rooms with an open door or window to the outside; interior doors do not count. */
export function securityRooms(l: Layout, states: States): Set<string> {
  return new Set(l.openings.filter((o) => o.outside && o.opening.contact && states[o.opening.contact]?.state === 'on').flatMap((o) => o.rooms));
}

/** Security: a red tint on each room with an open door or window to the outside. */
export function drawSecurity(ctx: CanvasRenderingContext2D, plan: Plan, l: Layout, states: States): void {
  ctx.fillStyle = SECURITY_TINT;
  for (const id of securityRooms(l, states)) {
    polygonPath(ctx, roomPolygon(plan, id)!);
    ctx.fill();
  }
}

/** Energy: a glow around each consumer, radius by the square root of its power, yellow to red. */
export function drawEnergy(ctx: CanvasRenderingContext2D, plan: Plan, l: Layout, states: States): void {
  for (const d of l.devices) {
    if (d.device.kind !== 'power') continue;
    const w = num(states[d.device.entity]?.state);
    if (!(w > 0)) continue;
    glow(ctx, d.device.position, 9 * Math.sqrt(w), energyColour(w), 0.55, roomPolygon(plan, d.room));
  }
}

/**
 * Heat sources from the states: room temperature sensors, thermostats' current temperature (a
 * device's at its position, a heater's at the centre of the heater's rectangle), outdoor sensors.
 * [impl->dsn~heat-field~2]
 */
export function heatSources(plan: Plan, l: Layout, states: States): HeatSources {
  const sensors: HeatSources['sensors'] = [];
  const outdoor: number[] = [];
  for (const d of l.devices) {
    const s = states[d.device.entity];
    const value = d.device.kind === 'temperature' ? num(s?.state) : d.device.kind === 'climate' ? num(s?.attributes.current_temperature) : NaN;
    if (!Number.isFinite(value)) continue;
    if (d.room) sensors.push({ at: d.device.position, room: plan.rooms.findIndex((r) => r.id === d.room), value });
    else if (d.outdoor && d.device.kind === 'temperature') outdoor.push(value);
  }
  // The field lives in cm, so the rectangle's centroid stands for the drawn shape's centre and,
  // unlike the drawn shape, does not follow the zoom; it lies inside the heater's room.
  for (const h of l.heaters) {
    const entity = h.heater.entity;
    const s = entity ? states[entity] : undefined;
    if (!s || s.state === 'unavailable' || s.state === 'unknown') continue;
    const value = num(s.attributes.current_temperature);
    const room = plan.rooms.findIndex((r) => r.id === h.heater.room);
    if (Number.isFinite(value) && room >= 0) sensors.push({ at: centroid(h.rect), room, value });
  }
  const contacts = (plan.openings ?? []).map((o) => (o.contact ? states[o.contact]?.state : undefined));
  return {
    sensors,
    // A door without a contact counts as open, a window without one as closed.
    open: (k) => (contacts[k] === undefined ? plan.openings![k]!.kind === 'door' : contacts[k] === 'on'),
    outdoor: outdoor.length ? outdoor.reduce((a, b) => a + b) / outdoor.length : undefined,
  };
}

/** Key that changes exactly when the heat field's inputs change. */
export function heatKey(src: HeatSources, openings: number): string {
  const open = Array.from({ length: openings }, (_, k) => (src.open(k) ? 1 : 0)).join('');
  return JSON.stringify([src.sensors.map((s) => [s.at, s.value]), open, src.outdoor]);
}

/** Heating: the solved field, one canvas pixel per grid cell, scaled onto the plan, fading away from the sensors. */
export function drawHeat(ctx: CanvasRenderingContext2D, g: Pick<HeatGeometry, 'cols' | 'rows' | 'cell' | 'x0' | 'y0'>, values: Float32Array, distance: Float32Array): void {
  const cells = document.createElement('canvas');
  cells.width = g.cols;
  cells.height = g.rows;
  const cctx = cells.getContext('2d')!;
  const img = cctx.createImageData(g.cols, g.rows);
  img.data.set(heatPixels(values, 150, distance));
  cctx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(cells, g.x0, g.y0, g.cols * g.cell, g.rows * g.cell);
}
