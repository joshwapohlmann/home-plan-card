/**
 * Headless Chrome on the demo dashboard over the DevTools protocol, for the smoke, touch,
 * performance and screenshot scripts. Logs in through Home Assistant's login flow with the stored
 * credentials and hands the tokens to the frontend, so no secret leaves the process.
 * The card's request is answered from the current dist/ (DevTools request interception), so the
 * scripts test the working build while the demo serves only what demo/start deployed.
 * Chrome: $CHROME, else the macOS default location, else google-chrome on PATH.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants } from 'node:os';
import { inflateSync } from 'node:zlib';
import { browserProfile } from './paths.ts';

export interface PageOptions {
  path?: string;
  width?: number;
  height?: number;
  dark?: boolean;
  touch?: boolean;
  /** Phone: 390 x 844 CSS px at device scale 3, mobile viewport, touch, CPU slowed 6 times. */
  phone?: boolean;
  /** Loads the card as Home Assistant serves it (the deployed build) instead of the current dist/. */
  deployed?: boolean;
  /** Card view shown, stored as the browser's remembered choice before the page loads. */
  view?: 'light' | 'heating' | 'security' | 'energy';
  /** Emulates a phone's safe area above Home Assistant's top bar, in CSS px, as an iPhone has. */
  safeAreaTop?: number;
}

export interface Page {
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  evaluate<T>(expression: string): Promise<T>;
  /** Exceptions, console errors and error log entries seen so far. */
  problems: string[];
  screenshot(file: string): Promise<void>;
  /** Rendered colour of one CSS pixel of the page, [r, g, b] in 0..255. */
  pixel(x: number, y: number): Promise<[number, number, number]>;
  /** Listens to a DevTools protocol event. */
  on(method: string, listener: (params: Record<string, unknown>) => void): void;
  close(): void;
}

