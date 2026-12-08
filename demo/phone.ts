/**
 * Gesture frame times on a throttled phone: mobile viewport 390 x 844 at device scale 3, touch,
 * CPU slowed 6 times. Measures one-finger pan, two-finger pinch and two-finger rotate separately
 * in the heating view (heat field shown), touch moves about every 8 ms, from requestAnimationFrame
 * intervals and a trace of main-thread work.
 * Usage: node demo/phone.ts [credentials.json] [view] [dashboard-path]
 * `/real-plan/plan` measures the real plan, with its first temperature sensor and first light.
 * Midway through pinch and rotate a room temperature changes, so the heat field is due during the
 * gesture; a further pinch in the light view switches a light midway, so its glow change meets the
 * gesture. Acceptance: pinch and rotate p95 frame <= 20 ms and no frame over 50 ms.
 */
import { CARD, openDashboard, sleep, type Page } from './cdp.ts';
import { haClient } from './ha.ts';
import { helper } from './real.ts';
import { credentialsArg } from './paths.ts';

type P = [number, number];
const MOVES = 60;
/** Touch moves arrive about every 8 ms, as phone touch screens sample at about 120 Hz. */
const MOVE_MS = 8;

const [credentialsFile, [view = 'heating', path]] = credentialsArg(process.argv.slice(2));

interface Trace {
  task: number;
  style: number;
  layout: number;
  paint: number;
  raster: number;
  /** Longest main-thread task, ms, and its name. */
  longest: [number, string];
}

/** Main-thread work and raster time over a traced stretch, in ms. */
async function traced<T>(page: Page, run: () => Promise<T>): Promise<[T, Trace]> {
  const events: { name: string; dur?: number; ph: string; tid: number; args?: { data?: { functionName?: string } } }[] = [];
  page.on('Tracing.dataCollected', (p) => events.push(...(p.value as typeof events)));
  const done = new Promise<void>((r) => page.on('Tracing.tracingComplete', () => r()));
  await page.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,cc,blink', transferMode: 'ReportEvents' });
  const result = await run();
  await page.send('Tracing.end');
  await done;
  const sum = (names: string[]) => events.filter((e) => names.includes(e.name) && e.dur).reduce((a, e) => a + e.dur! / 1000, 0);
  const tasks = events.filter((e) => e.name === 'RunTask' && e.dur);
  // The renderer's main thread is the one that recalculates style.
  const main = events.find((e) => e.name === 'UpdateLayoutTree')?.tid ?? (tasks.length ? mode(tasks.map((e) => e.tid)) : -1);
  const longest = tasks.filter((e) => e.tid === main).sort((a, b) => b.dur! - a.dur!)[0];
  const inside = longest ? events.filter((e) => e.tid === main && e.dur && e.name !== 'RunTask').sort((a, b) => b.dur! - a.dur!).find(() => true) : undefined;
  return [result, {
    task: tasks.filter((e) => e.tid === main).reduce((a, e) => a + e.dur! / 1000, 0),
    style: sum(['UpdateLayoutTree', 'RecalculateStyles']),
    layout: sum(['Layout']),
    paint: sum(['Paint', 'PaintImage']),
    raster: sum(['RasterTask']),
    longest: [longest ? longest.dur! / 1000 : 0, inside?.name ?? ''],
  }];
}

const mode = (xs: number[]) => {
  const c = new Map<number, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1])[0]![0];
};

async function frames(page: Page, path: (i: number) => P[], midway?: () => Promise<void>): Promise<number[]> {
  const touch = (type: string, pts: P[]) =>
    page.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 1, radiusY: 1, force: 1 })) });
  await page.evaluate(`(() => { window.__frames = []; window.__stop = false; const f = (t) => { window.__frames.push(t); if (!window.__stop) requestAnimationFrame(f); }; requestAnimationFrame(f); })()`);
  await touch('touchStart', path(0));
  for (let i = 1; i <= MOVES; i++) {
    await touch('touchMove', path(i));
    if (i === MOVES / 4 && midway) await midway();
    await sleep(MOVE_MS);
  }
  await touch('touchEnd', []);
  await sleep(300);
  const t = await page.evaluate<number[]>('(window.__stop = true, window.__frames)');
  // Frames between the first and last move only.
  return t.slice(1).map((v, i) => v - t[i]!);
}

