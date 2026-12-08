import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { HeatRunner, type HeatResult } from '../src/heat-runner.ts';
import type { Plan } from '../src/plan.ts';

/** Stands in for a browser Worker that accepts requests and then fails before answering. */
class FailingWorker {
  static instances: FailingWorker[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  posted: unknown[] = [];
  terminated = false;
  url: string;
  constructor(url: string) {
    this.url = url;
    FailingWorker.instances.push(this);
  }
  postMessage(m: unknown) {
    this.posted.push(m);
  }
  terminate() {
    this.terminated = true;
  }
  fail() {
    this.onerror?.({ type: 'error' });
  }
}

const plan: Plan = { rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [100, 0], [100, 100], [0, 100]] }] };
const src = (value: number) => ({ sensors: [{ at: [50, 50] as [number, number], value }], open: () => false });

test('worker fails after the requests were posted: the newest is solved inline, once; later ones go inline', () => {
  const saved = (globalThis as { Worker?: unknown }).Worker;
  (globalThis as { Worker?: unknown }).Worker = FailingWorker;
  try {
    const results: HeatResult[] = [];
    const runner = new HeatRunner((r) => results.push(r), '/* worker */');
    runner.solve(plan, 'p', 10, src(18));
    runner.solve(plan, 'p', 10, src(19));
    const worker = FailingWorker.instances.at(-1)!;
    assert.equal(worker.posted.length, 2, 'both requests went to the worker');
    assert.equal(results.length, 0, 'nothing answered yet');
    worker.fail();
    assert.deepEqual(results.map((r) => r.id), [2], 'only the newest, once');
    assert.ok(worker.terminated);
    // One room, one sensor: every cell holds the sensor value (10 x 10 cells).
    assert.equal(results[0]!.values.length, 100);
    assert.ok([...results[0]!.values].every((v) => Math.abs(v - 19) < 1e-6));
    runner.solve(plan, 'p', 10, src(20));
    assert.deepEqual(results.map((r) => r.id), [2, 3], 'later requests are solved inline');
    assert.equal(FailingWorker.instances.at(-1), worker, 'no new worker after a failure');
  } finally {
    (globalThis as { Worker?: unknown }).Worker = saved;
  }
});

test('the worker script URL stays valid until destroy, since WebKit loads it after new Worker returns', () => {
  const saved = (globalThis as { Worker?: unknown }).Worker;
  (globalThis as { Worker?: unknown }).Worker = FailingWorker;
  try {
    const runner = new HeatRunner(() => {}, '/* worker */');
    runner.solve(plan, 'p', 10, src(18));
    const { url } = FailingWorker.instances.at(-1)!;
    // Revoked blob URLs no longer resolve (WebKit then fails the load with WebKitBlobResource error 1).
    assert.ok(resolveObjectURL(url), 'resolvable while the worker runs');
    runner.destroy();
    assert.equal(resolveObjectURL(url), undefined, 'revoked on destroy');
  } finally {
    (globalThis as { Worker?: unknown }).Worker = saved;
  }
});
