/**
 * Editor checks on a separate Home Assistant (never the demo a user tries the card on).
 * Usage: node demo/editor.ts [credentials.json] [out-dir] <step> [room | driver]
 * Without an out-dir, evidence goes to runs/editor-<step>-<time>/ in the state directory.
 * Steps: probe (what escapes HA's card editor dialog, Chrome and WebKit); draw (drawing from an
 * empty plan: rooms, shared walls, doors and windows, undo and redo, Save and Cancel, by Chrome
 * mouse, Chrome touch and WebKit touch); picker (lengths, grid, typed lengths, corners, sliding
 * doors, entities placed from the picker, door contacts, problem markers, the same three ways);
 * backdrop (picture loaded, moved, turned, faded, locked, restored in a fresh profile, Scale tool);
 * realplan (the real plan's card JSON in the data directory opened and saved unchanged, then
 * redrawn over a screenshot of it, scaled on the widest room or the room named by [room], numbers
 * only, Chrome mouse); measure (the full-window drawing area by mouse and touch
 * in Chrome and WebKit, and a touch pinch inside it); heaters (placed, sized, slid, climate
 * attached, typed and detached, deleted, undo and redo, saved valid; the demo plan with its heaters
 * saved unchanged; one driver when [driver] names chrome-mouse, chrome-touch or webkit-touch).
 */
import { chmodSync, copyFileSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { pictureMatrix } from '../src/editor/backdrop.ts';
import { nearestWall } from '../src/editor/tools.ts';
import { apply } from '../src/transform.ts';
import { devices, webkit, type ElementHandle, type Route } from 'playwright';
import { login, openDashboard, sleep } from './cdp.ts';
import { validatePlan, type Plan } from '../src/plan.ts';
import { demoPlan } from './home.ts';
import { credentialsArg, paths, runDir } from './paths.ts';

const STEPS = ['probe', 'draw', 'picker', 'backdrop', 'realplan', 'measure', 'heaters', 'heater-chip', 'discover'];
const [credentialsFile, rest] = credentialsArg(process.argv.slice(2));
const at = rest.findIndex((a) => STEPS.includes(a));
if (at < 0 || at > 1) {
  console.error(`usage: node demo/editor.ts [credentials.json] [out-dir] <${STEPS.join('|')}> [room]`);
  process.exit(2);
}
const step = rest[at]!;
const roomArg = rest[at + 1];
const outDir = at === 1 ? rest[0]! : runDir(`editor-${step}`);
mkdirSync(outDir, { recursive: true });
const { url: base } = JSON.parse(readFileSync(credentialsFile, 'utf8')) as { url: string };
// The chip step runs on the demo's own "Plan editor" dashboard, whose config it restores afterwards.
if (/:8123\b/.test(base) && step !== 'heater-chip') throw new Error('editor.ts: refuses the demo instance on port 8123');
const DEEP = `(pred) => { const walk = (root) => { for (const el of root.querySelectorAll('*')) { if (pred(el)) return el; if (el.shadowRoot) { const f = walk(el.shadowRoot); if (f) return f; } } }; return walk(document); }`;
const ws = (m: unknown) => `document.querySelector('home-assistant').hass.connection.sendMessagePromise(${JSON.stringify(m)}).catch((e) => ({ error: String(e?.message ?? e) }))`;
/** A storage dashboard "editor-test" holding one card, so its card editor dialog can be opened. */
const saveCard = (card: unknown) => [
  ws({ type: 'lovelace/dashboards/create', url_path: 'editor-test', title: 'Editor test', mode: 'storage', show_in_sidebar: false, require_admin: false }),
  ws({ type: 'lovelace/config/save', url_path: 'editor-test', config: { views: [{ title: 'T', path: 't', type: 'panel', cards: [card] }] } }),
];
const openDialog = `(${DEEP})((el) => el.localName === 'ha-button' && /bearbeiten|edit/i.test(el.textContent || '') && el.getRootNode().host?.localName === 'hui-card-options').click()`;
const STUB = `(() => { if (!customElements.get('hp-stub-editor')) customElements.define('hp-stub-editor', class extends HTMLElement { setConfig() {} set hass(v) {} connectedCallback() { this.style.cssText = 'display:block;height:300px'; } });
  customElements.get('home-plan-card').getConfigElement = () => document.createElement('hp-stub-editor'); })()`;
/** Overlay candidates attached inside a stub editor in the dialog; input is sent from outside. */
const probe = `// Overlay candidates attached inside a stub editor in HA's card editor dialog; real input is sent from outside.
window.__deep = (pred) => { const walk = (root) => { for (const el of root.querySelectorAll('*')) { if (pred(el)) return el; if (el.shadowRoot) { const f = walk(el.shadowRoot); if (f) return f; } } }; return walk(document); };
window.__chain = () => { const out = []; let n = __deep((el) => el.localName === 'hp-stub-editor');
  while (n) { const p = n.parentElement ?? n.getRootNode().host; if (!p) break; const cs = getComputedStyle(p);
    if (p.localName === 'dialog' || cs.transform !== 'none' || cs.filter !== 'none' || cs.contain !== 'none' || (cs.willChange && cs.willChange !== 'auto'))
      out.push(\`\${p.localName}\${p.localName === 'dialog' ? (p.matches(':modal') ? '(modal)' : '(non-modal)') : ''}\${cs.transform !== 'none' ? ' transform' : ''}\${cs.filter !== 'none' ? ' filter' : ''}\${cs.contain !== 'none' ? ' contain:' + cs.contain : ''}\`);
    n = p; } return out; };
window.__attach = (kind) => {
  const stub = __deep((el) => el.localName === 'hp-stub-editor');
  const root = stub.shadowRoot ?? stub.attachShadow({ mode: 'open' });
  const d = document.createElement('div'); d.id = 'cand-' + kind;
  d.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;border:0;padding:0;background:rgba(255,0,0,.35);z-index:2147483647';
  window.__hits = [];
  for (const t of ['pointerdown', 'touchstart', 'click']) d.addEventListener(t, () => __hits.push(t));
  if (kind === 'popover') d.setAttribute('popover', 'manual');
  (kind === 'body' ? document.body : root).append(d);
  if (kind === 'popover') d.showPopover();
  const b = d.getBoundingClientRect(); window.__cand = d;
  return JSON.stringify({ rect: [b.left, b.top, b.width, b.height].map(Math.round), inert: !!d.closest('[inert]') });
};
window.__detach = () => { const h = __hits.join(','); __cand?.remove(); return h || 'none'; };
`;

async function chromeProbe(): Promise<void> {
  const page = await openDashboard(credentialsFile!, { width: 1280, height: 800, dark: false, path: '/' });
  try {
    for (let i = 0; i < 40 && !(await page.evaluate<boolean>(`!!document.querySelector('home-assistant')?.hass?.connection`)); i++) await sleep(250);
    for (const s of saveCard({ type: 'custom:home-plan-card', plan: { rooms: [{ id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }] } })) await page.evaluate(s);
    for (const kind of ['fixed', 'popover', 'body']) {
      await page.send('Page.navigate', { url: `${base}/editor-test/t?edit=1` });
      await sleep(6000);
      await page.evaluate(STUB); await page.evaluate(openDialog); await sleep(3000);
      await page.evaluate(probe);
      if (kind === 'fixed') console.log('chrome ancestors:', JSON.stringify(await page.evaluate(`__chain()`)));
      const a = await page.evaluate<string>(`__attach('${kind}')`);
      await sleep(300);
      await page.screenshot(join(outDir, `probe-chrome-${kind}.png`));
      for (const [x, y] of [[640, 400], [10, 10], [1270, 790]]) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
      await sleep(300);
      const hits = await page.evaluate<string>(`window.__hits ? __hits.join(',') || 'none' : 'gone'`);
      const open = await page.evaluate<boolean>(`!!__deep((el) => el.localName === 'hp-stub-editor')`);
      console.log(`chrome ${kind}: ${a}; events from clicks at centre, top left, bottom right: ${hits}; dialog still open: ${open}`);
    }
  } finally { page.close(); }
}

async function webkitProbe(): Promise<void> {
  const { url, username, password } = JSON.parse(readFileSync(credentialsFile!, 'utf8')) as Record<string, string>;
  const tokens = await login(url!, username!, password!);
  const b = await webkit.launch();
  try {
    const c = await b.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, userAgent: devices['iPad Pro 11 landscape']?.userAgent });
    await c.addInitScript(([o, t]: readonly [string, string]) => { if (location.origin === o) localStorage.setItem('hassTokens', t); }, [url!, JSON.stringify(tokens)] as const);
    const p = await c.newPage();
    for (const kind of ['fixed', 'popover', 'body']) {
      await p.goto(`${url}/editor-test/t?edit=1`); await p.waitForTimeout(7000);
      await p.evaluate(STUB); await p.evaluate(openDialog); await p.waitForTimeout(3000);
      await p.evaluate(probe);
      if (kind === 'fixed') console.log('webkit ancestors:', JSON.stringify(await p.evaluate(`__chain()`)));
      const a = await p.evaluate(`__attach('${kind}')`);
      await p.waitForTimeout(300);
      await p.screenshot({ path: join(outDir, `probe-webkit-${kind}.png`) });
      for (const [x, y] of [[590, 410], [10, 10], [1170, 810]] as const) await p.touchscreen.tap(x, y);
      await p.waitForTimeout(300);
      const hits = await p.evaluate(`window.__hits ? __hits.join(',') || 'none' : 'gone'`);
      const open = await p.evaluate(`!!__deep((el) => el.localName === 'hp-stub-editor')`);
      console.log(`webkit ${kind}: ${a}; events from taps at centre, top left, bottom right: ${hits}; dialog still open: ${open}`);
    }
  } finally { await b.close(); }
}