const ha = haClient(credentialsFile);

/**
 * dsn~selection-action-bar~3: with the page scrolled to the top, a tap on a device brings the whole
 * card, action bar included, on screen below Home Assistant's top bar, and the card fits the window
 * below it. `label` names the dashboard in the report.
 */
async function barCheck(p: Page, label: string): Promise<boolean> {
  await p.evaluate(`${CARD}.setView('light')`);
  await p.evaluate(`${CARD}._controller.reset()`);
  await sleep(500);
  await p.evaluate('window.scrollTo(0, 0)');
  const sizeExpr = `(() => { const r = ${CARD}.shadowRoot.querySelector('.viewport').getBoundingClientRect(); return r.width.toFixed(1) + 'x' + r.height.toFixed(1); })()`;
  const sizeBefore = await p.evaluate<string>(sizeExpr);
  const at = await p.evaluate<P | null>(`(() => {
    for (const el of ${CARD}.shadowRoot.querySelectorAll('.device')) {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (y > 0 && y < innerHeight - 2 && x > 0 && x < innerWidth) return [x, y];
    }
    return null;
  })()`);
  if (!at) {
    console.log(`FAIL ${label}: no device on screen to tap`);
    return false;
  }
  await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at[0], y: at[1], id: 0 }] });
  await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(800);
  const m = await p.evaluate<{ header: number; cardTop: number; vpBottom: number; top: number; bottom: number; card: number; inner: number } | null>(`(() => {
    const card = ${CARD};
    const bar = card.shadowRoot.querySelector('.action-bar');
    if (!bar) return null;
    const find = (root, sel) => {
      const hit = root.querySelector(sel);
      if (hit) return hit;
      for (const el of root.querySelectorAll('*')) { const r = el.shadowRoot && find(el.shadowRoot, sel); if (r) return r; }
      return null;
    };
    const top = find(document, 'ha-top-app-bar-fixed, .mdc-top-app-bar, app-header, .toolbar');
    const header = top && top.getBoundingClientRect().height > 0 ? top.getBoundingClientRect().bottom : parseFloat(getComputedStyle(card).getPropertyValue('--header-height')) || 56;
    const r = bar.getBoundingClientRect();
    const vp = card.shadowRoot.querySelector('.viewport').getBoundingClientRect();
    return { header, cardTop: card.getBoundingClientRect().top, vpBottom: vp.bottom, top: r.top, bottom: r.bottom, card: card.getBoundingClientRect().height, inner: window.innerHeight };
  })()`);
  const sizeAfter = await p.evaluate<string>(sizeExpr);
  // dsn~selection-action-bar~3: the bar's row lies below the plan, which keeps its size.
  const ok = !!m && m.vpBottom <= m.top + 0.5 && sizeAfter === sizeBefore && m.header <= m.cardTop + 0.5 && m.bottom <= m.inner + 0.5 && m.card <= m.inner - m.header + 0.5;
  console.log(`${ok ? 'ok   ' : 'FAIL '}action bar in view after a tap at the top of the page (${label}): ${m ? `bar ${m.top.toFixed(0)}..${m.bottom.toFixed(0)}, card top ${m.cardTop.toFixed(0)}, card ${m.card.toFixed(0)} px, plan ${sizeBefore} -> ${sizeAfter}, plan bottom ${m.vpBottom.toFixed(0)}, window ${m.inner} px, header bottom ${m.header.toFixed(0)} px` : 'no action bar'}`);
  await p.evaluate(`${CARD}._selected = undefined`);
  return ok;
}

