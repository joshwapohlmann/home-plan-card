/**
 * Measures the card on the demo dashboard in headless Chrome:
 * 0. camera thumbnails load and refresh only while the security view shows;
 * 1. re-rendering: a state change outside the plan must not render; a plan entity's change must
 *    touch only its own element;
 * 2. the same in the heating view for a room temperature;
 * 3. heat field solve time in the browser;
 * 4. a one-finger pan of 120 moves with the heat field shown: frame intervals and main-thread time per move.
 * Usage: node demo/perf.ts [credentials.json]
 * Pauses the simulation while measuring and resumes it afterwards.
 */
import { CARD, openDashboard, sleep } from './cdp.ts';
import { haClient } from './ha.ts';
import { credentialsArg } from './paths.ts';

const [credentialsFile] = credentialsArg(process.argv.slice(2));
const ha = haClient(credentialsFile);
const page = await openDashboard(credentialsFile, { touch: true, width: 1280, height: 800, view: 'security' });
let failed = false;
try {
  await ha.simulation(false);
  await ha.call('input_boolean', 'turn_off', { entity_id: ['input_boolean.kitchen_plug_on', 'input_boolean.kids_window_open'] });
  await sleep(1500);

  // Counts card renders and DOM mutations in the card from here on.
  const watch = `(() => {
    const card = ${CARD};
    window.__renders = 0;
    window.__mutated = [];
    if (!card.__spied) {
      const update = card.update;
      card.update = function (...a) { window.__renders++; return update.apply(this, a); };
      card.__spied = true;
    }
    window.__observer?.disconnect();
    window.__observer = new MutationObserver((list) => {
      for (const m of list) {
        const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        const owner = el.closest('.device, .door, .window, .presence, .label') ?? el;
        window.__mutated.push(owner.getAttribute('class') ?? owner.localName);
      }
    });
    window.__observer.observe(card.shadowRoot, { subtree: true, childList: true, attributes: true, characterData: true });
  })()`;
  const result = () =>
    page.evaluate<{ renders: number; mutated: string[]; records: number }>(`({ renders: window.__renders, mutated: [...new Set(window.__mutated)], records: window.__mutated.length })`);

  // Camera thumbnails: loaded, refreshed about every 10 s in the security view, not in another view.
  const camera = () =>
    page.evaluate<{ src: string; width: number }>(`(() => { const i = ${CARD}.shadowRoot.querySelector('.device.camera img'); return { src: i?.src ?? '', width: i?.naturalWidth ?? 0 }; })()`);
  const first = await camera();
  await sleep(10_500);
  const second = await camera();
  await page.evaluate(`${CARD}.setView('light')`);
  const tickBefore = await page.evaluate<number>(`${CARD}._tick`);
  await sleep(10_500);
  const tickAfter = await page.evaluate<number>(`${CARD}._tick`);
  await page.evaluate(`${CARD}.setView('security')`);
  await sleep(500);
  const camOk = first.width > 0 && second.src !== first.src && tickAfter === tickBefore;
  console.log(`${camOk ? 'ok' : 'FAIL'}  camera thumbnail: ${first.width} px wide, refreshed in security view: ${second.src !== first.src}, refreshes while light view shows: ${tickAfter - tickBefore}`);
  failed ||= !camOk;

  await page.evaluate(watch);
  // A helper outside the plan: the kitchen plug is off, so its power sensor stays 0.
  await ha.call('input_number', 'set_value', { entity_id: 'input_number.kitchen_plug_load', value: 1234 });
  await sleep(1500);
  const outside = await result();
  // Judged by the DOM: a periodic update of a plan entity this view does not show (an energy
  // sensor) may still render, but must change nothing.
  const outsideOk = outside.mutated.length === 0;
  console.log(`${outsideOk ? 'ok' : 'FAIL'}  change outside the plan: ${outside.renders} renders, ${outside.records} mutation records, mutated ${JSON.stringify(outside.mutated)}`);

  await page.evaluate(watch);
  await ha.call('input_boolean', 'turn_on', { entity_id: 'input_boolean.kids_window_open' });
  await sleep(1500);
  const inside = await result();
  // Besides the window itself, the underlay's two canvases swap their "front" class to crossfade
  // the redrawn tint in.
  const crossfade = (c: string) => /^underlay( front)?$/.test(c);
  const insideOk = inside.renders === 1 && inside.mutated.filter((c) => !crossfade(c)).length === 1 && inside.mutated.some((c) => /^window open/.test(c));
  console.log(`${insideOk ? 'ok' : 'FAIL'}  kids window opens: ${inside.renders} render, ${inside.records} mutation records, mutated ${JSON.stringify(inside.mutated)}`);
  failed ||= !outsideOk || !insideOk;

  // Heating view: a room temperature changes its chip and the thermostat reading it (and leaders
  // to them, and the underlay canvases crossfading the new heat field in), nothing else.
  await page.evaluate(`${CARD}.setView('heating')`);
  await sleep(1500);
  await page.evaluate(watch);
  // A value different from the current one, or nothing changes.
  const kids = Number(await ha.state('input_number.kids_temperature'));
  await ha.call('input_number', 'set_value', { entity_id: 'input_number.kids_temperature', value: Math.round((kids < 25 ? kids + 0.7 : kids - 0.7) * 10) / 10 });
  await sleep(1500);
  const heat = await result();
  // A new value can change a chip's width, and with it where its leader meets the chip's edge.
  const heatOk = heat.renders >= 1 && heat.mutated.length > 0 && heat.mutated.every((c) => /^(device chip (temperature|climate)|leaders|underlay( front)?$)/.test(c));
  console.log(`${heatOk ? 'ok' : 'FAIL'}  kids temperature changes (heating view): ${heat.renders} render(s), ${heat.records} mutation records, mutated ${JSON.stringify(heat.mutated)}`);
  failed ||= !heatOk;
  await page.evaluate('window.__observer.disconnect()');
  const solves = await page.evaluate<number[]>(`performance.getEntriesByName('home-plan-heat').map((e) => e.duration)`);
  console.log(`heat field solves in the browser: ${solves.map((d) => d.toFixed(0)).join(', ')} ms`);

  // Pan with the heat field shown: 120 touch moves 16 ms apart, frames recorded by requestAnimationFrame.
  await page.send('Performance.enable');
  const metric = async () =>
    Object.fromEntries(((await page.send('Performance.getMetrics')).metrics as { name: string; value: number }[]).map((m) => [m.name, m.value]));
  await page.evaluate(`(() => { window.__frames = []; const f = (t) => { window.__frames.push(t); if (!window.__stop) requestAnimationFrame(f); }; window.__stop = false; requestAnimationFrame(f); })()`);
  const before = await metric();
  const moves = 120;
  const [x0, y0] = [500, 400];
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 0 }] });
  for (let i = 1; i <= moves; i++) {
    await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + 300 * Math.sin(i / 20), y: y0 + 2 * i, id: 0 }] });
    await sleep(16);
  }
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const after = await metric();
  const frames = await page.evaluate<number[]>('(window.__stop = true, window.__frames)');
  const intervals = frames.slice(1).map((t, i) => t - frames[i]!).sort((a, b) => a - b);
  const q = (p: number) => intervals[Math.min(intervals.length - 1, Math.floor(p * intervals.length))]!;
  const per = (k: string) => ((after[k]! - before[k]!) * 1000) / moves;
  console.log(
    `pan (heating view): ${moves} moves, ${frames.length} frames; frame interval p50 ${q(0.5).toFixed(1)} ms, p95 ${q(0.95).toFixed(1)} ms, max ${intervals.at(-1)!.toFixed(1)} ms; ` +
      `frames over 20 ms: ${intervals.filter((t) => t > 20).length}`,
  );
  console.log(
    `main thread per move: task ${per('TaskDuration').toFixed(2)} ms, script ${per('ScriptDuration').toFixed(2)} ms, ` +
      `style ${per('RecalcStyleDuration').toFixed(2)} ms, layout ${per('LayoutDuration').toFixed(2)} ms`,
  );
  for (const p of page.problems) console.error(`error: ${p}`);
  failed ||= page.problems.length > 0;
} finally {
  await ha.simulation(true);
  page.close();
}
process.exitCode = failed ? 1 : 0;
