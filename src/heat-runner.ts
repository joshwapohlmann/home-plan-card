/**
 * Runs heat field solves in a Web Worker, falling back to the main thread where a worker cannot
 * start or fails; a request the failed worker held is solved there. Only the newest request's
 * result is delivered, once. [impl->dsn~heat-solve-in-worker~1]
 */
import { heatGeometry, sensorDistance, solveHeat, type HeatGeometry, type HeatSources } from './heat.ts';
import type { Plan } from './plan.ts';

/** The grid a result is drawn on. */
export type HeatGrid = Pick<HeatGeometry, 'cols' | 'rows' | 'cell' | 'x0' | 'y0'>;

export interface HeatRequest {
  id: number;
  plan: Plan;
  /** Changes when the plan changes, so the worker rebuilds its grid. */
  planKey: string;
  cell: number;
  sensors: HeatSources['sensors'];
  /** 1 for each open opening, plan.openings order. */
  open: number[];
  outdoor?: number;
}

export interface HeatResult {
  id: number;
  grid: HeatGrid;
  values: Float32Array;
  distance: Float32Array;
}

export class HeatRunner {
  private worker?: Worker;
  /** The worker script's blob URL, kept until destroy: WebKit loads the script after `new Worker` returns. */
  private url?: string;
  private failed = false;
  private latest = 0;
  /** Newest request sent to the worker, and the id whose result was delivered. */
  private posted?: HeatRequest;
  private delivered = 0;
  private geometry?: { key: string; g: HeatGeometry };
  private readonly onResult: (r: HeatResult) => void;
  private readonly workerSource: string;

  /** `workerSource`: the bundled worker script (build/heat-worker.txt). */
  constructor(onResult: (r: HeatResult) => void, workerSource: string) {
    this.onResult = onResult;
    this.workerSource = workerSource;
  }

  solve(plan: Plan, planKey: string, cell: number, src: HeatSources): void {
    const id = ++this.latest;
    const open = (plan.openings ?? []).map((_, k) => (src.open(k) ? 1 : 0));
    const request: HeatRequest = { id, plan, planKey, cell, sensors: src.sensors, open, outdoor: src.outdoor };
    const worker = this.start();
    if (worker) {
      this.posted = request;
      worker.postMessage(request);
    } else this.inline(request);
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = undefined;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  private deliver(r: HeatResult): void {
    if (r.id !== this.latest || r.id === this.delivered) return;
    this.delivered = r.id;
    this.onResult(r);
  }

  private start(): Worker | undefined {
    if (this.worker || this.failed) return this.worker;
    try {
      this.url = URL.createObjectURL(new Blob([this.workerSource], { type: 'text/javascript' }));
      this.worker = new Worker(this.url);
      this.worker.onmessage = (e: MessageEvent<HeatResult>) => this.deliver(e.data);
      // A failed worker loses what it held: the newest request is solved here, later ones too.
      this.worker.onerror = () => {
        this.failed = true;
        this.destroy();
        if (this.posted && this.posted.id === this.latest && this.delivered !== this.latest) this.inline(this.posted);
      };
    } catch {
      this.failed = true;
    }
    return this.worker;
  }

  private inline(r: HeatRequest): void {
    if (this.geometry?.key !== r.planKey) this.geometry = { key: r.planKey, g: heatGeometry(r.plan, r.cell) };
    const g = this.geometry.g;
    const src: HeatSources = { sensors: r.sensors, open: (k) => r.open[k] === 1, outdoor: r.outdoor };
    this.deliver({ id: r.id, grid: g, values: solveHeat(g, src), distance: sensorDistance(g, src) });
  }
}
