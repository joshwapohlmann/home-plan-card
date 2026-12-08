/**
 * Screenshots of the demo plan: each view in landscape, dark and light theme, the heating view in
 * portrait, dark, and in landscape light the heating view with the legend open, the security view
 * with a door to the outside selected, and the light view mid-fade, 150 ms after a light went on.
 * Usage: node demo/screenshots.ts [credentials.json] <out-dir> [real-card.json]
 * With a real card config: the same shots of the "Real plan" dashboard, named real-*.png, staged
 * from that plan's own entities.
 * Pauses the simulation, sets a scene worth seeing (people in two rooms, two lights on, an open
 * window, the open front door and bath door, plugs drawing power), shoots, and resumes it.
 */
import { join } from 'node:path';
import { CARD, openDashboard, sleep } from './cdp.ts';
import { readFileSync } from 'node:fs';
import type { Plan } from '../src/plan.ts';
import { haClient } from './ha.ts';
import { REAL_DASHBOARD, helper } from './real.ts';
import { credentialsArg } from './paths.ts';

const [credentialsFile, [outDir, realCard]] = credentialsArg(process.argv.slice(2));
if (!outDir) {
  console.error('usage: node demo/screenshots.ts [credentials.json] <out-dir> [real-card.json]');
  process.exit(2);
}
const ha = haClient(credentialsFile);
const landscape = { width: 1280, height: 800 };
const portrait = { width: 800, height: 1280 };
const realPlan = realCard ? (JSON.parse(readFileSync(realCard, 'utf8')) as { plan: Plan }).plan : undefined;
const prefix = realPlan ? 'real-' : '';
const path = realPlan ? `/${REAL_DASHBOARD}/plan` : undefined;
const shots = [
  ...(['light', 'heating', 'security', 'energy'] as const).flatMap((view) =>
    [true, false].map((dark) => ({ view, dark, size: landscape, name: `${prefix}${view}-landscape-${dark ? 'dark' : 'light'}` })),
  ),
  { view: 'heating' as const, dark: true, size: portrait, name: `${prefix}heating-portrait-dark` },
];

/** Real plan: first presence sensor on, lights on, first contact open, consumers drawing power. */
async function stageReal(plan: Plan): Promise<void> {
  const devices = plan.devices ?? [];
  const of = (kind: string) => devices.filter((d) => d.kind === kind);
  const occupancy = of('occupancy').map((d) => helper('boolean', d.entity));
  const contacts = (plan.openings ?? []).flatMap((o) => (o.contact ? [helper('boolean', o.contact)] : []));
  const on = [...occupancy.slice(0, 1), ...of('light').map((d) => helper('boolean', d.entity, '_on')), ...contacts.slice(0, 1), ...of('plug').map((d) => helper('boolean', d.entity))];
  const off = [...occupancy.slice(1), ...contacts.slice(1)];
  if (on.length) await ha.call('input_boolean', 'turn_on', { entity_id: on });
  if (off.length) await ha.call('input_boolean', 'turn_off', { entity_id: off });
  for (const [i, d] of of('power').entries()) await ha.call('input_number', 'set_value', { entity_id: helper('number', d.entity), value: [450, 1600, 90][i % 3] });
}
let failed = false;
try {
  await ha.simulation(false);
  if (realPlan) await stageReal(realPlan);
  else await ha.call('input_boolean', 'turn_on', {
    entity_id: ['input_boolean.living_occupied', 'input_boolean.kitchen_occupied', 'input_boolean.bedroom_window_open', 'input_boolean.hall_door_open', 'input_boolean.bath_door_open', 'input_boolean.office_plug_on', 'input_boolean.kitchen_plug_on'],
  });
  if (!realPlan) {
    await ha.call('input_boolean', 'turn_off', {
      entity_id: ['input_boolean.office_occupied', 'input_boolean.bath_occupied', 'input_boolean.kids_occupied', 'input_boolean.hall_occupied', 'input_boolean.bedroom_occupied', 'input_boolean.kids_plug_on'],
    });
    await ha.call('input_number', 'set_value', { entity_id: 'input_number.kitchen_plug_load', value: 1800 });
    await ha.call('input_number', 'set_value', { entity_id: 'input_number.office_plug_load', value: 140 });
    await ha.call('light', 'turn_on', { entity_id: 'light.living_light', brightness: 230 });
    await ha.call('light', 'turn_on', { entity_id: 'light.kitchen_light', brightness: 120 });
  }
  await sleep(1000);
  for (const s of shots) {
    const page = await openDashboard(credentialsFile, { ...s.size, dark: s.dark, view: s.view, path });
    await sleep(800);
    const file = join(outDir, `${s.name}.png`);
    await page.screenshot(file);
    for (const p of page.problems) console.error(`error: ${p}`);
    failed ||= page.problems.length > 0;
    page.close();
    console.log(file);
  }
  // The legend open over the heating view, and a door to the outside selected in the security view.
  const extras: [string, 'heating' | 'security', string][] = [
    ['legend-heating', 'heating', `${CARD}.shadowRoot.querySelector('.info').click()`],
    ['selected-door-security', 'security', `(() => {
      const card = ${CARD};
      const i = card._layout.openings.findIndex((o) => o.outside && o.opening.kind === 'door' && o.opening.contact);
      card._selected = { type: 'opening', index: i };
    })()`],
  ];
  for (const [name, view, act] of extras) {
    const page = await openDashboard(credentialsFile, { ...landscape, dark: false, view, path });
    await page.evaluate(act);
    await sleep(800);
    const file = join(outDir, `${prefix}${name}-landscape-light.png`);
    await page.screenshot(file);
    for (const p of page.problems) console.error(`error: ${p}`);
    failed ||= page.problems.length > 0;
    page.close();
    console.log(file);
  }

  // Mid-fade: a light switched on, shot about 150 ms into its 300 ms glow fade.
  const lightEntity = realPlan ? realPlan.devices?.find((d) => d.kind === 'light')?.entity : 'light.living_light';
  if (lightEntity) {
    await ha.call('light', 'turn_off', { entity_id: lightEntity });
    const page = await openDashboard(credentialsFile, { ...landscape, dark: false, view: 'light', path });
    await sleep(800);
    // The setup returns true: evaluate awaits a returned promise, which resolves only after turn_on.
    await page.evaluate(`(window.__painted = new Promise((r) => { const c = ${CARD}.shadowRoot.querySelectorAll('canvas.underlay'); new MutationObserver(() => r(performance.now())).observe(c[0], { attributes: true }); }), true)`);
    await ha.call('light', 'turn_on', { entity_id: lightEntity, brightness: 255 });
    const painted = await Promise.race([page.evaluate('window.__painted').then(() => true), sleep(5000).then(() => false)]);
    if (!painted) page.close();
    if (!painted) throw new Error(`mid-fade: no repaint within 5 s after ${lightEntity} went on`);
    await sleep(150);
    const file = join(outDir, `${prefix}mid-fade-light-landscape-light.png`);
    await page.screenshot(file);
    failed ||= page.problems.length > 0;
    page.close();
    console.log(file);
  }
} finally {
  await ha.simulation(true);
}
process.exitCode = failed ? 1 : 0;