const page = await openDashboard(credentialsFile, { phone: true, view: view as 'heating', path });
let failed = false;
try {
  // From the plan the dashboard holds: the first temperature sensor whose input_number helper
  // exists (the demo's input_number.<object id>, or the real plan's input_number.real_<object id>)
  // and the first light. A plan without either skips the cases that need it, with a note.
  const devices = await page.evaluate<{ kind: string; entity: string }[]>(`${CARD}.config.plan.devices ?? []`);
  let temperatureHelper: string | undefined;
  for (const d of devices.filter((x) => x.kind === 'temperature')) {
    const objectId = d.entity.split('.')[1] ?? '';
    for (const h of [`input_number.${objectId}`, helper('number', d.entity)]) if (!temperatureHelper && (await ha.state(h)) !== undefined) temperatureHelper = h;
    if (temperatureHelper) break;
  }
  let lightEntity: string | undefined;
  for (const d of devices.filter((x) => x.kind === 'light')) if (!lightEntity && (await ha.state(d.entity)) !== undefined) lightEntity = d.entity;
  if (!temperatureHelper) console.log('note: no temperature sensor of this plan has an input_number helper; pinch and rotate run without a state change');
  if (!lightEntity) console.log('note: this plan has no light in Home Assistant; the light case is skipped');
  const box = await page.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => {
    const r = ${CARD}.shadowRoot.querySelector('.viewport').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  })()`);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const reset = () => page.evaluate(`${CARD}._controller.reset()`);
  const turn = (deg: number, r: number): P[] => {
    const a = (deg * Math.PI) / 180;
    return [[cx - r * Math.cos(a), cy - r * Math.sin(a)], [cx + r * Math.cos(a), cy + r * Math.sin(a)]];
  };
  const temperature = async () => {
    if (!temperatureHelper) return;
    const now = Number(await ha.state(temperatureHelper));
    await ha.call('input_number', 'set_value', { entity_id: temperatureHelper, value: Math.round((now < 25 ? now + 0.5 : now - 0.5) * 10) / 10 });
  };
  // A light switched midway, in the light view: its state change and glow wait for rest.
  const light = async () => {
    await ha.call('light', 'toggle', { entity_id: lightEntity });
  };
  // dsn~selection-action-bar~3: the panel view, and the ordinary views the card meets on a phone.
  failed ||= !(await barCheck(page, path ?? '/home-plan/plan'));
  // Panel view (the demo's "Plan" view), page at scroll 0: the card fills the window below the top
  // bar, so the header, the plan and the bar's row are all on screen and the document does not scroll.
  {
    await page.evaluate('window.scrollTo(0, 0)');
    await sleep(300);
    const p = await page.evaluate<{ header: number; cardTop: number; barBottom: number; inner: number; scroll: number; panel: boolean } | null>(`(() => {
      const card = ${CARD};
      const bar = card.shadowRoot.querySelector('.action-bar');
      const find = (root, sel) => {
        const hit = root.querySelector(sel);
        if (hit) return hit;
        for (const el of root.querySelectorAll('*')) { const r = el.shadowRoot && find(el.shadowRoot, sel); if (r) return r; }
        return null;
      };
      const top = find(document, 'ha-top-app-bar-fixed, .mdc-top-app-bar, app-header, .toolbar');
      const header = top && top.getBoundingClientRect().height > 0 ? top.getBoundingClientRect().bottom : parseFloat(getComputedStyle(card).getPropertyValue('--header-height')) || 56;
      if (!bar) return null;
      return { header, cardTop: card.getBoundingClientRect().top, barBottom: bar.getBoundingClientRect().bottom, inner: window.innerHeight, scroll: document.documentElement.scrollHeight, panel: card.hasAttribute('is-panel') };
    })()`);
    const ok = !!p && p.panel && p.header <= p.cardTop + 0.5 && p.barBottom <= p.inner + 0.5 && p.scroll <= p.inner + 1;
    failed ||= !ok;
    console.log(`${ok ? 'ok   ' : 'FAIL '}panel view fits the window: ${p ? `header bottom ${p.header.toFixed(0)}, card top ${p.cardTop.toFixed(0)}, bar bottom ${p.barBottom.toFixed(0)}, window ${p.inner}, document ${p.scroll}, panel ${p.panel}` : 'no action bar'}`);
  }
  // A room name stays inside its room, and the tabs stay clear of the info button, at 390 px.
  // [impl->dsn~markers-clear~3] [impl->dsn~legend-info-button~2]
  const fit = await page.evaluate<{ crossing: string[]; tabs: number; overlap: number }>(`(() => {
    const card = ${CARD};
    const root = card.shadowRoot;
    const m = card._controller.matrix();
    const scale = Math.hypot(m[0], m[1]);
    const walls = [...root.querySelectorAll('.structure .walls line')].map((l) => ({
      a: card.clientPoint([+l.getAttribute('x1'), +l.getAttribute('y1')]),
      b: card.clientPoint([+l.getAttribute('x2'), +l.getAttribute('y2')]),
      half: (parseFloat(getComputedStyle(l).strokeWidth) || 0) * scale / 2,
    }));
    const wallsThrough = (r) => walls.some((w) => {
      const steps = Math.max(1, Math.ceil(Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) / 2));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = w.a[0] + (w.b[0] - w.a[0]) * t;
        const y = w.a[1] + (w.b[1] - w.a[1]) * t;
        if (x >= r.left - w.half && x <= r.right + w.half && y >= r.top - w.half && y <= r.bottom + w.half) return true;
      }
      return false;
    });
    const crossing = [...root.querySelectorAll('.label:not(.outdoor)')].filter((l) => wallsThrough(l.getBoundingClientRect())).map((l) => l.dataset.key);
    const info = root.querySelector('.info').getBoundingClientRect();
    const tabs = [...root.querySelectorAll('.tabs .tab')];
    const overlap = tabs.filter((t) => { const r = t.getBoundingClientRect(); return Math.min(r.right, info.right) - Math.max(r.left, info.left) > 0 && Math.min(r.bottom, info.bottom) - Math.max(r.top, info.top) > 0; }).length;
    return { crossing, tabs: tabs.length, overlap };
  })()`);
  const fitOk = !fit.crossing.length && !fit.overlap;
  failed ||= !fitOk;
  console.log(`${fitOk ? 'ok   ' : 'FAIL '}at 390 px: ${fit.tabs} tabs, ${fit.overlap} under the info button, ${fit.crossing.length} room names on walls${fit.crossing.length ? ` (${fit.crossing.join(', ')})` : ''}`);
  const gestures: [string, (i: number) => P[], boolean, string, (() => Promise<void>) | undefined][] = [
    ['pan', (i) => [[cx - 100 + i * 3, cy + i]], false, view, undefined],
    ['pinch', (i) => turn(0, 60 + i * 1.5), true, view, temperature],
    ['rotate', (i) => turn(i * 1.5, 90), true, view, temperature],
    ['pinch, light switched midway', (i) => turn(0, 60 + i * 1.5), true, 'light', light],
  ];
  for (const [name, path, judged, inView, midway] of gestures) {
    if (midway === light && !lightEntity) continue;
    await page.evaluate(`${CARD}.setView(${JSON.stringify(inView)})`);
    await reset();
    await sleep(800);
    const [raw, tr] = await traced(page, () => frames(page, path, midway));
    const f = raw.sort((a, b) => a - b);
    const q = (p: number) => f[Math.min(f.length - 1, Math.floor(p * f.length))]!;
    const p95 = q(0.95);
    const max = f.at(-1)!;
    const ok = !judged || (p95 <= 20 && max <= 50);
    failed ||= !ok;
    console.log(`${judged ? (ok ? 'ok   ' : 'FAIL ') : '     '}${name}: ${f.length} frames, p50 ${q(0.5).toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${max.toFixed(1)} ms, over 50 ms: ${f.filter((t) => t > 50).length}`);
    console.log(`       per move: main thread ${(tr.task / MOVES).toFixed(1)} ms, style ${(tr.style / MOVES).toFixed(2)}, layout ${(tr.layout / MOVES).toFixed(2)}, paint ${(tr.paint / MOVES).toFixed(2)}, raster ${(tr.raster / MOVES).toFixed(1)} ms; longest task ${tr.longest[0].toFixed(0)} ms (${tr.longest[1]})`);
  }
  // The ordinary views a phone shows, each also with an iPhone's safe area above the top
  // bar, which makes the bar taller than --header-height.
  for (const casePath of ['/phone-masonry/plan', '/phone-sections/plan', '/phone-tabs/plan', '/home-plan/plan']) {
    for (const inset of [undefined, 47]) {
      const c = await openDashboard(credentialsFile, { phone: true, view: 'light', path: casePath, safeAreaTop: inset });
      try {
        const ok = await barCheck(c, `${casePath}${inset ? `, safe area ${inset}` : ''}`);
        failed ||= !ok;
        for (const p of c.problems) console.error(`error: ${p}`);
        failed ||= c.problems.length > 0;
      } finally {
        c.close();
      }
    }
  }
  for (const p of page.problems) console.error(`error: ${p}`);
  failed ||= page.problems.length > 0;
} finally {
  page.close();
}
process.exitCode = failed ? 1 : 0;