/** Expression finding the card through open shadow roots, since Home Assistant nests every card in them. */
export const CARD = `(() => {
  const walk = (root) => { for (const el of root.querySelectorAll('*')) {
    if (el.localName === 'home-plan-card') return el;
    if (el.shadowRoot) { const f = walk(el.shadowRoot); if (f) return f; } } };
  return walk(document);
})()`;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Home Assistant tokens for a user, through its login flow. */
export async function login(base: string, username: string, password: string) {
  const clientId = `${base}/`;
  const post = async (url: string, body: unknown) => {
    const res = await fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json() as Promise<Record<string, string>>;
  };
  const flow = await post('/auth/login_flow', { client_id: clientId, handler: ['homeassistant', null], redirect_uri: clientId });
  const step = await post(`/auth/login_flow/${flow.flow_id}`, { client_id: clientId, username, password });
  if (step.type !== 'create_entry') throw new Error('login rejected');
  const res = await fetch(`${base}/auth/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'authorization_code', code: step.result!, client_id: clientId }),
  });
  const t = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number; token_type: string };
  return { ...t, hassUrl: base, clientId, expires: Date.now() + t.expires_in * 1000 };
}

/** Process groups of the browsers this process started; each is killed whole when it ends. */
const groups = new Set<number>();
const killGroup = (pid: number) => {
  groups.delete(pid);
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
};
let exitHooks = false;
/**
 * Ends the process on SIGINT, SIGTERM, SIGHUP and SIGALRM (the alarm of a time-limited run) with
 * the shell's status 128 + signal, so the 'exit' handlers run: the browsers started here, and
 * Playwright's, are killed with it instead of outliving it.
 */
export function exitOnSignals(): void {
  if (exitHooks) return;
  exitHooks = true;
  process.on('exit', () => [...groups].forEach(killGroup));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGALRM'] as const) {
    process.once(signal, () => process.exit(128 + constants.signals[signal]));
  }
}

const chromePath = () => {
  if (process.env.CHROME) return process.env.CHROME;
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  return existsSync(mac) ? mac : 'google-chrome';
};

/** Opens the dashboard and waits until the card has rendered or 30 s passed. */
export async function openDashboard(credentialsFile: string, o: PageOptions = {}): Promise<Page> {
  const { url: base, username, password } = JSON.parse(readFileSync(credentialsFile, 'utf8')) as Record<string, string>;
  const tokens = await login(base!, username!, password!);
  const profile = browserProfile(credentialsFile);
  mkdirSync(profile, { recursive: true });
  const portFile = join(profile, 'DevToolsActivePort');
  writeFileSync(portFile, '');
  // A browser left on this profile by a run killed outright (SIGKILL runs no handler) ends first.
  spawnSync('pkill', ['-KILL', '-f', profile]);
  exitOnSignals();
  // Its own process group, so closing kills the browser with its helpers (network, GPU, renderers).
  const chrome = spawn(chromePath(), [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--window-size=1280,900', 'about:blank',
  ], { stdio: 'ignore', detached: true });
  groups.add(chrome.pid!);
  let port = '';
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    port = readFileSync(portFile, 'utf8').split('\n')[0] ?? '';
  }
  if (!port) {
    killGroup(chrome.pid!);
    throw new Error('Chrome did not open a debugging port');
  }
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));

  let nextId = 1;
  const pending = new Map<number, (v: Record<string, unknown>) => void>();
  const problems: string[] = [];
  const listeners = new Map<string, ((params: Record<string, unknown>) => void)[]>();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.method) for (const l of listeners.get(msg.method) ?? []) l(msg.params);
    if (msg.id) pending.get(msg.id)?.(msg.result ?? { error: msg.error });
    else if (msg.method === 'Runtime.exceptionThrown') {
      problems.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      problems.push(`console.error: ${msg.params.args.map((a: { value?: unknown; description?: string }) => a.value ?? a.description).join(' ')}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      problems.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}`);
    }
  };
  // A call Chrome never answers (a page promise that never settles) fails after 90 s instead of hanging the run.
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`DevTools ${method} gave no answer in 90 s${method === 'Runtime.evaluate' ? `: ${String(params.expression).slice(0, 160)}` : ''}`));
      }, 90_000);
      pending.set(id, (v) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(v);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`evaluate: ${JSON.stringify(r.exceptionDetails)}`);
    if (r.error) throw new Error(`evaluate: ${JSON.stringify(r.error)}`);
    return (r.result as { value: T }).value;
  };

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  // Always the current dist/, whatever the resource URL's version says.
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  if (!o.deployed) {
    const bundle = fileURLToPath(new URL('../dist/home-plan-card.js', import.meta.url));
    listeners.set('Fetch.requestPaused', [
      (p) => void send('Fetch.fulfillRequest', {
        requestId: p.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/javascript' }, { name: 'Cache-Control', value: 'no-store' }],
        body: readFileSync(bundle).toString('base64'),
      }),
    ]);
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/local/home-plan/home-plan-card*', requestStage: 'Request' }] });
  }
  await send('Emulation.setDeviceMetricsOverride', o.phone
    ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }
    : { width: o.width ?? 1280, height: o.height ?? 800, deviceScaleFactor: 1, mobile: false });
  if (o.phone) await send('Emulation.setCPUThrottlingRate', { rate: 6 });
  if (o.safeAreaTop) await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: o.safeAreaTop, left: 0, bottom: 0, right: 0 } });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: o.dark === false ? 'light' : 'dark' }] });
  if (o.touch || o.phone) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `if (location.origin === ${JSON.stringify(base)}) {
      localStorage.setItem('hassTokens', ${JSON.stringify(JSON.stringify(tokens))});
      localStorage.setItem('home-plan-card:view', ${JSON.stringify(o.view ?? 'light')});
    }`,
  });
  await send('Page.navigate', { url: `${base}${o.path ?? '/home-plan/plan'}` });
  for (let i = 0; i < 60; i++) {
    if (await evaluate<boolean>(`!!${CARD}?.shadowRoot?.querySelector('ha-card')`)) break;
    await sleep(500);
  }
  await sleep(1500);
  return {
    send,
    evaluate,
    problems,
    async screenshot(file) {
      const shot = (await send('Page.captureScreenshot', { format: 'png' })) as { data: string };
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, Buffer.from(shot.data, 'base64'));
    },
    async pixel(x, y) {
      const shot = (await send('Page.captureScreenshot', { format: 'png', clip: { x, y, width: 1, height: 1, scale: 1 } })) as { data: string };
      return onePixel(Buffer.from(shot.data, 'base64'));
    },
    close() {
      ws.close();
      killGroup(chrome.pid!);
    },
    on(method, listener) {
      listeners.set(method, [...(listeners.get(method) ?? []), listener]);
    },
  };
}

/**
 * Colour of the first pixel of an 8-bit RGB or RGBA PNG. For the first pixel every PNG filter
 * predicts 0, so the inflated bytes after the row's filter byte are the pixel itself.
 */
function onePixel(png: Buffer): [number, number, number] {
  let at = 8;
  const idat: Buffer[] = [];
  let depth = 0;
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const type = png.toString('ascii', at + 4, at + 8);
    if (type === 'IHDR') depth = png[at + 16]!;
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  if (depth !== 8) throw new Error(`pixel: PNG bit depth ${depth}`);
  const raw = inflateSync(Buffer.concat(idat));
  return [raw[1]!, raw[2]!, raw[3]!];
}
