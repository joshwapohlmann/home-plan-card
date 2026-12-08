/**
 * Provisions the running demo Home Assistant and checks it against the demo home.
 * Usage: node demo/provision.ts <base-url> [credentials.json] [real-card.json]
 * 1. Waits until Home Assistant answers.
 * 2. Without a credentials file: creates the user through the onboarding API with a generated
 *    password and stores username, password and a long-lived token in the file (mode 600).
 * 3. Creates one area per room and the balcony, removes other areas, assigns each demo entity
 *    to its area, removes the built-in map dashboard.
 * 4. Creates the storage-mode dashboard "Plan editor" (url path plan-editor) with one card of the demo
 *    plan, so Home Assistant offers editing; an existing dashboard's saved config is left as it is.
 * 5. Fails unless every plan entity has a state and the dashboard's card holds the demo plan;
 *    with a real card config, the same for the real plan and its dashboard.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { BALCONY, DASHBOARD, EDITOR_DASHBOARD, ROOMS, demoPlan, entityAreas } from './home.ts';
import { REAL_DASHBOARD } from './real.ts';
import { planEntities, type Plan } from '../src/plan.ts';
import { credentialsArg } from './paths.ts';

const [base, ...rest] = process.argv.slice(2);
const [credentialsFile, [realCardFile]] = credentialsArg(rest);
const realPlan = realCardFile ? (JSON.parse(readFileSync(realCardFile, 'utf8')) as { plan: Plan }).plan : undefined;
if (!base) {
  console.error('usage: node demo/provision.ts <base-url> [credentials.json] [real-card.json]');
  process.exit(2);
}
const DEADLINE_MS = 240_000;
const started = Date.now();
const clientId = `${base}/`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>): Promise<T> {
  for (;;) {
    try {
      const v = await probe();
      if (v !== undefined) return v;
    } catch {
      // not up yet
    }
    if (Date.now() - started > DEADLINE_MS) throw new Error(`timed out waiting for ${what}`);
    await sleep(2000);
  }
}

interface Credentials {
  url: string;
  username: string;
  password: string;
  token: string;
}

/** Minimal websocket client for Home Assistant's API. */
async function connect(token: string) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/websocket`);
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let nextId = 1;
  await new Promise<void>((resolve, reject) => {
    ws.onerror = () => reject(new Error('websocket error'));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }));
      else if (msg.type === 'auth_ok') resolve();
      else if (msg.type === 'auth_invalid') reject(new Error('websocket auth rejected'));
      else if (msg.type === 'result') {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.success) p?.resolve(msg.result);
        else p?.reject(new Error(`${msg.error?.code}: ${msg.error?.message}`));
      }
    };
  });
  return {
    call<T>(type: string, data: Record<string, unknown> = {}): Promise<T> {
      const id = nextId++;
      ws.send(JSON.stringify({ id, type, ...data }));
      return new Promise((resolve, reject) => pending.set(id, { resolve: resolve as (v: unknown) => void, reject }));
    },
    close: () => ws.close(),
  };
}

async function onboard(): Promise<Credentials> {
  const username = 'demo';
  const password = randomBytes(18).toString('base64url');
  const res = await fetch(`${base}/api/onboarding/users`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, name: 'Demo', username, password, language: 'en' }),
  });
  if (!res.ok) throw new Error(`onboarding user step failed: HTTP ${res.status} ${await res.text()}`);
  const { auth_code } = (await res.json()) as { auth_code: string };
  const tokenRes = await fetch(`${base}/auth/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'authorization_code', code: auth_code, client_id: clientId }),
  });
  if (!tokenRes.ok) throw new Error(`token exchange failed: HTTP ${tokenRes.status}`);
  const { access_token } = (await tokenRes.json()) as { access_token: string };
  const ws = await connect(access_token);
  const token = await ws.call<string>('auth/long_lived_access_token', { client_name: 'home-plan demo', lifespan: 3650 });
  ws.close();
  const credentials = { url: base!, username, password, token };
  writeFileSync(credentialsFile!, JSON.stringify(credentials, null, 2) + '\n', { mode: 0o600 });
  console.log(`created user "${username}"; credentials in ${credentialsFile}`);
  return credentials;
}

