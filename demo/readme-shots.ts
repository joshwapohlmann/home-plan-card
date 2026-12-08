/**
 * The README's screenshots: the home-plan-card element alone, never Home Assistant's sidebar or
 * header, from the demo home (never the Real plan dashboard), in a staged state: two lights on, the
 * bedroom window open, four thermostats calling for heat, plugs drawing power, someone in the
 * living room and the kitchen. Four views dark on a laptop, a phone with a light selected, the
 * inspector on a selected thermostat, and the editor's full window with the Devices tool open on
 * the plan-editor dashboard, whose saved config is restored afterwards.
 * Usage: node demo/readme-shots.ts [credentials.json] [out-dir]
 * Writes <out-dir>/<name>.png, default docs/images, each a palette PNG under about 250 kB through
 * ffmpeg's palettegen and paletteuse (sips when ffmpeg is missing). Pauses the demo simulation and
 * resumes it at the end.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { CARD, openDashboard, sleep, type Page } from './cdp.ts';
import { haClient } from './ha.ts';
import { credentialsArg } from './paths.ts';

const [credentialsFile, [outArg]] = credentialsArg(process.argv.slice(2));
const outDir = outArg ?? 'docs/images';
mkdirSync(outDir, { recursive: true });

/** Each image stays under this size, so the README loads quickly. */
const LIMIT_KB = 250;
const LAPTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const DASHBOARD = '/home-plan/plan';
const EDITOR_DASHBOARD = '/plan-editor/plan?edit=1';
const ROOMS = ['living', 'bedroom', 'office', 'hall', 'kitchen', 'bath', 'kids'];

const ha = haClient(credentialsFile);
/** Expression finding an element through open shadow roots, as the demo's other scripts do. */
const DEEP = `(pred) => { const walk = (root) => { for (const el of root.querySelectorAll('*')) { if (pred(el)) return el; if (el.shadowRoot) { const f = walk(el.shadowRoot); if (f) return f; } } }; return walk(document); }`;
const ED = `(${DEEP})((el) => el.localName === 'home-plan-card-editor')`;
const FW = `(${DEEP})((el) => el.localName === 'home-plan-full-window')`;
const DIALOG_EDIT = `(${DEEP})((el) => el.localName === 'ha-button' && /bearbeiten|edit/i.test(el.textContent || '') && el.getRootNode().host?.localName === 'hui-card-options').click()`;
const ws = (m: unknown) => `document.querySelector('home-assistant').hass.connection.sendMessagePromise(${JSON.stringify(m)})`;

let failed = false;

/**
 * Re-encodes a captured PNG as a palette PNG, lowering the palette until the file fits: gradients
 * in the heat field and the light glow make a full RGB PNG several times larger.
 */
function optimise(raw: string, file: string): void {
  const palette = `${raw}.palette.png`;
  for (const colours of [192, 128, 96]) {
    const gen = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-vf', `palettegen=max_colors=${colours}:stats_mode=full`, '-frames:v', '1', palette]);
    if (gen.status !== 0) break;
    const use = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-i', palette, '-lavfi', 'paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', '-frames:v', '1', file]);
    if (use.status === 0 && existsSync(file) && statSync(file).size <= LIMIT_KB * 1024) {
      rmSync(palette, { force: true });
      return;
    }
  }
  rmSync(palette, { force: true });
  if (existsSync(file) && statSync(file).size <= LIMIT_KB * 1024) return;
  // ffmpeg missing or still too large: keep the best recompression the platform offers.
  const sips = spawnSync('sips', ['-s', 'format', 'png', raw, '--out', file]);
  if (sips.status !== 0 || !existsSync(file)) copyFileSync(raw, file);
}

/** One element's rect in client px, captured and written as <out-dir>/<name>.png. */
async function shoot(page: Page, expr: string, name: string): Promise<void> {
  const box = await page.evaluate<{ x: number; y: number; width: number; height: number }>(
    `(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`,
  );
  const shot = await page.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: box.x, y: box.y, width: box.width, height: box.height, scale: 1 },
    captureBeyondViewport: false,
  });
  const raw = join(outDir, `.${basename(name)}.raw.png`);
  writeFileSync(raw, Buffer.from(shot.data as string, 'base64'));
  const file = join(outDir, `${name}.png`);
  optimise(raw, file);
  rmSync(raw, { force: true });
  const kb = statSync(file).size / 1024;
  if (kb > LIMIT_KB) {
    failed = true;
    console.error(`error: ${file} is ${kb.toFixed(0)} kB, over ${LIMIT_KB} kB`);
  }
  for (const p of page.problems) {
    failed = true;
    console.error(`error: ${p}`);
  }
  console.log(`${name}.png ${kb.toFixed(0)} kB ${box.width}x${box.height}`);
}