/** Two rooms side by side, a door between them, a light: enough to draw and to rename. */
const PLAN = {
  rooms: [
    { id: 'living', name: 'Living', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] },
    { id: 'office', name: 'Office', polygon: [[400, 0], [700, 0], [700, 300], [400, 300]] },
  ],
  openings: [{ kind: 'door', at: [400, 150], width: 90 }],
  devices: [{ entity: 'light.living_light', kind: 'light', position: [200, 150] }],
};
const ED = `(${DEEP})((el) => el.localName === 'home-plan-card-editor')`;
const FW = `(${DEEP})((el) => el.localName === 'home-plan-full-window')`;
const dialogButton = (re: string) => `(() => { const d = (${DEEP})((el) => el.localName === 'hui-dialog-edit-card'); const b = [...d.shadowRoot.querySelectorAll('ha-button, mwc-button, button')].find((b) => new RegExp(${JSON.stringify(re)}, 'i').test(b.textContent.trim())); if (!b) return 'missing'; b.click(); return b.textContent.trim(); })()`;
type Pt = readonly [number, number];
interface Driver {
  name: string;
  evaluate<T>(js: string): Promise<T>;
  shot(file: string): Promise<void>;
  tap(p: Pt): Promise<void>;
  drag(a: Pt, b: Pt): Promise<void>;
  /** A drag from a to b that runs `during` before letting go. */
  hold(a: Pt, b: Pt, during: () => Promise<void>): Promise<void>;
  /** Ctrl-Z or Shift-Ctrl-Z when the driver has keys, else the toolbar button. */
  undo(redo: boolean): Promise<void>;
  /** Two fingers spreading around p; undefined where the driver has no multi-touch. */
  pinch?(p: Pt): Promise<void>;
  open(path?: string): Promise<void>;
  problems(): string[];
  /** Sets the file of an <input type=file> in the full window. */
  upload(selector: string, file: string): Promise<void>;
  /** DevTools protocol, Chrome only. */
  send?(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
}
const FWJ = `(${DEEP})((el) => el.localName === 'home-plan-full-window')`;
const planJs = `JSON.stringify(${FWJ}.history.plan)`;
const client = (d: Driver, p: Pt) => d.evaluate<Pt>(`${FWJ}.controller.clientPoint(${JSON.stringify(p)})`);
const scaleJs = `(() => { const m = ${FWJ}.controller.matrix(); return Math.hypot(m[0], m[1]); })()`;
const ui = (js: string) => `(() => { const r = ${FWJ}.shadowRoot; ${js} })()`;
const tool = (d: Driver, t: string) => d.evaluate(ui(`r.querySelector('[data-tool=${t}]').click(); return 1;`));
const field = (d: Driver, sel: string, value: string) =>
  d.evaluate(ui(`const i = r.querySelector(${JSON.stringify(sel)}); if (!i) throw new Error('no ' + ${JSON.stringify(sel)} + ' in ' + r.querySelector('aside')?.innerHTML.replace(/<!--[^>]*-->/g, '').slice(0, 300)); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('change')); return i.value;`));
const storedPlan = async (d: Driver, urlPath = 'editor-test') => {
  const c = await d.evaluate<{ views: { cards: { plan: Plan }[] }[] }>(ws({ type: 'lovelace/config', url_path: urlPath }));
  return c.views[0]!.cards[0]!.plan;
};
const add = (p: Pt, dx: number, dy: number): Pt => [p[0] + dx, p[1] + dy];

/** Acceptance a–f of editor stage 2 on one driver; prints one line per check. */
async function drawScenario(d: Driver): Promise<boolean> {
  let ok = true;
  const check = (name: string, pass: boolean, detail: unknown = '') => {
    ok &&= pass;
    console.log(`${d.name} ${pass ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  };
  const shot = (n: string) => d.shot(join(outDir, `draw-${d.name}-${n}.png`));
  for (const s of saveCard({ type: 'custom:home-plan-card', plan: { rooms: [] } })) await d.evaluate(s);
  await d.open();
  check('empty plan opens the full window', await d.evaluate<boolean>(`!!${FWJ}?.matches(':popover-open')`));
  await shot('0-empty');
  const states: string[] = [await d.evaluate<string>(planJs)];
  const step = async () => { states.push(await d.evaluate<string>(planJs)); };
  const plan = async () => JSON.parse(await d.evaluate<string>(planJs)) as Plan;
  const px = await d.evaluate<number>(scaleJs); // screen px per cm

  // a. Two rooms side by side, the second started 3 px off the first.
  await tool(d, 'room');
  await d.drag(await client(d, [0, 0]), await client(d, [400, 300]));
  await step();
  const A = (await plan()).rooms[0]!.polygon;
  const [ax1, ay0, ay1] = [A[1]![0], A[0]![1], A[2]![1]];
  await d.drag(add(await client(d, [ax1, ay0]), 3, 2), add(await client(d, [ax1 + 300, ay1]), 0, -2));
  await step();
  const B = (await plan()).rooms[1]?.polygon;
  check('a. second room drawn beside the first takes its edge', !!B && B[0]![0] === ax1 && B[0]![1] === ay0 && B[2]![1] === ay1, { A, B });
  await shot('1-two-rooms');

  // b. L-shaped room by taps (2 px off each corner); the 6th tap places the last corner, the 7th on the first corner closes.
  for (const [x, y] of [[0, 400], [400, 400], [400, 500], [200, 500], [200, 700], [0, 700]] as const) {
    await d.tap(add(await client(d, [x, y]), 2, -2));
  }
  const open6 = (await plan()).rooms.length === 2 && (await d.evaluate<number>(`${FWJ}._draft.length`)) === 6;
  check('a3. six taps leave the L open', open6);
  await d.tap(add(await client(d, [0, 400]), 3, 1));
  await step();
  const L = (await plan()).rooms[2]?.polygon ?? [];
  const right = L.length === 6 && L.every((p, i) => { const q = L[(i + 1) % L.length]!; return p[0] === q[0] || p[1] === q[1]; });
  check('b. L-shaped room by taps, closed, all right angles', right, L);
  await shot('2-l-room');

  // d. Door on the shared wall and window on the first room's top wall by tap; a tap off any wall changes nothing.
  await tool(d, 'door');
  await d.tap(add(await client(d, [ax1, 150]), 2, 0));
  await step();
  await tool(d, 'window');
  await d.tap(add(await client(d, [200, ay0]), 0, -3));
  await step();
  const o = (await plan()).openings ?? [];
  check('d. door and window placed by tap', o.length === 2 && o[0]!.kind === 'door' && o[0]!.at[0] === ax1 && o[0]!.width === 90 && o[1]!.kind === 'window' && o[1]!.at[1] === ay0 && o[1]!.width === 120, o);
  await tool(d, 'door');
  await d.tap(await client(d, [200, 150]));
  const message = await d.evaluate<string>(ui(`return r.querySelector('.message').textContent.trim();`));
  check('d. tap off any wall: message, no change', message === 'A door needs a wall' && (await d.evaluate<string>(planJs)) === states.at(-1), message);
  await shot('3-openings');

  // c. The shared wall dragged by 50 cm: the neighbour and the door follow.
  await tool(d, 'select');
  await d.tap(await client(d, [100, 100]));
  const from = await client(d, [ax1, (ay0 + ay1) / 2]);
  await d.drag(from, add(from, 50 * px, 0));
  await step();
  const c1 = await plan();
  const nx = c1.rooms[0]!.polygon[1]![0];
  check('c. shared wall moved, neighbour and door follow', Math.abs(nx - ax1 - 50) <= 2 && c1.rooms[1]!.polygon[0]![0] === nx && c1.rooms[1]!.polygon[3]![0] === nx && c1.openings![0]!.at[0] === nx, { moved: nx - ax1, B: c1.rooms[1]!.polygon, door: c1.openings![0] });
  await shot('4-wall-moved');

  // Side panel: name, window width, door hinge; then an outdoor area by taps closed on its first corner.
  await field(d, 'aside input.name', 'Living');
  await step();
  await d.tap(await client(d, [200, ay0]));
  await field(d, 'aside input.width', '150');
  await step();
  await d.tap(await client(d, [nx, 150]));
  await field(d, 'aside select.hinge', 'start');
  await step();
  await shot('5-door-panel');
  await tool(d, 'outdoor');
  for (const p of [[600, 450], [900, 450], [900, 700], [602, 448]] as const) await d.tap(await client(d, p));
  await step();
  check('b. outdoor area closed by a tap on its first corner', (await plan()).outdoor?.[0]?.polygon.length === 3, (await plan()).outdoor);
  await shot('6-outdoor');

  if (d.pinch) {
    await tool(d, 'room');
    const before = await d.evaluate<number>(scaleJs);
    await d.pinch(await client(d, [500, 400]));
    const after = await d.evaluate<number>(scaleJs);
    check('8. two fingers in Room pinch the view and draw nothing', after > before * 1.3 && (await d.evaluate<string>(planJs)) === states.at(-1), { before, after });
    await tool(d, 'select');
  }

  // e. Undo the whole sequence and redo it.
  const n = states.length - 1;
  check('e. sequence length', n >= 10, n);
  let same = 0;
  for (let k = n - 1; k >= 0; k--) { await d.undo(false); if ((await d.evaluate<string>(planJs)) === states[k]) same++; }
  for (let k = 1; k <= n; k++) { await d.undo(true); if ((await d.evaluate<string>(planJs)) === states[k]) same++; }
  check('e. undo and redo return identical plans', same === 2 * n, `${same}/${2 * n}`);

  // f. Save stores; a later change cancelled is discarded.
  await d.evaluate(ui(`r.querySelector('button.done').click(); return 1;`));
  await sleep(600);
  await d.evaluate(dialogButton('^(speichern|save)$'));
  await sleep(2500);
  const saved = await storedPlan(d);
  check('f. Save stores the drawn plan', JSON.stringify(saved) === states[n], { rooms: saved.rooms.length, outdoor: saved.outdoor?.length, openings: saved.openings?.length });
  check('a. saved plan is valid', validatePlan(saved).ok, validatePlan(saved).ok ? '' : (validatePlan(saved) as { errors: string[] }).errors);
  console.log(`${d.name} saved plan: ${JSON.stringify(saved)}`);
  await d.open();
  await d.evaluate(`${ED}.shadowRoot.querySelector('button.draw').click()`);
  await sleep(1000);
  await tool(d, 'room');
  await d.drag(await client(d, [720, 0]), await client(d, [950, 250]));
  const changed = (await d.evaluate<string>(planJs)) !== states[n];
  await d.evaluate(ui(`r.querySelector('button.done').click(); return 1;`));
  await sleep(600);
  await d.evaluate(dialogButton('^(abbrechen|cancel)$'));
  await sleep(1200);
  await d.evaluate(`(() => { const box = (${DEEP})((el) => el.localName === 'dialog-box'); const b = box && [...box.shadowRoot.querySelectorAll('ha-button, mwc-button, button')].find((b) => /verwerfen|discard|ja|yes|ok/i.test(b.textContent.trim())); b?.click(); return 1; })()`);
  await sleep(1500);
  check('f. Cancel discards a change', changed && JSON.stringify(await storedPlan(d)) === states[n]);
  check('no console errors', d.problems().length === 0, d.problems().slice(0, 5));
  return ok;
}

async function chromeDriver(touch: boolean, credentials = credentialsFile!): Promise<Driver & { close(): void }> {
  const [w, h] = touch ? [1180, 820] : [1280, 800];
  const page = await openDashboard(credentials, { width: w, height: h, dark: false, path: '/', touch });
  for (let i = 0; i < 40 && !(await page.evaluate<boolean>(`!!document.querySelector('home-assistant')?.hass?.connection`)); i++) await sleep(250);
  const mouse = (type: string, [x, y]: Pt) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const touches = (type: string, ps: Pt[]) => page.send('Input.dispatchTouchEvent', { type, touchPoints: ps.map(([x, y], id) => ({ x, y, id })) });
  const key = (type: string, shift: boolean) => page.send('Input.dispatchKeyEvent', { type, key: shift ? 'Z' : 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 | (shift ? 8 : 0) });
  return {
    name: touch ? 'chrome-touch' : 'chrome-mouse',
    evaluate: (js) => page.evaluate(js),
    shot: (f) => page.screenshot(f),
    async tap(p) {
      if (touch) { await touches('touchStart', [p]); await touches('touchEnd', []); }
      else { await mouse('mousePressed', p); await mouse('mouseReleased', p); }
      await sleep(120);
    },
    async drag(a, b) {
      if (touch) await touches('touchStart', [a]); else await mouse('mousePressed', a);
      for (let i = 1; i <= 12; i++) {
        const p: Pt = [a[0] + ((b[0] - a[0]) * i) / 12, a[1] + ((b[1] - a[1]) * i) / 12];
        if (touch) await touches('touchMove', [p]); else await mouse('mouseMoved', p);
        await sleep(16);
      }
      if (touch) await touches('touchEnd', []); else await mouse('mouseReleased', b);
      await sleep(150);
    },
    async hold(a, b, during) {
      if (touch) await touches('touchStart', [a]); else await mouse('mousePressed', a);
      for (let i = 1; i <= 12; i++) {
        const p: Pt = [a[0] + ((b[0] - a[0]) * i) / 12, a[1] + ((b[1] - a[1]) * i) / 12];
        if (touch) await touches('touchMove', [p]); else await mouse('mouseMoved', p);
        await sleep(16);
      }
      await sleep(150);
      await during();
      if (touch) await touches('touchEnd', []); else await mouse('mouseReleased', b);
      await sleep(150);
    },
    async undo(redo) {
      if (touch) await page.evaluate(ui(`r.querySelector('[data-action=${redo ? 'redo' : 'undo'}]').click(); return 1;`));
      else { await key('rawKeyDown', redo); await key('keyUp', redo); }
      await sleep(80);
    },
    pinch: touch
      ? async ([x, y]) => {
          const pair = (s: number): Pt[] => [[x - s, y], [x + s, y]];
          await touches('touchStart', pair(40));
          for (let i = 1; i <= 15; i++) { await touches('touchMove', pair(40 + i * 6)); await sleep(16); }
          await touches('touchEnd', []);
          await sleep(400);
        }
      : undefined,
    async open(path = 'editor-test/t') { await page.send('Page.navigate', { url: `${base}/${path}?edit=1` }); await sleep(6000); await page.evaluate(openDialog); await sleep(3000); },
    problems: () => page.problems,
    async upload(sel, file) {
      const r = (await page.send('Runtime.evaluate', { expression: ui(`return r.querySelector(${JSON.stringify(sel)});`), returnByValue: false })) as { result: { objectId: string } };
      await page.send('DOM.setFileInputFiles', { files: [resolve(file)], objectId: r.result.objectId });
      await sleep(1200);
    },
    send: (m, p) => page.send(m, p),
    close: () => page.close(),
  };
}

async function webkitDriver(): Promise<Driver & { close(): Promise<void> }> {
  const { url, username, password } = JSON.parse(readFileSync(credentialsFile!, 'utf8')) as Record<string, string>;
  const tokens = await login(url!, username!, password!);
  const b = await webkit.launch();
  const c = await b.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, userAgent: devices['iPad Pro 11 landscape']?.userAgent });
  await c.addInitScript(([o, t]: readonly [string, string]) => { if (location.origin === o) localStorage.setItem('hassTokens', t); }, [url!, JSON.stringify(tokens)] as const);
  await c.route('**/local/home-plan/home-plan-card*', (route: Route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: readFileSync(new URL('../dist/home-plan-card.js', import.meta.url)) }));
  const p = await c.newPage();
  const problems: string[] = [];
  p.on('pageerror', (e) => problems.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await p.goto(`${url}/`); await p.waitForTimeout(6000);
  // Playwright has touch taps but no touch moves: taps are touches, drags run with the mouse pointer.
  return {
    name: 'webkit-touch',
    evaluate: (js) => p.evaluate(js),
    shot: async (f) => { await p.screenshot({ path: f }); },
    async tap([x, y]) { await p.touchscreen.tap(x, y); await p.waitForTimeout(120); },
    async drag(a, b2) { await p.mouse.move(a[0], a[1]); await p.mouse.down(); await p.mouse.move(b2[0], b2[1], { steps: 12 }); await p.mouse.up(); await p.waitForTimeout(150); },
    async hold(a, b2, during) { await p.mouse.move(a[0], a[1]); await p.mouse.down(); await p.mouse.move(b2[0], b2[1], { steps: 12 }); await p.waitForTimeout(150); await during(); await p.mouse.up(); await p.waitForTimeout(150); },
    async undo(redo) { await p.evaluate(ui(`r.querySelector('[data-action=${redo ? 'redo' : 'undo'}]').click(); return 1;`)); await p.waitForTimeout(80); },
    async open(path = 'editor-test/t') { await p.goto(`${url}/${path}?edit=1`); await p.waitForTimeout(6000); await p.evaluate(openDialog); await p.waitForTimeout(3000); },
    problems: () => problems,
    async upload(sel, file) {
      const h = await p.evaluateHandle(ui(`return r.querySelector(${JSON.stringify(sel)});`));
      await (h.asElement() as ElementHandle | null)!.setInputFiles(file);
      await p.waitForTimeout(1200);
    },
    close: () => b.close(),
  };
}

async function draw(): Promise<void> {
  const results: Record<string, boolean> = {};
  for (const touch of [false, true]) {
    const d = await chromeDriver(touch);
    try { results[d.name] = await drawScenario(d); } finally { d.close(); }
  }
  const w = await webkitDriver();
  try { results[w.name] = await drawScenario(w); } finally { await w.close(); }
  console.log(`draw: ${JSON.stringify(results)}`);
}

/** Centre of an element in the full window's shadow root, scrolled into view first. */
const centreOf = (d: Driver, sel: string) =>
  d.evaluate<Pt>(ui(`const el = r.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2];`));
const typeIn = (d: Driver, sel: string, value: string) =>
  d.evaluate(ui(`const i = r.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input')); return 1;`));
const ENTITIES = { light: 'light.living_light', climate: 'climate.living_thermostat', temperature: 'sensor.living_temperature', occupancy: 'binary_sensor.living_occupancy' } as const;

/** Acceptance a–g of editor stage 3 on one driver. */
async function pickerScenario(d: Driver): Promise<boolean> {
  let ok = true;
  const check = (name: string, pass: boolean, detail: unknown = '') => {
    ok &&= pass;
    console.log(`${d.name} ${pass ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  };
  const shot = (n: string) => d.shot(join(outDir, `picker-${d.name}-${n}.png`));
  const plan = async () => JSON.parse(await d.evaluate<string>(planJs)) as Plan;
  for (const s of saveCard({ type: 'custom:home-plan-card', plan: { rooms: [] } })) await d.evaluate(s);
  await d.open();
  const unplacedBefore = Number(await d.evaluate<string>(`${ED}.shadowRoot.querySelector('.unplaced b')?.textContent ?? 'NaN'`));
  const start = await d.evaluate<string>(ui(`return r.querySelector('.start')?.textContent.trim() ?? '';`));
  check('c. empty plan names the first step', start === 'Choose Room and drag a rectangle', start);

  // c. Room A dragged with its lengths showing; grid and scale bar.
  await tool(d, 'room');
  let during: { lengths: string[]; grid: number; bar: string } | undefined;
  await d.hold(await client(d, [0, 0]), await client(d, [350, 300]), async () => {
    during = await d.evaluate(ui(`return { lengths: [...r.querySelectorAll('text.length')].map((t) => t.textContent), grid: r.querySelectorAll('.grid line').length, bar: r.querySelector('.scale-bar text').textContent };`));
    await shot('1-dragging');
  });
  check('c. lengths while dragging, grid and scale bar', !!during && during.lengths.length === 4 && during.grid > 0 && /m$/.test(during.bar), during);
  const A = (await plan()).rooms[0]!.polygon;
  await d.drag(add(await client(d, A[1]!), 3, 2), add(await client(d, [A[1]![0] + 300, A[2]![1]]), 0, -2));

  // b. A's top edge typed to 4.00 m; B shares A's right edge and follows it.
  await tool(d, 'select');
  await d.tap(await client(d, [100, 100]));
  await d.tap(await client(d, [(A[0]![0] + A[1]![0]) / 2, A[0]![1]]));
  const edgeSel = await d.evaluate<boolean>(ui(`return !!r.querySelector('aside input.length');`));
  await field(d, 'aside input.length', '4.00');
  const b1 = await plan();
  const [a1, b] = [b1.rooms[0]!.polygon, b1.rooms[1]!.polygon];
  check('b. top edge typed to 4.00 m', edgeSel && a1[1]![0] - a1[0]![0] === 400 && b[0]![0] === a1[1]![0] && b[3]![0] === a1[1]![0], { A: a1, B: b });
  await shot('2-edge-length');

  // d. A corner added on A's bottom edge and dragged out by 60 cm.
  const bottom: Pt = [(a1[2]![0] + a1[3]![0]) / 2, a1[2]![1]];
  await d.tap(await client(d, bottom));
  await d.evaluate(ui(`r.querySelector('aside button.add-corner').click(); return 1;`));
  await sleep(100);
  const px = await d.evaluate<number>(scaleJs);
  const from = await client(d, bottom);
  await d.drag(from, add(from, 0, 60 * px));
  const a2 = (await plan()).rooms[0]!.polygon;
  // The added corner is the one after the edge's start (insertVertex); it follows the pointer within 2 cm.
  const corner = a2[3];
  check('d. corner added and dragged out', a2.length === 5 && !!corner && Math.abs(corner[0] - bottom[0]) <= 2 && Math.abs(corner[1] - bottom[1] - 60) <= 2, a2);

  // d. A door on A's left wall slid 50 cm along it.
  await tool(d, 'door');
  await d.tap(await client(d, [0, 120]));
  await tool(d, 'select');
  await d.tap(await client(d, [0, 120]));
  const door0 = (await plan()).openings?.[0];
  const dfrom = await client(d, [0, 120]);
  await d.drag(dfrom, add(dfrom, 0, 50 * px));
  const door1 = (await plan()).openings?.[0];
  check('d. door slid 50 cm along its wall', !!door0 && !!door1 && door1.at[0] === 0 && Math.abs(door1.at[1] - door0.at[1] - 50) <= 2, { before: door0?.at, after: door1?.at });
  await shot('3-corner-door');

  // e. Four entities: one dragged from the list, three tapped then placed.
  await tool(d, 'devices');
  await typeIn(d, 'aside input.search', 'living');
  await sleep(150);
  const count = () => d.evaluate<number>(ui(`return parseInt(r.querySelector('.count').textContent, 10);`));
  const before = await count();
  await d.drag(await centreOf(d, `.item[data-entity="${ENTITIES.light}"]`), await client(d, [100, 80]));
  for (const [e, at] of [[ENTITIES.climate, [300, 80]], [ENTITIES.temperature, [100, 220]], [ENTITIES.occupancy, [300, 220]]] as const) {
    await d.tap(await centreOf(d, `.item[data-entity="${e}"]`));
    await d.tap(await client(d, at));
  }
  const after = await count();
  const devs = (await plan()).devices ?? [];
  check('e. four entities placed, unplaced count down by 4', devs.length === 4 && before - after === 4, { before, after, devices: devs.map((x) => [x.entity, x.kind, x.position]) });
  await shot('4-devices');

  // f. The door's contact through the picker.
  await tool(d, 'select');
  const doorAt = (await plan()).openings![0]!.at;
  await d.tap(await client(d, doorAt));
  await d.tap(await centreOf(d, `.contacts .item[data-entity="binary_sensor.living_door"]`));
  const contact = (await plan()).openings?.[0]?.contact;
  check('f. door contact set through the picker', contact === 'binary_sensor.living_door', contact ?? 'none');
  await shot('5-contact');

  // Save, then check the stored plan and the column's count.
  const final = await d.evaluate<string>(planJs);
  await d.evaluate(ui(`r.querySelector('button.done').click(); return 1;`));
  await sleep(600);
  await d.evaluate(dialogButton('^(speichern|save)$'));
  await sleep(2500);
  const saved = await storedPlan(d);
  const kinds = Object.fromEntries((saved.devices ?? []).map((x) => [x.entity, x.kind]));
  check('e. saved plan holds the devices, kinds and positions, and is valid', JSON.stringify(saved) === final && validatePlan(saved).ok && kinds[ENTITIES.light] === 'light' && kinds[ENTITIES.climate] === 'climate' && kinds[ENTITIES.temperature] === 'temperature' && kinds[ENTITIES.occupancy] === 'occupancy', saved.devices);
  check('b. saved top edge is 400 cm, B follows', saved.rooms[0]!.polygon[1]![0] - saved.rooms[0]!.polygon[0]![0] === 400 && saved.rooms[1]!.polygon[0]![0] === saved.rooms[0]!.polygon[1]![0]);
  console.log(`${d.name} saved plan: ${JSON.stringify(saved)}`);
  await d.open();
  const unplacedAfter = Number(await d.evaluate<string>(`${ED}.shadowRoot.querySelector('.unplaced b')?.textContent ?? 'NaN'`));
  check('e. dialog column count down by 4', unplacedBefore - unplacedAfter === 4, { unplacedBefore, unplacedAfter });

  // g. A plan with a door off any wall, from YAML: marker and panel message.
  const bad = { ...saved, openings: [...(saved.openings ?? []), { kind: 'door', at: [150, 150], width: 90 }] };
  for (const s of saveCard({ type: 'custom:home-plan-card', plan: bad })) await d.evaluate(s);
  await d.open();
  await d.evaluate(`${ED}.shadowRoot.querySelector('button.draw').click()`);
  await sleep(1000);
  const shown = await d.evaluate<{ markers: number; messages: string[] }>(ui(`return { markers: r.querySelectorAll('.problem').length, messages: [...r.querySelectorAll('.problems li')].map((l) => l.textContent.trim()) };`));
  check('g. problem marker and message', shown.markers >= 1 && shown.messages.length >= 1, shown);
  await shot('6-problem');
  check('no console errors', d.problems().length === 0, d.problems().slice(0, 5));
  return ok;
}

async function picker(): Promise<void> {
  const results: Record<string, boolean> = {};
  for (const touch of [false, true]) {
    const d = await chromeDriver(touch);
    try { results[d.name] = await pickerScenario(d); } finally { d.close(); }
  }
  const w = await webkitDriver();
  try { results[w.name] = await pickerScenario(w); } finally { await w.close(); }
  console.log(`picker: ${JSON.stringify(results)}`);
}

/** [impl->dsn~editor-entity-picker~2] The entity list is reachable: dialog button, hint button and the toolbar badge. */
async function discoverScenario(d: Driver): Promise<boolean> {
  let ok = true;
  const check = (name: string, pass: boolean, detail: unknown = '') => {
    ok &&= pass;
    console.log(`${d.name} ${pass ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  };
  const room = { id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] };
  for (const s of saveCard({ type: 'custom:home-plan-card', plan: { rooms: [room] } })) await d.evaluate(s);
  await d.open();
  const count = Number(await d.evaluate<string>(`${ED}.shadowRoot.querySelector('.unplaced b')?.textContent ?? 'NaN'`));
  check('dialog column shows the unplaced count', Number.isFinite(count) && count > 0, count);
  const open0 = await d.evaluate<boolean>(`!!${FW}`);
  check('the full window is closed before the click', !open0);
  const clicked = await d.evaluate<string>(`${ED}.shadowRoot.querySelector('button.place')?.click() ?? 'clicked'`);
  check('dialog column has a Place devices button', clicked === 'clicked', clicked);
  await sleep(600);
  const state = await d.evaluate<{ open: boolean; pressed: string | null; badge: string | null; hint: boolean }>(
    `(() => { const r = ${FW}?.shadowRoot; const b = r?.querySelector('[data-tool=devices]'); return { open: !!r, pressed: b?.getAttribute('aria-pressed') ?? null, badge: b?.querySelector('.badge')?.textContent.trim() ?? null, hint: !!r?.querySelector('.place-devices') }; })()`,
  );
  check('the full window opens with the Devices tool active', state.open && state.pressed === 'true', state);
  check('the Devices button badge equals the unplaced count', state.badge === String(count), { badge: state.badge, count });
  await d.shot(join(outDir, `discover-${d.name}-1-devices.png`));
  await tool(d, 'select');
  const hint = await d.evaluate<boolean>(ui(`return !!r.querySelector('.start-devices') && !!r.querySelector('.place-devices');`));
  check('rooms without devices show the hint with its button', hint);
  await d.evaluate(ui(`r.querySelector('.place-devices').click(); return 1;`));
  await sleep(300);
  const after = await d.evaluate<string | null>(ui(`return r.querySelector('[data-tool=devices]').getAttribute('aria-pressed');`));
  check('the hint button chooses the Devices tool', after === 'true', after);
  check('no console errors', d.problems().length === 0, d.problems().slice(0, 5));
  return ok;
}

async function discover(): Promise<void> {
  const results: Record<string, boolean> = {};
  const d = await chromeDriver(false);
  try { results[d.name] = await discoverScenario(d); } finally { d.close(); }
  console.log(`discover: ${JSON.stringify(results)}`);
}

/** An 8-bit RGB PNG drawn pixel by pixel. */
function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** Test picture 800 × 500 px: a frame and two red marks 500 px apart at (100, 250) and (600, 250). */
const MARKS: [Pt, Pt] = [[100, 250], [600, 250]];
const testPicture = () =>
  png(800, 500, (x, y) => (MARKS.some((m) => Math.hypot(x - m[0], y - m[1]) <= 8) ? [220, 30, 30] : x < 6 || y < 6 || x > 793 || y > 493 ? [40, 40, 40] : x < 400 ? [200, 215, 230] : [225, 225, 200]));
const storedConfig = (d: Driver) => d.evaluate<unknown>(ws({ type: 'lovelace/config', url_path: 'editor-test' }));
const picPoint = (bd: NonNullable<Plan['backdrop']>, p: Pt): Pt => apply(pictureMatrix(bd), p);
const click = (d: Driver, sel: string) => d.evaluate(ui(`r.querySelector(${JSON.stringify(sel)}).click(); return 1;`));
const saveDialog = async (d: Driver) => {
  await click(d, 'button.done');
  await sleep(600);
  await d.evaluate(dialogButton('^(speichern|save)$'));
  await sleep(2500);
};
/** Opens the editor; the full window opens by itself for a plan without rooms, else through Draw. */
const openDrawing = async (d: Driver, path?: string) => {
  await d.open(path);
  if (!(await d.evaluate<boolean>(`!!${FWJ}?.matches(':popover-open')`))) {
    await d.evaluate(`${ED}.shadowRoot.querySelector('button.draw').click()`);
    await sleep(1200);
  }
};

/** Acceptance a–c of editor stage 4 and P5 on one driver; `fresh` opens the same driver kind in a browser profile without stored pictures. */
/** Acceptance of the heater tool on one driver. */
async function heatersScenario(d: Driver): Promise<boolean> {
  let ok = true;
  const check = (name: string, pass: boolean, detail: unknown = '') => {
    ok &&= pass;
    console.log(`${d.name} ${pass ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  };
  const shot = (n: string) => d.shot(join(outDir, `heaters-${d.name}-${n}.png`));
  const plan = async () => JSON.parse(await d.evaluate<string>(planJs)) as Plan;
  const heater = async () => (await plan()).heaters?.[0];
  const near = (a: number, b: number, tol = 2) => Math.abs(a - b) <= tol;
  // Room A spans x 0..400, y 0..300.
  const room = { id: 'a', name: 'A', polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] as [number, number][] };
  for (const s of saveCard({ type: 'custom:home-plan-card', plan: { rooms: [room] } })) await d.evaluate(s);
  await openDrawing(d);
  const px = await d.evaluate<number>(scaleJs);

  // Placed: a tap 6 cm inside A below its top wall gives a 1 m heater centred at (200, 0).
  await tool(d, 'heater');
  await d.tap(await client(d, [200, 6]));
  const h0 = await heater();
  check('placed: tap inside the room by its wall, 100 cm, on the top wall, room A', !!h0 && h0.width === 100 && h0.room === 'a' && h0.at[1] === 0 && near(h0.at[0], 200, 1), h0);
  const handles = await d.evaluate<number[]>(ui(`return [...r.querySelectorAll('.heater-end circle.reach')].map((c) => Number(c.getAttribute('r')) * 2);`));
  check('two end handles of at least 44 px', handles.length === 2 && handles.every((x) => x >= 44), handles);
  await shot('1-placed');

  // Sized: the right end dragged from x 250 to 330; the left end stays at 150.
  await d.drag(await client(d, [250, 0]), add(await client(d, [330, 0]), 0, 4));
  const h1 = await heater();
  check('sized: right end to x 330, left end stays', !!h1 && near(h1.width, 180) && near(h1.at[0] - h1.width / 2, 150, 1) && h1.at[1] === 0, h1);

  // Slid: the body dragged 100 cm left along the wall.
  const from = await client(d, [h1!.at[0], 4]);
  await d.drag(from, add(from, -100 * px, 0));
  const h2 = await heater();
  check('slid: 100 cm left along the wall, width kept', !!h2 && near(h2.at[0], h1!.at[0] - 100) && h2.at[1] === 0 && h2.width === h1!.width, h2);
  await shot('2-sized-slid');

  // Climate attached from the picker, detached by an empty field, typed back in.
  await d.tap(await centreOf(d, `.climates .item[data-entity="${ENTITIES.climate}"]`));
  const e1 = (await heater())?.entity;
  await field(d, 'aside input.heater-entity', '');
  const e2 = (await heater())?.entity;
  await field(d, 'aside input.heater-entity', ENTITIES.climate);
  const e3 = (await heater())?.entity;
  check('climate attached from the picker, detached by an empty field, typed back', e1 === ENTITIES.climate && e2 === undefined && e3 === ENTITIES.climate, { e1, e2, e3 });
  await shot('3-climate');

  // Deleted, then undo and redo.
  await click(d, 'aside button.delete');
  await sleep(100);
  const afterDelete = (await plan()).heaters ?? [];
  await d.undo(false);
  const undone = await heater();
  await d.undo(true);
  const redone = (await plan()).heaters ?? [];
  await d.undo(false);
  const back = await heater();
  check('deleted; undo brings it back, redo deletes it again', afterDelete.length === 0 && undone?.entity === ENTITIES.climate && redone.length === 0 && back?.entity === ENTITIES.climate, { afterDelete, undone, redone, back });

  // Saved: valid, and the dialog column lists it under room A.
  await click(d, 'button.done');
  await sleep(600);
  const column = await d.evaluate<string>(`${ED}.shadowRoot.querySelector('.heaters')?.textContent.replace(/\\s+/g, ' ').trim() ?? ''`);
  check('dialog column lists the heater under room A', /^A Heater 1\.\d\d m, /.test(column), column);
  await shot('4-column');
  await d.evaluate(dialogButton('^(speichern|save)$'));
  await sleep(2500);
  const stored = await storedPlan(d);
  const valid = validatePlan(stored);
  check('saved plan passes validatePlan and keeps the heater', valid.ok && stored.heaters?.length === 1 && stored.heaters[0]!.entity === ENTITIES.climate, valid.ok ? stored.heaters : valid.errors);

  // The demo plan, heaters included, opened and saved without change stays deep-equal.
  const original = demoPlan();
  for (const s of saveCard({ type: 'custom:home-plan-card', plan: original })) await d.evaluate(s);
  await openDrawing(d);
  const opened = await plan();
  await saveDialog(d);
  const back2 = await storedPlan(d);
  const diff = (x: Plan) => (Object.keys({ ...x, ...original }) as (keyof Plan)[]).filter((k) => !isDeepStrictEqual(x[k], original[k]));
  check('demo plan with heaters: opened and saved unchanged, deep-equal', (original.heaters?.length ?? 0) > 0 && validatePlan(original).ok && isDeepStrictEqual(opened, original) && isDeepStrictEqual(back2, original), { heaters: original.heaters?.length, opened: diff(opened), saved: diff(back2) });
  check('no console errors', d.problems().length === 0, d.problems().slice(0, 5));
  return ok;
}

async function heaters(): Promise<void> {
  const results: Record<string, boolean> = {};
  const want = (name: string) => !roomArg || roomArg === name;
  for (const touch of [false, true]) {
    if (!want(touch ? 'chrome-touch' : 'chrome-mouse')) continue;
    const d = await chromeDriver(touch);
    try { results[d.name] = await heatersScenario(d); } finally { d.close(); }
  }
  if (want('webkit-touch')) {
    const w = await webkitDriver();
    try { results[w.name] = await heatersScenario(w); } finally { await w.close(); }
  }
  console.log(`heaters: ${JSON.stringify(results)}`);
}

/** The demo's own storage dashboard the chip step runs on, and whose card carries the demo plan. */
const DEMO_EDITOR = 'plan-editor';

/** Client position of a heater's chip handle: its pill's centre. */
const chipAt = (d: Driver, i: number) =>
  d.evaluate<Pt>(ui(`const el = r.querySelector('.handle.heater-chip[data-chip="${i}"] rect'); if (!el) throw new Error('no chip handle ${i}'); const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2];`));

/** Acceptance of the heater chip's drag on one driver, on the demo's plan-editor dashboard. */
async function heaterChipScenario(d: Driver): Promise<boolean> {
  let ok = true;
  const check = (name: string, pass: boolean, detail: unknown = '') => {
    ok &&= pass;
    console.log(`${d.name} ${pass ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  };
  const shot = (n: string) => d.shot(join(outDir, `heater-chip-${d.name}-${n}.png`));
  const plan = async () => JSON.parse(await d.evaluate<string>(planJs)) as Plan;
  // The pointer's end maps through the view's matrix: a couple of cm of sub-pixel drift is a tap's.
  const near = (a: number | undefined, b: number) => typeof a === 'number' && Math.abs(a - b) <= 2;
  const original = await d.evaluate<{ views: { cards: { plan: Plan }[] }[] }>(ws({ type: 'lovelace/config', url_path: DEMO_EDITOR }));
  try {
    // The dashboard's card holds the demo plan; its kitchen radiator carries climate.kitchen_thermostat.
    const start = original.views[0]!.cards[0]!.plan;
    const k = (start.heaters ?? []).findIndex((h) => h.entity === 'climate.kitchen_thermostat');
    const room = start.rooms.find((r) => r.id === start.heaters?.[k]?.room);
    check('the demo plan has the kitchen radiator with its thermostat', k >= 0 && !!room, { k, room: room?.id });
    await openDrawing(d, `${DEMO_EDITOR}/plan`);
    await tool(d, 'select');
    check('the kitchen chip starts at the shape centre: no label', (await plan()).heaters![k]!.label === undefined);
    const size = await d.evaluate<number>(ui(`return Number(r.querySelector('.handle.heater-chip[data-chip="${k}"] circle.reach')?.getAttribute('r') ?? 0) * 2;`));
    check('chip handle at least 44 px', size >= 44, size);
    await shot('1-handle');
    // Dropped inside the kitchen, 200 cm from its left wall and 50 cm below its window wall.
    const target: Pt = [200, 950];
    await d.drag(await chipAt(d, k), await client(d, target));
    const dropped = (await plan()).heaters![k]!;
    const label = dropped.label;
    check('dragged: the label is at the drop, at whole cm', !!label && label.every(Number.isInteger) && near(label[0], target[0]) && near(label[1], target[1]), dropped);
    await shot('2-dragged');
    await d.undo(false);
    const undone = (await plan()).heaters![k]!.label;
    await d.undo(true);
    const redone = (await plan()).heaters![k]!.label;
    check('undo clears the label, redo sets it again', undone === undefined && isDeepStrictEqual(redone, label), { undone, redone });
    await saveDialog(d);
    const stored = await storedPlan(d, DEMO_EDITOR);
    const valid = validatePlan(stored);
    check('saved: the stored plan carries the label and passes validatePlan', isDeepStrictEqual(stored.heaters![k]!.label, label) && valid.ok, valid.ok ? stored.heaters![k] : valid.errors);
    // Reopened: the chip sits at the label, and Reset position clears it.
    await openDrawing(d, `${DEMO_EDITOR}/plan`);
    await d.tap(await chipAt(d, k));
    await sleep(250);
    const selected = await d.evaluate<string>(`JSON.stringify(${FWJ}._selection ?? null)`);
    check('a tap on the chip selects the heater', selected === JSON.stringify({ type: 'heater', index: k }), selected);
    await click(d, 'aside button.reset-chip');
    await sleep(150);
    check('Reset position clears the label', (await plan()).heaters![k]!.label === undefined);
    await saveDialog(d);
    const cleared = (await storedPlan(d, DEMO_EDITOR)).heaters![k]!.label;
    check('saved again: no label in the stored plan', cleared === undefined, cleared);
    check('no console errors', d.problems().length === 0, d.problems().slice(0, 5));
  } finally {
    // The demo's dashboard goes back to the config it had before this run.
    await d.evaluate(ws({ type: 'lovelace/config/save', url_path: DEMO_EDITOR, config: original }));
  }
  return ok;
}

async function heaterChip(): Promise<void> {
  const want = (name: string) => !roomArg || roomArg === name;
  const makers: (() => Promise<Driver & { close(): unknown }>)[] = [];
  if (want('chrome-mouse')) makers.push(() => chromeDriver(false));
  if (want('chrome-touch')) makers.push(() => chromeDriver(true));
  if (want('webkit-touch')) makers.push(() => webkitDriver());
  const results: Record<string, boolean> = {};
  for (const make of makers) {
    const d = await make();
    try { results[d.name] = await heaterChipScenario(d); } finally { await d.close(); }
  }
  console.log(`heater-chip: ${JSON.stringify(results)}`);
}

async function backdropScenario(d: Driver, fresh: () => Promise<Driver & { close(): unknown }>, picture: string): Promise<boolean> {
  let ok = true;
  const check = (name: string, pass: boolean, detail: unknown = '') => {
    ok &&= pass;
    console.log(`${d.name} ${pass ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  };
  const shot = (dr: Driver, n: string) => dr.shot(join(outDir, `backdrop-${d.name}-${n}.png`));
  const planOf = async (dr: Driver) => JSON.parse(await dr.evaluate<string>(planJs)) as Plan;
  for (const s of saveCard({ type: 'custom:home-plan-card', plan: { rooms: [] } })) await d.evaluate(s);
  const sizeBefore = JSON.stringify(await storedConfig(d)).length;
  await openDrawing(d);

  // a. Loaded, moved, turned 90 degrees, opacity 50 %; locked it stays.
  await tool(d, 'picture');
  await d.upload('input.picture-file', picture);
  const bd0 = (await planOf(d)).backdrop;
  check('a. picture loaded and placed', !!bd0 && (await d.evaluate<boolean>(ui(`return !!r.querySelector('image.backdrop');`))), bd0);
  if (!bd0) return false;
  const px = await d.evaluate<number>(scaleJs);
  const c0 = await client(d, picPoint(bd0, [400, 250]));
  await d.drag(c0, add(c0, 120, 60));
  const bd1 = (await planOf(d)).backdrop!;
  check('a. picture moved by its drag', Math.abs(bd1.at[0] - bd0.at[0] - 120 / px) < 2 && Math.abs(bd1.at[1] - bd0.at[1] - 60 / px) < 2, { before: bd0.at, after: bd1.at });
  for (let i = 0; i < 6; i++) await click(d, 'aside button.turn-right');
  await field(d, 'aside input.opacity', '80');
  const op80 = (await planOf(d)).backdrop!.opacity;
  await field(d, 'aside input.opacity', '50');
  const bd2 = (await planOf(d)).backdrop!;
  check('a. turned 90° by 15° steps, opacity 80 % then 50 %', bd2.rotation === 90 && op80 === 0.8 && bd2.opacity === 0.5, bd2);
  await d.evaluate(ui(`const i = r.querySelector('aside input.lock'); i.checked = true; i.dispatchEvent(new Event('change')); return 1;`));
  const c2 = await client(d, picPoint(bd2, [400, 250]));
  await d.drag(c2, add(c2, 80, 0));
  check('1. a locked picture does not move', JSON.stringify((await planOf(d)).backdrop) === JSON.stringify(bd2));
  await d.evaluate(ui(`const i = r.querySelector('aside input.lock'); i.checked = false; i.dispatchEvent(new Event('change')); return 1;`));
  await shot(d, '1-picture');

  // P5. The rotation field turns a device's marker.
  await tool(d, 'devices');
  await typeIn(d, 'aside input.search', 'living light');
  await sleep(150);
  await d.tap(await centreOf(d, `.item[data-entity="light.living_light"]`));
  await d.tap(await client(d, picPoint(bd2, [400, 120])));
  await field(d, 'aside input.rotation', '90');
  const tf = await d.evaluate<string>(ui(`return r.querySelector('.device[data-entity="light.living_light"]').style.transform;`));
  check('P5. rotation field turns the marker', /rotate\(90deg\)/.test(tf) && (await planOf(d)).devices?.[0]?.rotation === 90, tf);

  await saveDialog(d);
  const config = JSON.stringify(await storedConfig(d));
  const saved = await storedPlan(d);
  const valid = validatePlan(saved);
  check('a. saved backdrop key holds the placement; no picture in the config', JSON.stringify(saved.backdrop) === JSON.stringify(bd2) && !/data:|base64|blob:/.test(config), { sizeBefore, sizeAfter: config.length, backdrop: saved.backdrop, problems: valid.ok ? [] : valid.errors });

  // b. A browser without the stored picture: outline and prompt; the same file restores it in place.
  const f = await fresh();
  try {
    await openDrawing(f);
    const state = await f.evaluate<{ outline: boolean; prompt: boolean; image: boolean }>(ui(`return { outline: !!r.querySelector('.placement'), prompt: !!r.querySelector('.load-prompt'), image: !!r.querySelector('image.backdrop') };`));
    check('b. fresh profile: placement outline and Load picture, no picture', state.outline && state.prompt && !state.image, state);
    await shot(f, '2-fresh');
    await f.upload('input.picture-file', picture);
    const restored = await planOf(f);
    const image = await f.evaluate<boolean>(ui(`return !!r.querySelector('image.backdrop') && !r.querySelector('.load-prompt');`));
    check('b. the same file restores the picture in place', image && JSON.stringify(restored.backdrop) === JSON.stringify(bd2));
    await shot(f, '3-restored');

    // c. Scale on the plan without rooms: the marks 500 px apart typed as 5.00 m give 1 cm per pixel.
    await tool(f, 'scale');
    const bd = restored.backdrop!;
    for (const m of MARKS) await f.tap(await client(f, picPoint(bd, m)));
    await field(f, 'aside input.line-length', '5.00');
    const scaled = (await planOf(f)).backdrop!;
    check('c. no rooms: the picture scales so the marks are 5.00 m apart', Math.abs(scaled.cmPerPx - 1) < 0.01, { before: bd.cmPerPx, after: scaled.cmPerPx });
    // c. With a room: its top edge typed to 4.91 m, then a line along it typed 4.00 m.
    // The room starts left of the view's centre, so all of it lies in view.
    const mid = await f.evaluate<Pt>(ui(`const v = r.querySelector('.viewport').getBoundingClientRect(); return ${FWJ}.controller.planPoint(v.left + v.width / 2, v.top + v.height / 2);`));
    const o: Pt = [mid[0] - 245, mid[1] - 150];
    await tool(f, 'room');
    await f.drag(await client(f, o), await client(f, [o[0] + 480, o[1] + 300]));
    const room = (await planOf(f)).rooms[0]!.polygon;
    await tool(f, 'select');
    await f.tap(await client(f, [room[0]![0] + 100, room[0]![1] + 100]));
    await f.tap(await client(f, [(room[0]![0] + room[1]![0]) / 2, room[0]![1]]));
    await field(f, 'aside input.length', '4.91');
    const r491 = (await planOf(f)).rooms[0]!.polygon;
    await tool(f, 'scale');
    await f.tap(await client(f, r491[0]!));
    await f.tap(await client(f, r491[1]!));
    await field(f, 'aside input.line-length', '4.00');
    const after = await planOf(f);
    const r400 = after.rooms[0]!.polygon;
    // scalePlan writes 0.1 cm: 207.7 to 607.7 is 400.0 cm, though their binary difference is not exactly 400.
    const width = (p: readonly Pt[]) => Math.round((p[1]![0] - p[0]![0]) * 10) / 10;
    check('c. with rooms: a room 491 cm wide becomes 400 cm, the picture with it', width(r491) === 491 && width(r400) === 400 && Math.abs(after.backdrop!.cmPerPx - (scaled.cmPerPx * 400) / 491) < 1e-9, { r491, r400, cmPerPx: after.backdrop!.cmPerPx });
    await shot(f, '4-scaled');
    await saveDialog(f);
    const s2 = await storedPlan(f);
    check('c. saved room is 400 cm wide', width(s2.rooms[0]!.polygon) === 400, s2.rooms[0]!.polygon);
    check('no console errors', d.problems().length === 0 && f.problems().length === 0, [...d.problems(), ...f.problems()].slice(0, 5));
  } finally {
    await f.close();
  }
  return ok;
}

/** A credentials copy in a new directory: Chrome then starts with a profile of its own, without stored pictures. */
function freshCredentials(name: string): string {
  const dir = join(paths.cache, 'fresh', `${name}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'credentials.json');
  copyFileSync(credentialsFile!, file);
  chmodSync(file, 0o600);
  return file;
}

async function backdrop(): Promise<void> {
  const picture = join(outDir, 'test-picture.png');
  writeFileSync(picture, testPicture());
  const results: Record<string, boolean> = {};
  for (const touch of [false, true]) {
    const d = await chromeDriver(touch);
    try { results[d.name] = await backdropScenario(d, () => chromeDriver(touch, freshCredentials(d.name)), picture); } finally { d.close(); }
  }
  const w = await webkitDriver();
  try { results[w.name] = await backdropScenario(w, () => webkitDriver(), picture); } finally { await w.close(); }
  console.log(`backdrop: ${JSON.stringify(results)}`);
}

/** A real plan from the data directory: opened and saved unchanged, then redrawn over a screenshot of it. Prints numbers only. */
async function realplan(): Promise<void> {
  const card = JSON.parse(readFileSync(paths.demoRealCard, 'utf8')) as { type: string; plan: Plan };
  const original = card.plan;
  const d = await chromeDriver(false);
  try {
    for (const s of saveCard(card)) await d.evaluate(s);
    await openDrawing(d);
    const opened = JSON.parse(await d.evaluate<string>(planJs)) as Plan;
    await d.shot(join(outDir, 'real-1-opened.png'));
    await saveDialog(d);
    const back = await storedPlan(d);
    console.log(`real a. editor plan deep-equal ${isDeepStrictEqual(opened, original)}, stored plan after Done and Save deep-equal ${isDeepStrictEqual(back, original)}`);

    // The viewer's light view as the picture, with the plan-to-picture map read from the card.
    await d.send!('Page.navigate', { url: `${base}/editor-test/t` });
    await sleep(7000);
    const vp = await d.evaluate<{ x: number; y: number; w: number; h: number; pts: Pt[] }>(
      `(() => { const card = (${DEEP})((el) => el.localName === 'home-plan-card'); const v = card.shadowRoot.querySelector('.viewport').getBoundingClientRect(); return { x: v.left, y: v.top, w: v.width, h: v.height, pts: [card.clientPoint([0, 0]), card.clientPoint([100, 0]), card.clientPoint([0, 100])] }; })()`,
    );
    const shotData = (await d.send!('Page.captureScreenshot', { format: 'png', clip: { x: vp.x, y: vp.y, width: vp.w, height: vp.h, scale: 1 } })) as { data: string };
    const pic = Buffer.from(shotData.data, 'base64');
    const lightFile = join(outDir, 'real-light.png');
    writeFileSync(lightFile, pic);
    const k = pic.readUInt32BE(16) / vp.w;
    const [p0, px1, py1] = vp.pts as [Pt, Pt, Pt];
    const toPic = (q: Pt): Pt => [(p0[0] + ((px1[0] - p0[0]) * q[0]) / 100 + ((py1[0] - p0[0]) * q[1]) / 100 - vp.x) * k, (p0[1] + ((px1[1] - p0[1]) * q[0]) / 100 + ((py1[1] - p0[1]) * q[1]) / 100 - vp.y) * k];
    const turn = (Math.atan2(px1[1] - p0[1], px1[0] - p0[0]) * 180) / Math.PI;

    for (const s of saveCard({ type: 'custom:home-plan-card', plan: { rooms: [] } })) await d.evaluate(s);
    await openDrawing(d);
    const t0 = Date.now();
    await tool(d, 'picture');
    await d.upload('input.picture-file', lightFile);
    await field(d, 'aside input.rotation', String((((-turn % 360) + 360) % 360)));
    const planNow = async () => JSON.parse(await d.evaluate<string>(planJs)) as Plan;
    const span = (r: { polygon: Pt[] }) => Math.max(...r.polygon.map((p) => p[0])) - Math.min(...r.polygon.map((p) => p[0]));
    const living = roomArg ? original.rooms.find((r) => r.name === roomArg || r.id === roomArg) : [...original.rooms].sort((a, b) => span(b) - span(a))[0];
    if (!living) throw new Error('realplan: no such room');
    const lx = living.polygon.map((p) => p[0]);
    const ly = living.polygon.map((p) => p[1]);
    let bd = (await planNow()).backdrop!;
    await tool(d, 'scale');
    await d.tap(await client(d, picPoint(bd, toPic([Math.min(...lx), Math.min(...ly)]))));
    await d.tap(await client(d, picPoint(bd, toPic([Math.max(...lx), Math.min(...ly)]))));
    await field(d, 'aside input.line-length', ((Math.max(...lx) - Math.min(...lx)) / 100).toFixed(2));
    bd = (await planNow()).backdrop!;
    const E = (q: Pt): Pt => picPoint(bd, toPic(q));
    await d.shot(join(outDir, 'real-2-traced.png'));
    for (const [kind, list] of [['room', original.rooms], ['outdoor', original.outdoor ?? []]] as const) {
      await tool(d, kind);
      for (const s of list) {
        const xs = s.polygon.map((p) => p[0]);
        const ys = s.polygon.map((p) => p[1]);
        await d.drag(await client(d, E([Math.min(...xs), Math.min(...ys)])), await client(d, E([Math.max(...xs), Math.max(...ys)])));
      }
    }
    for (const o of original.openings ?? []) {
      const w = nearestWall(original, o.at, 50)!;
      const len = Math.hypot(w.to[0] - w.from[0], w.to[1] - w.from[1]);
      const u: Pt = [(w.to[0] - w.from[0]) / len, (w.to[1] - w.from[1]) / len];
      await tool(d, o.kind);
      await d.drag(await client(d, E([o.at[0] - (u[0] * o.width) / 2, o.at[1] - (u[1] * o.width) / 2])), await client(d, E([o.at[0] + (u[0] * o.width) / 2, o.at[1] + (u[1] * o.width) / 2])));
    }
    await tool(d, 'devices');
    let missing = 0;
    for (const dev of original.devices ?? []) {
      await typeIn(d, 'aside input.search', dev.entity);
      await sleep(100);
      // Only entities Home Assistant has are in the picker.
      if (!(await d.evaluate<boolean>(ui(`return !!r.querySelector('.item[data-entity="${dev.entity}"]');`)))) {
        missing++;
        continue;
      }
      await d.tap(await centreOf(d, `.item[data-entity="${dev.entity}"]`));
      await d.tap(await client(d, E(dev.position)));
    }
    const seconds = (Date.now() - t0) / 1000;
    const redrawn = await planNow();
    await d.shot(join(outDir, 'real-3-redrawn.png'));
    await saveDialog(d);
    const stored = await storedPlan(d);
    writeFileSync(join(outDir, 'real-redrawn.json'), JSON.stringify(stored, null, 1));

    // Compare after the translation that matches the plans' room bounds; corners matched by nearest.
    const box = (p: Plan) => { const all = p.rooms.flatMap((r) => r.polygon); return [Math.min(...all.map((q) => q[0])), Math.min(...all.map((q) => q[1]))]; };
    const [ox, oy] = box(original);
    const [rx, ry] = box(stored);
    const T = (q: Pt): Pt => [q[0] - rx + ox, q[1] - ry + oy];
    const near = (q: Pt, ps: readonly Pt[]) => Math.min(...ps.map((p) => Math.hypot(p[0] - q[0], p[1] - q[1])));
    const spaces = (p: Plan) => [...p.rooms, ...(p.outdoor ?? [])];
    const corner = spaces(original).map((s, i) => Math.max(...s.polygon.map((q) => near(q, (spaces(stored)[i]?.polygon ?? []).map(T)))));
    const centre = (original.openings ?? []).map((o, i) => { const r = stored.openings?.[i]; return r ? Math.hypot(T(r.at)[0] - o.at[0], T(r.at)[1] - o.at[1]) : Infinity; });
    const width = (original.openings ?? []).map((o, i) => Math.abs((stored.openings?.[i]?.width ?? Infinity) - o.width));
    const device = (original.devices ?? []).flatMap((o) => { const r = stored.devices?.find((x) => x.entity === o.entity); return r ? [Math.hypot(T(r.position)[0] - o.position[0], T(r.position)[1] - o.position[1])] : []; });
    const kinds = (original.devices ?? []).filter((o) => stored.devices?.find((x) => x.entity === o.entity)?.kind === o.kind).length;
    const f1 = (v: number[]) => `max ${Math.max(...v).toFixed(1)} mean ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1)}`;
    console.log(`real b. counts: rooms ${stored.rooms.length}/${original.rooms.length}, outdoor ${stored.outdoor?.length ?? 0}/${original.outdoor?.length ?? 0}, openings ${stored.openings?.length ?? 0}/${original.openings?.length ?? 0}, devices ${stored.devices?.length ?? 0}/${original.devices?.length ?? 0} (not in Home Assistant ${missing}), kinds equal ${kinds}; valid ${validatePlan(stored).ok}`);
    console.log(`real b. corner distance cm: ${f1(corner)}; opening centre cm: ${f1(centre)}; opening width cm: ${f1(width)}; device distance cm: ${f1(device)}`);
    console.log(`real b. picture ${pic.readUInt32BE(16)}x${pic.readUInt32BE(20)} px, cm per px after scaling ${bd.cmPerPx.toFixed(4)}, scripted redraw ${seconds.toFixed(0)} s`);
    console.log(`real problems: ${JSON.stringify(d.problems().slice(0, 5))}`);
  } finally {
    d.close();
  }
}

const measureJs = `(() => { const fw = ${FW}; const d = fw.shadowRoot.querySelector('.surface').getBoundingClientRect(); const vp = fw.shadowRoot.querySelector('.viewport').getBoundingClientRect();
  const f = fw.getBoundingClientRect(); return { view: [f.width, f.height].map(Math.round), drawing: [d.width, d.height].map(Math.round), planViewport: vp ? [vp.width, vp.height].map(Math.round) : null }; })()`;
const spyJs = `(() => { window.__behind = 0; const view = (${DEEP})((el) => el.localName === 'hui-view' || el.localName === 'hui-panel-view'); for (const t of ['touchstart', 'pointerdown', 'wheel']) view?.addEventListener(t, () => window.__behind++, true); return !!view; })()`;
const stateJs = `(() => ({ pageScale: visualViewport.scale, behind: window.__behind, plan: ${FW}.shadowRoot.querySelector('.world').style.transform.slice(0, 60) }))()`;

async function measure(): Promise<void> {
  for (const [w, h, touch] of [[1280, 800, false], [1180, 820, true]] as const) {
    const page = await openDashboard(credentialsFile!, { width: w, height: h, dark: false, path: '/', touch });
    try {
      for (let i = 0; i < 40 && !(await page.evaluate<boolean>(`!!document.querySelector('home-assistant')?.hass?.connection`)); i++) await sleep(250);
      for (const s of saveCard({ type: 'custom:home-plan-card', plan: PLAN })) await page.evaluate(s);
      await page.send('Page.navigate', { url: `${base}/editor-test/t?edit=1` }); await sleep(6000);
      await page.evaluate(openDialog); await sleep(3000);
      await page.evaluate(`${ED}.shadowRoot.querySelector('button.draw').click()`); await sleep(1500);
      console.log(`chrome ${w}x${h} ${touch ? 'touch' : 'mouse'}: ${JSON.stringify(await page.evaluate(measureJs))}`);
      await page.screenshot(join(outDir, `measure-chrome-${w}x${h}.png`));
      if (touch) {
        await page.evaluate(spyJs);
        const before = await page.evaluate(stateJs);
        const r = await page.evaluate<number[]>(`(() => { const b = ${FW}.shadowRoot.querySelector('.surface').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
        const pts = (d: number) => [{ x: r[0]! - d, y: r[1]!, id: 1 }, { x: r[0]! + d, y: r[1]!, id: 2 }];
        await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(40) });
        for (let i = 1; i <= 20; i++) { await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(40 + i * 6) }); await sleep(16); }
        await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(600);
        console.log(`chrome pinch inside the view: before ${JSON.stringify(before)}, after ${JSON.stringify(await page.evaluate(stateJs))}`);
      }
    } finally { page.close(); }
  }
  const { url, username, password } = JSON.parse(readFileSync(credentialsFile!, 'utf8')) as Record<string, string>;
  const tokens = await login(url!, username!, password!);
  const b = await webkit.launch();
  try {
    for (const [w, h, touch] of [[1280, 800, false], [1180, 820, true]] as const) {
      const c = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch, userAgent: touch ? devices['iPad Pro 11 landscape']?.userAgent : undefined });
      await c.addInitScript(([o, t]: readonly [string, string]) => { if (location.origin === o) localStorage.setItem('hassTokens', t); }, [url!, JSON.stringify(tokens)] as const);
      await c.route('**/local/home-plan/home-plan-card*', (route: Route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: readFileSync(new URL('../dist/home-plan-card.js', import.meta.url)) }));
      const p = await c.newPage();
      await p.goto(`${url}/editor-test/t?edit=1`); await p.waitForTimeout(7000);
      await p.evaluate(openDialog); await p.waitForTimeout(3000);
      await p.evaluate(`${ED}.shadowRoot.querySelector('button.draw').click()`); await p.waitForTimeout(1500);
      console.log(`webkit ${w}x${h} ${touch ? 'touch' : 'mouse'}: ${JSON.stringify(await p.evaluate(measureJs))}`);
      await p.screenshot({ path: join(outDir, `measure-webkit-${w}x${h}.png`) });
      if (touch) {
        await p.touchscreen.tap(w / 2, h / 2);
        await p.waitForTimeout(300);
        console.log(`webkit tap inside the view: full window still open ${await p.evaluate(`!!${FW}?.matches(':popover-open')`)}`);
      }
      await c.close();
    }
  } finally { await b.close(); }
}

if (step === 'probe') { await chromeProbe(); await webkitProbe(); }
if (step === 'draw') await draw();
if (step === 'picker') await picker();
if (step === 'backdrop') await backdrop();
if (step === 'realplan') await realplan();
if (step === 'measure') await measure();
if (step === 'heaters') await heaters();
if (step === 'heater-chip') await heaterChip();
if (step === 'discover') await discover();
