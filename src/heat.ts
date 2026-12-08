/**
 * Steady heat spread on a grid: sensor cells hold their value, every other cell relaxes to the
 * mean of the neighbours it reaches; walls and closed doors cut the link between two cells, open
 * doors keep it, an open window ties its cells to the outdoor value. Cells no source reaches stay
 * NaN. [impl->dsn~heat-field~2]
 */
import { EPS, distance, fitsOnSegment, inside, segmentsIntersect, type Point, type Segment } from './geometry.ts';
import { planWalls, type Plan } from './plan.ts';

/** Edge labels: free, wall, or the index of the one opening whose gap it crosses. */
const FREE = -1;
const WALL = -2;

export interface HeatGeometry {
  cell: number;
  x0: number;
  y0: number;
  cols: number;
  rows: number;
  /** Room index per cell (plan.rooms order), -1 outside every room. */
  room: Int16Array;
  /** Edge from cell (c, r) to (c + 1, r). */
  right: Int16Array;
  /** Edge from cell (c, r) to (c, r + 1). */
  down: Int16Array;
  kinds: ('door' | 'window')[];
}

export interface HeatSources {
  /** Sensor readings; `room` (index) keeps a sensor on a wall in its own room. */
  sensors: { at: Point; room?: number; value: number }[];
  /** Whether opening k (plan.openings order) is open. */
  open: (k: number) => boolean;
  /** Outdoor temperature, pulled in through open windows. */
  outdoor?: number;
}

/** Wall pieces: solid stretches labelled WALL, gaps labelled with their opening's index. */
function wallPieces(plan: Plan): { s: Segment; label: number }[] {
  const pieces: { s: Segment; label: number }[] = [];
  for (const w of planWalls(plan)) {
    const len = distance(w.from, w.to);
    const u: Point = [(w.to[0] - w.from[0]) / len, (w.to[1] - w.from[1]) / len];
    const at = (t: number): Point => [w.from[0] + u[0] * t, w.from[1] + u[1] * t];
    const gaps = (plan.openings ?? [])
      .map((o, k) => ({ o, k }))
      .filter(({ o }) => fitsOnSegment(o.at, o.width, w))
      .map(({ o, k }) => {
        const t = (o.at[0] - w.from[0]) * u[0] + (o.at[1] - w.from[1]) * u[1];
        return { a: t - o.width / 2, b: t + o.width / 2, k };
      })
      .sort((p, q) => p.a - q.a);
    let t = 0;
    for (const g of gaps) {
      if (g.a > t + EPS) pieces.push({ s: { from: at(t), to: at(g.a) }, label: WALL });
      pieces.push({ s: { from: at(g.a), to: at(g.b) }, label: g.k });
      t = Math.max(t, g.b);
    }
    if (len > t + EPS) pieces.push({ s: { from: at(t), to: at(len) }, label: WALL });
  }
  return pieces;
}

/** Grid, room of each cell and what each link between neighbouring cells crosses; once per plan. */
export function heatGeometry(plan: Plan, cell = 10): HeatGeometry {
  const pts = [...plan.rooms, ...(plan.outdoor ?? [])].flatMap((s) => s.polygon);
  if (pts.length === 0) {
    const none = new Int16Array(0);
    return { cell, x0: 0, y0: 0, cols: 0, rows: 0, room: none, right: none, down: none, kinds: [] };
  }
  const x0 = Math.min(...pts.map((p) => p[0]));
  const y0 = Math.min(...pts.map((p) => p[1]));
  const cols = Math.ceil((Math.max(...pts.map((p) => p[0])) - x0) / cell);
  const rows = Math.ceil((Math.max(...pts.map((p) => p[1])) - y0) / cell);
  const centre = (c: number, r: number): Point => [x0 + (c + 0.5) * cell, y0 + (r + 0.5) * cell];
  const room = new Int16Array(cols * rows).fill(-1);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) room[r * cols + c] = plan.rooms.findIndex((rm) => inside(centre(c, r), rm.polygon));
  }
  const right = new Int16Array(cols * rows).fill(FREE);
  const down = new Int16Array(cols * rows).fill(FREE);
  const mark = (edges: Int16Array, i: number, label: number) => {
    if (edges[i] === WALL) return;
    edges[i] = label === WALL || edges[i] === FREE ? label : WALL;
  };
  for (const { s, label } of wallPieces(plan)) {
    const minX = Math.min(s.from[0], s.to[0]) - EPS;
    const maxX = Math.max(s.from[0], s.to[0]) + EPS;
    const minY = Math.min(s.from[1], s.to[1]) - EPS;
    const maxY = Math.max(s.from[1], s.to[1]) + EPS;
    const c0 = Math.max(0, Math.floor((minX - x0) / cell - 1.5));
    const c1 = Math.min(cols - 1, Math.ceil((maxX - x0) / cell));
    const r0 = Math.max(0, Math.floor((minY - y0) / cell - 1.5));
    const r1 = Math.min(rows - 1, Math.ceil((maxY - y0) / cell));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const a = centre(c, r);
        if (c + 1 < cols && segmentsIntersect(s, { from: a, to: centre(c + 1, r) })) mark(right, r * cols + c, label);
        if (r + 1 < rows && segmentsIntersect(s, { from: a, to: centre(c, r + 1) })) mark(down, r * cols + c, label);
      }
    }
  }
  return { cell, x0, y0, cols, rows, room, right, down, kinds: (plan.openings ?? []).map((o) => o.kind) };
}

