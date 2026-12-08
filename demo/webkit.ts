/**
 * Gesture frame times in WebKit, the engine of Safari on the iPhone: Playwright's WebKit build with
 * the iPhone 17 descriptor (402 x 681 CSS px at device scale 3, mobile viewport, touch), headless.
 * Usage: node demo/webkit.ts <credentials-file> [view] [dashboard-path]
 * Pan, pinch and rotate as pointer events dispatched in the page every 8 ms (Playwright's WebKit
 * has no multi-touch input), frame intervals from requestAnimationFrame, and per long frame the
 * card's own work inside it: pointermove handlers, Lit updates, underlay paints, decluttering and
 * matrix writes; a long frame with little of that is rendering time. Cases: a room temperature
 * changed midway through pinch and rotate, a light switched midway through a pinch in the light
 * view, and a pinch starting right after a light switched, whose state change waits for rest.
 * Acceptance (pinch, rotate and the light cases): p95 frame during the gesture <= 21 ms; the
 * release frame, one repaint of the plan sharp at its new scale, <= 60 ms, <= 95 ms when a state
 * change waited for rest; no other frame over 33 ms. WebKit on a Mac runs
 * several times faster than an iPhone, and the browser's own touch handling is not part of it.
 * The card is the current dist/, as in the other test scripts.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { devices, webkit } from 'playwright';
import { CARD, exitOnSignals, login } from './cdp.ts';
import { helper } from './real.ts';

type P = [number, number];
const MOVES = 60;
const MOVE_MS = 8;
const DEVICE = 'iPhone 17';

const [credentialsFile, view = 'heating', path] = process.argv.slice(2);
if (!credentialsFile) {
  console.error('usage: node demo/webkit.ts <credentials-file> [view] [dashboard-path]');
  process.exit(2);
}
const { url: base, username, password } = JSON.parse(readFileSync(credentialsFile, 'utf8')) as Record<string, string>;
const tokens = await login(base!, username!, password!);
const bundle = fileURLToPath(new URL('../dist/home-plan-card.js', import.meta.url));

// Playwright kills its browser in an 'exit' handler; a signal such as a run's alarm must reach it.
exitOnSignals();
const browser = await webkit.launch();
let failed = false;
try {
  const context = await browser.newContext({ ...devices[DEVICE], colorScheme: 'dark' });
  await context.addInitScript(
    ([origin, t, v]) => {
      if (location.origin === origin) {
        localStorage.setItem('hassTokens', t);
        localStorage.setItem('home-plan-card:view', v);
      }
    },
    [base!, JSON.stringify(tokens), view] as const,
  );
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`exception: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`console.error: ${m.text()}`));
  await page.route('**/local/home-plan/home-plan-card*', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'cache-control': 'no-store' }, body: readFileSync(bundle) }),
  );
  await page.goto(`${base}${path ?? '/home-plan/plan'}`);
  await page.waitForFunction(`!!${CARD}?.shadowRoot?.querySelector('ha-card')`, undefined, { timeout: 30000 });
  await page.waitForTimeout(1500);
  const ev = <T>(expression: string) => page.evaluate(expression) as Promise<T>;
  console.log(`WebKit ${browser.version()}, ${DEVICE}: ${JSON.stringify(devices[DEVICE]!.viewport)} at ${devices[DEVICE]!.deviceScaleFactor}x, ${path ?? '/home-plan/plan'}`);

  const devicesOfPlan = await ev<{ kind: string; entity: string }[]>(`${CARD}.config.plan.devices ?? []`);
  const first = (kind: string) => devicesOfPlan.find((d) => d.kind === kind)?.entity;
  const temperatureHelper = path ? helper('number', first('temperature') ?? '') : 'input_number.kids_temperature';
  const lightEntity = path ? first('light') : 'light.living_light';
  // Every service call goes through the page's own Home Assistant connection.
  const call = (domain: string, service: string, data: Record<string, unknown>) =>
    `${CARD}.hass.callService(${JSON.stringify(domain)}, ${JSON.stringify(service)}, ${JSON.stringify(data)})`;
  const temperature = `(() => {
    const card = ${CARD};
    const now = Number(card.hass.states[${JSON.stringify(temperatureHelper)}]?.state ?? 20);
    card.hass.callService('input_number', 'set_value', { entity_id: ${JSON.stringify(temperatureHelper)}, value: Math.round((now < 25 ? now + 0.5 : now - 0.5) * 10) / 10 });
  })()`;
  const toggleLight = call('light', 'toggle', { entity_id: lightEntity });
  const lightOff = call('light', 'turn_off', { entity_id: lightEntity });
  const lightOn = call('light', 'turn_on', { entity_id: lightEntity, brightness: 255 });

  // Instrument the card once: timed spans of its own work, logged with their start time.
  await ev(`(() => {
    const card = ${CARD};
    window.__spans = [];
    const wrap = (obj, name, label) => {
      const orig = obj[name].bind(obj);
      obj[name] = (...a) => { const t = performance.now(); try { return orig(...a); } finally { window.__spans.push([label, t, performance.now() - t]); } };
    };
    wrap(card, 'update', 'lit update');
    wrap(card, 'paint', 'underlay paint');
    wrap(card, 'declutter', 'declutter');
    wrap(card._controller, 'write', 'matrix write');
    let t0 = 0;
    window.addEventListener('pointermove', () => { t0 = performance.now(); }, true);
    window.addEventListener('pointermove', () => window.__spans.push(['pointermove', t0, performance.now() - t0]));
  })()`);

  const box = await ev<{ x: number; y: number; w: number; h: number }>(`(() => {
    const r = ${CARD}.shadowRoot.querySelector('.viewport').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  })()`);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const turn = (deg: number, r: number): P[] => {
    const a = (deg * Math.PI) / 180;
    return [[cx - r * Math.cos(a), cy - r * Math.sin(a)], [cx + r * Math.cos(a), cy + r * Math.sin(a)]];
  };
  const steps = (f: (i: number) => P[]) => Array.from({ length: MOVES + 1 }, (_, i) => f(i));

  /**
   * dsn~selection-action-bar~3: with the page scrolled to the top, a tap on a device brings the whole
   * card, action bar included, on screen below Home Assistant's top bar, and the card fits the window
   * below it. `label` names the dashboard in the report.
   */
  async function barCheck(p: typeof page, label: string): Promise<boolean> {
    const evp = <T>(expression: string) => p.evaluate(expression) as Promise<T>;
    await evp(`(() => { ${CARD}.setView('light'); ${CARD}._controller.reset(); window.scrollTo(0, 0); })()`);
    await p.waitForTimeout(600);
    const sizeExpr = `(() => { const r = ${CARD}.shadowRoot.querySelector('.viewport').getBoundingClientRect(); return r.width.toFixed(1) + 'x' + r.height.toFixed(1); })()`;
    const sizeBefore = await evp<string>(sizeExpr);
    const at = await evp<P | null>(`(() => {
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
    await evp(`(() => {
      for (const el of ${CARD}.shadowRoot.querySelectorAll('.device')) {
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        if (y <= 0 || y >= innerHeight - 2 || x <= 0 || x >= innerWidth) continue;
        const o = { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, button: 0, bubbles: true, composed: true, cancelable: true };
        el.dispatchEvent(new PointerEvent('pointerdown', o));
        el.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 }));
        return;
      }
    })()`);
    await p.waitForTimeout(800);
    const m = await evp<{ header: number; cardTop: number; vpBottom: number; top: number; bottom: number; card: number; inner: number } | null>(`(() => {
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
    await evp(`${CARD}._selected = undefined`);
    return ok;
  }

  /** Runs one gesture in the page; returns frame intervals and the long frames with the card's work inside them. */
  const gesture = (points: P[][], midway?: string) =>
    ev<{ intervals: number[]; during: number[]; long: { at: number; ms: number; work: [string, number][] }[]; release: number; others: number[] }>(`(async () => {
      const points = ${JSON.stringify(points)};
      const vp = ${CARD}.shadowRoot.querySelector('.viewport');
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const send = (type, pts, target) => pts.forEach(([x, y], id) => (target ?? vp).dispatchEvent(new PointerEvent(type, {
        pointerId: id + 1, pointerType: 'touch', isPrimary: id === 0, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        bubbles: true, composed: true, cancelable: true,
      })));
      window.__spans = [];
      const frames = [];
      let stop = false;
      const f = (t) => { frames.push(t); if (!stop) requestAnimationFrame(f); };
      requestAnimationFrame(f);
      // The frame loop runs 10 frames before the pointer goes down: the first frames after an idle
      // page are slow to start whatever the page does, and are no part of the gesture.
      while (frames.length < 10) await new Promise((r) => requestAnimationFrame(r));
      const first = frames.length - 1;
      send('pointerdown', points[0]);
      for (let i = 1; i < points.length; i++) {
        send('pointermove', points[i]);
        if (i === ${MOVES / 4} && ${midway ? 'true' : 'false'}) ${midway ?? 'null'};
        await sleep(${MOVE_MS});
      }
      const up = performance.now();
      send('pointerup', points.at(-1));
      await sleep(300);
      stop = true;
      const gestureFrames = frames.slice(first);
      const intervals = gestureFrames.slice(1).map((v, i) => v - gestureFrames[i]);
      const long = [];
      for (let i = first + 1; i < frames.length; i++) {
        const ms = frames[i] - frames[i - 1];
        if (ms <= 20) continue;
        const sums = new Map();
        for (const [label, t, d] of window.__spans) if (t >= frames[i - 1] && t < frames[i]) sums.set(label, (sums.get(label) ?? 0) + d);
        long.push({ at: Math.round(frames[i - 1] - frames[first]), ms, work: [...sums].map(([k, v]) => [k, Math.round(v * 10) / 10]) });
      }
      // During the gesture: frames ending before the pointer went up. The release frame: the
      // longest frame ending after it; every other frame counts against the 33 ms limit.
      const during = [];
      let release = 0;
      let at = -1;
      for (let i = first + 1; i < frames.length; i++) {
        const ms = frames[i] - frames[i - 1];
        if (frames[i] < up) during.push(ms);
        else if (ms > release) (release = ms), (at = i);
      }
      const others = [];
      for (let i = first + 1; i < frames.length; i++) if (i !== at) others.push(frames[i] - frames[i - 1]);
      return { intervals, during, long, release, others };
    })()`);

  const cases: [string, P[][], boolean, string, string | undefined, string | undefined][] = [
    ['pan', steps((i) => [[cx - 100 + i * 3, cy + i]]), false, view, undefined, undefined],
    ['pinch', steps((i) => turn(0, 60 + i * 1.5)), true, view, temperature, undefined],
    ['rotate', steps((i) => turn(i * 1.5, 90)), true, view, temperature, undefined],
    ['pinch, light switched midway', steps((i) => turn(0, 60 + i * 1.5)), true, 'light', toggleLight, undefined],
    ['pinch right after a light switched', steps((i) => turn(0, 60 + i * 1.5)), true, 'light', undefined, 'switched'],
  ];
  for (const [name, points, judged, inView, midway, before] of cases) {
    await ev(`${CARD}.setView(${JSON.stringify(inView)})`);
    await ev(`${CARD}._controller.reset()`);
    if (before === 'switched') {
      await ev(lightOff);
      await page.waitForTimeout(1000);
      // The pinch starts as soon as the switch call returns, so the light's state change and its
      // glow's paint arrive while the plan moves and wait for rest.
      await ev(lightOn);
    } else {
      await page.waitForTimeout(800);
    }
    const { intervals, during, long, release, others } = await gesture(points, midway);
    const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
    const q = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] ?? 0;
    const [f, d] = [sorted(intervals), sorted(during)];
    const p95 = q(d, 0.95);
    // A state change during the gesture waits for rest and renders with the release repaint.
    const releaseLimit = midway || before === 'switched' ? 95 : 60;
    const over = others.filter((t) => t > 33).length;
    const ok = !judged || (p95 <= 21 && release <= releaseLimit && over === 0);
    failed ||= !ok;
    console.log(
      `${judged ? (ok ? 'ok   ' : 'FAIL ') : '     '}${name}: ${f.length} frames, p50 ${q(f, 0.5).toFixed(1)} ms; during the gesture p95 ${p95.toFixed(1)} ms; ` +
        `release frame ${release.toFixed(1)} ms (limit ${releaseLimit}); other frames over 33 ms: ${over}`,
    );
    for (const l of long) console.log(`       long frame at ${l.at} ms: ${l.ms.toFixed(1)} ms; card work: ${l.work.map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
    await page.waitForTimeout(500);
  }
  // A light switched at rest, no gesture: every frame from the switch until 900 ms later, which
  // covers the state change, the glow's paint and its 300 ms fade.
  for (let run = 0; run < 1; run++) {
    await ev(`${CARD}.setView('light')`);
    await ev(`${CARD}._controller.reset()`);
    await ev(lightOff);
    await page.waitForTimeout(1200);
    const rest = await ev<{ intervals: number[]; fade: number[] }>(`(async () => {
      const frames = [];
      let stop = false;
      const f = (t) => { frames.push(t); if (!stop) requestAnimationFrame(f); };
      requestAnimationFrame(f);
      while (frames.length < 10) await new Promise((r) => requestAnimationFrame(r));
      const first = frames.length - 1;
      const canvases = [...${CARD}.shadowRoot.querySelectorAll('canvas.underlay')];
      let swapped = 0;
      const mo = new MutationObserver(() => { swapped ||= performance.now(); });
      for (const c of canvases) mo.observe(c, { attributes: true, attributeFilter: ['class'] });
      ${lightOn};
      await new Promise((r) => setTimeout(r, 900));
      stop = true;
      mo.disconnect();
      const intervals = [];
      const fade = [];
      for (let i = first + 1; i < frames.length; i++) {
        const ms = frames[i] - frames[i - 1];
        intervals.push(ms);
        if (swapped && frames[i] > swapped && frames[i] <= swapped + 300) fade.push(ms);
      }
      return { intervals, fade };
    })()`);
    const max = Math.max(...rest.intervals);
    const fadeMax = rest.fade.length ? Math.max(...rest.fade) : 0;
    const ok = max <= 33;
    failed ||= !ok;
    console.log(`${ok ? 'ok   ' : 'FAIL '}light switched at rest: ${rest.intervals.length} frames, max ${max.toFixed(1)} ms; fade: ${rest.fade.length} frames, max ${fadeMax.toFixed(1)} ms`);
  }
  // dsn~selection-action-bar~3: the panel view, and the ordinary views the card meets on a phone.
  failed ||= !(await barCheck(page, path ?? '/home-plan/plan'));
  // Panel view (the demo's "Plan" view), page at scroll 0: the card fills the window below the top
  // bar, so the header, the plan and the bar's row are all on screen and the document does not scroll.
  {
    await ev('window.scrollTo(0, 0)');
    await page.waitForTimeout(300);
    const p = await ev<{ header: number; cardTop: number; barBottom: number; inner: number; scroll: number; panel: boolean } | null>(`(() => {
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
  // The ordinary views a phone shows: cards above leave less room, and view tabs grow the top bar.
  for (const casePath of ['/phone-masonry/plan', '/phone-sections/plan', '/phone-tabs/plan']) {
    const c = await context.newPage();
    c.on('pageerror', (e) => problems.push(`exception: ${e.message}`));
    c.on('console', (m) => m.type() === 'error' && problems.push(`console.error: ${m.text()}`));
    await c.route('**/local/home-plan/home-plan-card*', (route) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'cache-control': 'no-store' }, body: readFileSync(bundle) }),
    );
    await c.goto(`${base}${casePath}`);
    await c.waitForFunction(`!!${CARD}?.shadowRoot?.querySelector('ha-card')`, undefined, { timeout: 30000 });
    await c.waitForTimeout(1500);
    try {
      const ok = await barCheck(c, casePath);
      failed ||= !ok;
    } finally {
      await c.close();
    }
  }
  // A phone: 390 x 844 CSS px with a 47 px top safe area, which Home Assistant's top bar
  // carries as padding while --header-height stays 56. [impl->dsn~selection-action-bar~3]
  {
    const safe = await browser.newContext({ ...devices[DEVICE], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    const c = await safe.newPage();
    c.on('pageerror', (e) => problems.push(`exception: ${e.message}`));
    c.on('console', (m) => m.type() === 'error' && problems.push(`console.error: ${m.text()}`));
    await c.route('**/local/home-plan/home-plan-card*', (route) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'cache-control': 'no-store' }, body: readFileSync(bundle) }),
    );
    await c.goto(`${base}${path ?? '/home-plan/plan'}`);
    await c.waitForFunction(`!!${CARD}?.shadowRoot?.querySelector('ha-card')`, undefined, { timeout: 30000 });
    await c.waitForTimeout(1500);
    try {
      const padded = await c.evaluate(`(() => {
        const find = (root) => {
          for (const el of root.querySelectorAll('div.header')) {
            const r = el.getBoundingClientRect();
            if (r.width > 300 && r.top < 10 && r.height > 20) { el.style.paddingTop = '47px'; return true; }
          }
          for (const el of root.querySelectorAll('*')) if (el.shadowRoot && find(el.shadowRoot)) return true;
          return false;
        };
        const hit = find(document);
        window.dispatchEvent(new Event('resize'));
        return hit;
      })()`);
      await c.waitForTimeout(800);
      if (!padded) console.log('note: no header element to pad with a safe area');
      const ok = await barCheck(c, `${path ?? '/home-plan/plan'}, safe area 47 on 390x844`);
      failed ||= !ok;
    } finally {
      await c.close();
      await safe.close();
    }
  }
  for (const p of problems) console.error(`error: ${p}`);
  failed ||= problems.length > 0;
} finally {
  await browser.close();
}
process.exitCode = failed ? 1 : 0;