async function main() {
  await waitFor('Home Assistant', async () => ((await fetch(`${base}/manifest.json`)).ok ? true : undefined));
  const credentials: Credentials = existsSync(credentialsFile!)
    ? JSON.parse(readFileSync(credentialsFile!, 'utf8'))
    : await onboard();
  const ws = await connect(credentials.token);
  const problems: string[] = [];

  // Areas: exactly the plan's rooms and balcony.
  const spaces = [...ROOMS, BALCONY].map((s) => ({ id: s.id, name: s.name }));
  type Area = { area_id: string; name: string };
  for (const area of await ws.call<Area[]>('config/area_registry/list')) {
    if (!spaces.some((s) => s.id === area.area_id)) await ws.call('config/area_registry/delete', { area_id: area.area_id });
  }
  const existing = new Set((await ws.call<Area[]>('config/area_registry/list')).map((a) => a.area_id));
  for (const s of spaces) {
    if (existing.has(s.id)) continue;
    const created = await ws.call<Area>('config/area_registry/create', { name: s.name });
    if (created.area_id !== s.id) problems.push(`area "${s.name}" got id ${created.area_id}, plan expects ${s.id}`);
  }

  // The built-in map dashboard loads map tiles from outside services.
  type Dashboard = { id?: string; url_path: string };
  const map = (await ws.call<Dashboard[]>('lovelace/dashboards/list')).find((d) => d.url_path === 'map' && d.id);
  if (map) await ws.call('lovelace/dashboards/delete', { dashboard_id: map.id });

  // Storage-mode dashboard: the YAML dashboards offer no editor. Created once; a user's edits to
  // its saved config survive every later run.
  const editorCard = { type: 'custom:home-plan-card', plan: JSON.parse(JSON.stringify(demoPlan())) };
  const dashboards = await ws.call<Dashboard[]>('lovelace/dashboards/list');
  if (!dashboards.some((d) => d.url_path === EDITOR_DASHBOARD)) {
    await ws.call('lovelace/dashboards/create', { url_path: EDITOR_DASHBOARD, title: 'Plan editor', icon: 'mdi:floor-plan', show_in_sidebar: true, require_admin: false });
  }
  const saved = await ws.call<unknown>('lovelace/config', { url_path: EDITOR_DASHBOARD, force: true }).catch((e: Error) => (e.message.startsWith('config_not_found') ? undefined : Promise.reject(e)));
  if (saved === undefined) {
    await ws.call('lovelace/config/save', { url_path: EDITOR_DASHBOARD, config: { views: [{ title: 'Plan', path: 'plan', type: 'panel', cards: [editorCard] }] } });
    console.log(`created dashboard "${EDITOR_DASHBOARD}"`);
  }

  // Entities appear once their integrations have loaded.
  const plan = demoPlan();
  const wanted = [...planEntities(plan), ...(realPlan ? planEntities(realPlan) : [])];
  const states = await waitFor('every plan entity', async () => {
    const res = await fetch(`${base}/api/states`, { headers: { authorization: `Bearer ${credentials.token}` } });
    const ids = new Set(((await res.json()) as { entity_id: string }[]).map((s) => s.entity_id));
    return wanted.every((e) => ids.has(e)) ? ids : undefined;
  }).catch(async () => {
    const res = await fetch(`${base}/api/states`, { headers: { authorization: `Bearer ${credentials.token}` } });
    const ids = new Set(((await res.json()) as { entity_id: string }[]).map((s) => s.entity_id));
    problems.push(`no state for: ${wanted.filter((e) => !ids.has(e)).join(', ')}`);
    return ids;
  });

  type Entry = { entity_id: string; area_id: string | null };
  const registry = new Map((await ws.call<Entry[]>('config/entity_registry/list')).map((e) => [e.entity_id, e]));
  const withoutArea: string[] = [];
  for (const [entityId, area] of Object.entries(entityAreas())) {
    const entry = registry.get(entityId);
    if (!entry) {
      withoutArea.push(entityId);
      continue;
    }
    if (entry.area_id !== area) await ws.call('config/entity_registry/update', { entity_id: entityId, area_id: area });
  }

  // The dashboard as Home Assistant parsed it must carry the demo plan unchanged.
  type View = { cards?: { type: string; plan?: unknown }[] };
  for (const [urlPath, expected] of [[DASHBOARD, plan], ...(realPlan ? [[REAL_DASHBOARD, realPlan]] : [])] as [string, Plan][]) {
    const lovelace = await ws.call<{ views: View[] }>('lovelace/config', { url_path: urlPath, force: true });
    const card = lovelace.views.flatMap((v) => v.cards ?? []).find((c) => c.type === 'custom:home-plan-card');
    if (!card || !isDeepStrictEqual(card.plan, JSON.parse(JSON.stringify(expected)))) {
      problems.push(`dashboard "${urlPath}" does not carry its plan`);
    }
  }
  ws.close();

  console.log(`areas: ${spaces.length}; plan entities with state: ${wanted.filter((e) => states.has(e)).length}/${wanted.length}`);
  if (withoutArea.length) console.log(`no registry entry, so no area: ${withoutArea.join(', ')}`);
  if (problems.length) {
    for (const p of problems) console.error(`error: ${p}`);
    process.exit(1);
  }
}

main().catch((e: Error) => {
  console.error(`error: ${e.message}`);
  process.exit(1);
});