/** Index of the cell holding p, moved to the nearest cell of the sensor's room within 3 cells. */
function sensorCell(g: HeatGeometry, at: Point, room?: number): number {
  const c = Math.floor((at[0] - g.x0) / g.cell);
  const r = Math.floor((at[1] - g.y0) / g.cell);
  const ok = (cc: number, rr: number) =>
    cc >= 0 && rr >= 0 && cc < g.cols && rr < g.rows && g.room[rr * g.cols + cc]! >= 0 && (room === undefined || g.room[rr * g.cols + cc] === room);
  let best = -1;
  let bestD = Infinity;
  for (let dr = -3; dr <= 3; dr++) {
    for (let dc = -3; dc <= 3; dc++) {
      const d = dc * dc + dr * dr;
      if (d < bestD && ok(c + dc, r + dr)) {
        best = (r + dr) * g.cols + c + dc;
        bestD = d;
      }
    }
  }
  return best;
}

/** Passable links as a flat neighbour list (CSR) and window ties per cell, for one set of opening states. */
function links(g: HeatGeometry, src: HeatSources) {
  const n = g.cols * g.rows;
  const passes = (label: number) => label === FREE || (label >= 0 && g.kinds[label] === 'door' && src.open(label));
  const pulls = (label: number) => src.outdoor !== undefined && label >= 0 && g.kinds[label] === 'window' && src.open(label);
  const degree = new Uint8Array(n);
  const ties = new Uint8Array(n);
  const pairs: number[] = [];
  const link = (i: number, j: number, label: number) => {
    const ii = g.room[i]! >= 0;
    const jj = g.room[j]! >= 0;
    if (ii && jj && passes(label)) {
      pairs.push(i, j);
      degree[i]!++;
      degree[j]!++;
    } else if (pulls(label)) {
      if (ii) ties[i]!++;
      if (jj) ties[j]!++;
    }
  };
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      const i = r * g.cols + c;
      if (c + 1 < g.cols) link(i, i + 1, g.right[i]!);
      if (r + 1 < g.rows) link(i, i + g.cols, g.down[i]!);
    }
  }
  const start = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) start[i + 1] = start[i]! + degree[i]!;
  const nb = new Int32Array(pairs.length);
  const fill = start.slice(0, n);
  for (let k = 0; k < pairs.length; k += 2) {
    const i = pairs[k]!;
    const j = pairs[k + 1]!;
    nb[fill[i]!++] = j;
    nb[fill[j]!++] = i;
  }
  return { n, start, nb, ties };
}

/** Cells holding a sensor reading, once each. */
function sensorCells(g: HeatGeometry, src: HeatSources): number[] {
  const cells = new Set<number>();
  for (const s of src.sensors) {
    const i = sensorCell(g, s.at, s.room);
    if (i >= 0 && Number.isFinite(s.value)) cells.add(i);
  }
  return [...cells];
}

/**
 * Walking distance in cm from each cell to the nearest sensor along the grid's passable links
 * (walls and closed doors block it); Infinity where no sensor is reachable.
 */
export function sensorDistance(g: HeatGeometry, src: HeatSources): Float32Array {
  const { n, start, nb } = links(g, src);
  const steps = new Int32Array(n).fill(-1);
  const queue = sensorCells(g, src);
  for (const i of queue) steps[i] = 0;
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]!;
    for (let k = start[i]!; k < start[i + 1]!; k++) {
      const j = nb[k]!;
      if (steps[j] === -1) (steps[j] = steps[i]! + 1), queue.push(j);
    }
  }
  return Float32Array.from(steps, (s) => (s < 0 ? Infinity : s * g.cell));
}