/** The scene: two lights on, the bedroom window open, four thermostats heating, plugs drawing power. */
async function stage(): Promise<void> {
  const inputs = async (kind: string, on: readonly string[]) => {
    const ids = ROOMS.map((r) => `input_boolean.${r}_${kind}`);
    const exists = await Promise.all(ids.map(async (id) => ((await ha.state(id)) === undefined ? undefined : id)));
    const live = exists.filter((id): id is string => !!id);
    const [up, down] = [live.filter((id) => on.some((r) => id === `input_boolean.${r}_${kind}`)), live.filter((id) => !on.some((r) => id === `input_boolean.${r}_${kind}`))];
    if (up.length) await ha.call('input_boolean', 'turn_on', { entity_id: up });
    if (down.length) await ha.call('input_boolean', 'turn_off', { entity_id: down });
  };
  await inputs('occupied', ['living', 'kitchen']);
  await inputs('window_open', ['bedroom']);
  await inputs('door_open', []);
  await inputs('plug_on', ['office', 'kitchen']);
  await ha.call('input_number', 'set_value', { entity_id: 'input_number.kitchen_plug_load', value: 1800 });
  await ha.call('input_number', 'set_value', { entity_id: 'input_number.office_plug_load', value: 140 });
  await ha.call('light', 'turn_on', { entity_id: 'light.living_light', brightness: 230 });
  await ha.call('light', 'turn_on', { entity_id: 'light.kitchen_light', brightness: 120 });
  for (const room of ['living', 'bedroom', 'office', 'kitchen']) {
    const entity = `climate.${room}_thermostat`;
    if ((await ha.state(entity)) === undefined) continue;
    await ha.call('climate', 'set_temperature', { entity_id: entity, temperature: 24 });
  }
  await sleep(1500);
  // The staged facts the images rest on, so a run that stages nothing shows in the log.
  const facts: string[] = [];
  for (const [id, want] of [
    ['light.living_light', 'on'],
    ['binary_sensor.bedroom_window', 'on'],
    ['climate.bedroom_thermostat', 'heat'],
  ] as const) {
    facts.push(`${id} ${await ha.state(id)}`);
    if ((await ha.state(id)) !== want) console.error(`warning: ${id} is ${await ha.state(id)}, expected ${want}`);
  }
  console.log(`staged: ${facts.join(', ')}`);
}

try {
  await ha.simulation(false);
  await stage();
  for (const view of ['light', 'heating', 'security', 'energy'] as const) {
    const page = await openDashboard(credentialsFile, { ...LAPTOP, dark: true, view, path: DASHBOARD });
    await sleep(1200);
    await shoot(page, CARD, `plan-${view}`);
    page.close();
  }

  // A phone card with a light selected, so the action bar with its Toggle shows under the plan. The
  // heating view lists no lights, so the shot is the light view, where a light can be selected.
  const phone = await openDashboard(credentialsFile, { ...PHONE, touch: true, dark: false, view: 'light', path: DASHBOARD });
  await sleep(1200);
  await phone.evaluate(`((${CARD})._selected = { type: 'marker', key: 'light.living_light' }, 1)`);
  await sleep(500);
  await shoot(phone, CARD, 'phone-light-selected');
  phone.close();

  // A laptop card wide enough for the inspector, on a selected thermostat.
  const laptop = await openDashboard(credentialsFile, { ...LAPTOP, dark: true, view: 'heating', path: DASHBOARD });
  await sleep(1200);
  await laptop.evaluate(`((${CARD})._selected = { type: 'marker', key: 'climate.living_thermostat' }, 1)`);
  await sleep(500);
  await shoot(laptop, CARD, 'inspector-thermostat');
  laptop.close();

  // The editor's full window on the plan-editor dashboard, which goes back to its saved config.
  const editor = await openDashboard(credentialsFile, { ...LAPTOP, dark: false, path: EDITOR_DASHBOARD });
  await sleep(2000);
  const original = await editor.evaluate<unknown>(ws({ type: 'lovelace/config', url_path: 'plan-editor' }));
  try {
    await editor.evaluate(DIALOG_EDIT);
    await sleep(3000);
    await editor.evaluate(`(${ED}).shadowRoot.querySelector('button.draw').click()`);
    await sleep(1500);
    await editor.evaluate(`(${FW}).shadowRoot.querySelector('[data-tool=devices]').click()`);
    await sleep(1000);
    await shoot(editor, FW, 'editor-devices');
  } finally {
    await editor.evaluate(ws({ type: 'lovelace/config/save', url_path: 'plan-editor', config: original }));
    editor.close();
  }
} finally {
  await ha.simulation(true);
}
process.exitCode = failed ? 1 : 0;