/** Strength of the colour at a walking distance from the nearest sensor: full up to 2 m, a quarter from 8 m. */
export function fade(cm: number): number {
  if (cm <= 200) return 1;
  if (cm >= 800) return 0.25;
  return 1 - (0.75 * (cm - 200)) / 600;
}

/** Solves the field; values in the sensors' unit, NaN where no source reaches. */
export function solveHeat(g: HeatGeometry, src: HeatSources): Float32Array {
  const { n, start, nb, ties } = links(g, src);
  const out = new Float32Array(n).fill(NaN);

  const sum = new Float64Array(n);
  const count = new Uint16Array(n);
  for (const s of src.sensors) {
    const i = sensorCell(g, s.at, s.room);
    if (i < 0 || !Number.isFinite(s.value)) continue;
    sum[i]! += s.value;
    count[i]!++;
  }
  const fixed = new Uint8Array(n);
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (count[i]) {
      fixed[i] = 1;
      v[i] = sum[i]! / count[i]!;
    }
  }

  // Each connected part reached from a sensor or window-tied cell is solved on its own; it starts
  // from the mean of its sources and needs no iteration when they all agree.
  const outdoor = src.outdoor ?? 0;
  const seen = new Uint8Array(n);
  for (let s0 = 0; s0 < n; s0++) {
    if (seen[s0] || (!fixed[s0] && !ties[s0])) continue;
    const part: number[] = [s0];
    seen[s0] = 1;
    for (let q = 0; q < part.length; q++) {
      const i = part[q]!;
      for (let k = start[i]!; k < start[i + 1]!; k++) {
        const j = nb[k]!;
        if (!seen[j]) (seen[j] = 1), part.push(j);
      }
    }
    let total = 0;
    let weight = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (const i of part) {
      if (fixed[i]) (total += v[i]!), weight++, (lo = Math.min(lo, v[i]!)), (hi = Math.max(hi, v[i]!));
      if (ties[i]) (total += outdoor * ties[i]!), (weight += ties[i]!), (lo = Math.min(lo, outdoor)), (hi = Math.max(hi, outdoor));
    }
    const free = Int32Array.from(part.filter((i) => !fixed[i]));
    for (const i of free) v[i] = total / weight;
    if (hi - lo > 1e-9) {
      // Over-relaxation near the optimum for a grid about 1.5 x sqrt(cells) across.
      const omega = 2 / (1 + Math.sin(Math.PI / Math.max(4, 1.5 * Math.sqrt(part.length))));
      for (let iter = 0; iter < 20000; iter++) {
        let maxDelta = 0;
        for (let f = 0; f < free.length; f++) {
          const i = free[f]!;
          let s = ties[i]! * outdoor;
          const k0 = start[i]!;
          const k1 = start[i + 1]!;
          for (let k = k0; k < k1; k++) s += v[nb[k]!]!;
          const delta = omega * (s / (k1 - k0 + ties[i]!) - v[i]!);
          v[i]! += delta;
          const d = delta < 0 ? -delta : delta;
          if (d > maxDelta) maxDelta = d;
        }
        if (maxDelta < 1e-4) break;
      }
    }
    for (const i of part) out[i] = v[i]!;
  }
  return out;
}

/** Blue at 16 °C, green at 21 °C, red at 26 °C, clamped outside. */
/** Colour stops of the heat field: blue at 16 °C, green at 21 °C, red at 26 °C. */
export const HEAT_STOPS: readonly [number, [number, number, number]][] = [
  [16, [33, 102, 255]],
  [21, [30, 190, 90]],
  [26, [230, 40, 40]],
];

export function heatColour(t: number): [number, number, number] {
  const stops = HEAT_STOPS;
  if (t <= stops[0]![0]) return stops[0]![1];
  for (let i = 1; i < stops.length; i++) {
    const [t1, c1] = stops[i]!;
    const [t0, c0] = stops[i - 1]!;
    if (t <= t1) {
      const f = (t - t0) / (t1 - t0);
      return [0, 1, 2].map((k) => Math.round(c0[k]! + (c1[k]! - c0[k]!) * f)) as [number, number, number];
    }
  }
  return stops.at(-1)![1];
}

/** RGBA pixels, one per cell; NaN cells transparent; alpha faded by the distance to the nearest sensor. */
export function heatPixels(values: Float32Array, alpha: number, distance?: Float32Array): Uint8ClampedArray {
  const px = new Uint8ClampedArray(values.length * 4);
  for (let i = 0; i < values.length; i++) {
    const t = values[i]!;
    if (Number.isNaN(t)) continue;
    const [r, gg, b] = heatColour(t);
    px.set([r, gg, b, Math.round(alpha * (distance ? fade(distance[i]!) : 1))], i * 4);
  }
  return px;
}
