/**
 * Touch acceptance test of dsn~gestures-pointer-events~3: synthetic touch input in headless Chrome
 * pinches, rotates and pans the demo plan; the plan point under each finger must stay under it
 * within 2 px.
 * Usage: node demo/touch.ts [credentials.json]
 */
import { CARD, openDashboard, sleep } from './cdp.ts';
import { credentialsArg } from './paths.ts';

const LIMIT_PX = 2;
const STEPS = 20;

type P = [number, number];
interface Scenario {
  name: string;
  from: P[];
  to: P[];
}

const [credentialsFile] = credentialsArg(process.argv.slice(2));

const page = await openDashboard(credentialsFile, { touch: true, width: 1280, height: 800 });
try {
  const box = await page.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => {
    const r = ${CARD}.shadowRoot.querySelector('.viewport').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  })()`);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const turn = (p: P, deg: number, about: P): P => {
    const a = (deg * Math.PI) / 180;
    const [dx, dy] = [p[0] - about[0], p[1] - about[1]];
    return [about[0] + dx * Math.cos(a) - dy * Math.sin(a), about[1] + dx * Math.sin(a) + dy * Math.cos(a)];
  };
  const scenarios: Scenario[] = [
    { name: 'pinch out x2', from: [[cx - 60, cy], [cx + 60, cy]], to: [[cx - 120, cy], [cx + 120, cy]] },
    { name: 'pinch in x0.5', from: [[cx - 150, cy - 40], [cx + 150, cy + 40]], to: [[cx - 75, cy - 20], [cx + 75, cy + 20]] },
    { name: 'rotate 60 deg', from: [[cx - 100, cy], [cx + 100, cy]], to: [turn([cx - 100, cy], 60, [cx, cy]), turn([cx + 100, cy], 60, [cx, cy])] },
    { name: 'two-finger pan', from: [[cx - 80, cy], [cx + 80, cy]], to: [[cx - 80 + 150, cy + 90], [cx + 80 + 150, cy + 90]] },
    {
      name: 'pinch, rotate and pan at once',
      from: [[cx - 70, cy - 30], [cx + 70, cy + 30]],
      to: [turn([cx - 140 + 60, cy - 60 - 40], -45, [cx + 60, cy - 40]), turn([cx + 140 + 60, cy + 60 - 40], -45, [cx + 60, cy - 40])],
    },
    { name: 'one-finger drag', from: [[cx, cy]], to: [[cx - 200, cy + 120]] },
  ];

  const touch = (type: string, pts: P[]) =>
    page.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 1, radiusY: 1, force: 1 })) });

  let worst = 0;
  let renderWorst = 0;
  const fittedCentre = await page.evaluate<P>(`${CARD}.planPoint(${cx}, ${cy})`);
  /**
   * Independent of the controller's own maths: the drawn centre of each light icon (a lone device,
   * no sideways spread), less the declutter offset it carries in screen px (--nx, --ny;
   * dsn~markers-clear~3), against clientPoint of its plan position.
   */
  const rendered = () =>
    page.evaluate<number>(`(() => {
      const card = ${CARD};
      const plan = card.config.plan;
      let worst = 0;
      const lights = card.shadowRoot.querySelectorAll('.device.light');
      if (lights.length === 0) return Infinity;
      for (const b of lights) {
        const d = plan.devices.find((x) => b.title.length && x.kind === 'light' && b.style.left === x.position[0] + 'px' && b.style.top === x.position[1] + 'px');
        const r = b.getBoundingClientRect();
        const [x, y] = card.clientPoint(d.position);
        const nx = parseFloat(b.style.getPropertyValue('--nx')) || 0;
        const ny = parseFloat(b.style.getPropertyValue('--ny')) || 0;
        worst = Math.max(worst, Math.hypot(r.left + r.width / 2 - nx - x, r.top + r.height / 2 - ny - y));
      }
      return worst;
    })()`);
  {
    // Second finger joins a drag under way: one finger drags 80 px, then both pinch out x2.
    const a: P = [cx - 60, cy];
    const a2: P = [cx + 20, cy];
    const b: P = [cx + 100, cy];
    const end: P[] = [[cx - 60, cy], [cx + 100 + 80, cy]];
    const planPts = await page.evaluate<P[]>(`${JSON.stringify([a, b])}.map(([x, y]) => ${CARD}.planPoint(x, y))`);
    await touch('touchStart', [a]);
    for (let i = 1; i <= STEPS; i++) {
      await touch('touchMove', [[a[0] + ((a2[0] - a[0]) * i) / STEPS, a[1]]]);
      await sleep(16);
    }
    // The plan point under b moved with the drag by +80 px: b's finger lands on b + 80.
    const b2: P = [b[0] + 80, b[1]];
    const planB = await page.evaluate<P>(`${CARD}.planPoint(${b2[0]}, ${b2[1]})`);
    const planA = await page.evaluate<P>(`${CARD}.planPoint(${a2[0]}, ${a2[1]})`);
    await touch('touchStart', [a2, b2]);
    for (let i = 1; i <= STEPS; i++) {
      const t = i / STEPS;
      await touch('touchMove', [[a2[0] + (end[0]![0] - a2[0]) * t, cy], [b2[0] + (end[1]![0] - b2[0]) * t, cy]]);
      await sleep(16);
    }
    await touch('touchEnd', []);
    await sleep(100);
    const now = await page.evaluate<P[]>(`${JSON.stringify([planA, planB])}.map((p) => ${CARD}.clientPoint(p))`);
    const errors = now.map((p, k) => Math.hypot(p[0] - end[k]![0], p[1] - end[k]![1]));
    const max = Math.max(...errors);
    worst = Math.max(worst, max);
    console.log(`${max <= LIMIT_PX ? 'ok' : 'FAIL'}  second finger joins a drag: finger error ${errors.map((e) => e.toFixed(2)).join(', ')} px`);
    void planPts;
  }
  for (const s of scenarios) {
    const planPts = await page.evaluate<P[]>(`${JSON.stringify(s.from)}.map(([x, y]) => ${CARD}.planPoint(x, y))`);
    await touch('touchStart', s.from);
    for (let i = 1; i <= STEPS; i++) {
      const t = i / STEPS;
      await touch('touchMove', s.from.map((f, k) => [f[0] + (s.to[k]![0] - f[0]) * t, f[1] + (s.to[k]![1] - f[1]) * t] as P));
      await sleep(16);
    }
    await touch('touchEnd', []);
    await sleep(100);
    const now = await page.evaluate<P[]>(`${JSON.stringify(planPts)}.map((p) => ${CARD}.clientPoint(p))`);
    const errors = now.map((p, k) => Math.hypot(p[0] - s.to[k]![0], p[1] - s.to[k]![1]));
    const max = Math.max(...errors);
    worst = Math.max(worst, max);
    const drawn = await rendered();
    renderWorst = Math.max(renderWorst, drawn);
    console.log(`${max <= LIMIT_PX ? 'ok' : 'FAIL'}  ${s.name}: finger error ${errors.map((e) => e.toFixed(2)).join(', ')} px; drawn vs computed ${drawn.toFixed(2)} px`);
  }
  console.log(`${renderWorst <= 1 ? 'ok' : 'FAIL'}  drawn light icons vs computed positions: worst ${renderWorst.toFixed(2)} px`);
  if (renderWorst > 1) worst = Infinity;
  // Taps: double tap on the floor resets the view; a tap selects, the action bar acts.
  const tap = async ([x, y]: P) => {
    await touch('touchStart', [[x, y]]);
    await touch('touchEnd', []);
  };
  const centrePlan = (): Promise<P> => page.evaluate<P>(`${CARD}.planPoint(${cx}, ${cy})`);
  const fitted = await page.evaluate<P>(`${JSON.stringify(fittedCentre)}`);
  const empty: P = [box.x + 8, box.y + box.h - 8];
  await tap(empty);
  await sleep(120);
  await tap(empty);
  await sleep(200);
  const resetErr = Math.hypot(...((c) => [c[0] - fitted[0], c[1] - fitted[1]] as const)(await centrePlan()));
  const resetOk = resetErr < 0.5;
  console.log(`${resetOk ? 'ok' : 'FAIL'}  double tap resets the view: centre off by ${resetErr.toFixed(2)} cm`);

  const centreOf = (selector: string) =>
    page.evaluate<P | null>(`(() => { const el = ${CARD}.shadowRoot.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const iconCentre = async (selector: string) => (await centreOf(selector))!;
  const selection = () => page.evaluate<string>(`JSON.stringify(${CARD}._selected ?? null)`);
  const barName = () => page.evaluate<string | null>(`${CARD}.shadowRoot.querySelector('.action-bar .name, .inspector .name')?.textContent ?? null`);
  const light = 'light.living_light';
  const stateOf = (e: string) => page.evaluate<string>(`${CARD}.hass.states[${JSON.stringify(e)}].state`);
  const lightBefore = await stateOf(light);
  await tap(await iconCentre(`.device[title^="Living light:"]`));
  await sleep(200);
  const selectedLight = (await selection()) === JSON.stringify({ type: 'marker', key: light }) && (await barName()) === 'Living light';
  const stateAfterTap = await stateOf(light);
  await tap(await iconCentre('.action-bar .action, .inspector .action'));
  let lightAfter = lightBefore;
  for (let i = 0; i < 20 && lightAfter === lightBefore; i++) {
    await sleep(150);
    lightAfter = await stateOf(light);
  }
  await tap(await iconCentre(`.device[title^="Living light:"]`));
  await sleep(450);
  const cleared = (await selection()) === 'null' && (await barName()) === null;
  const toggleOk = selectedLight && stateAfterTap === lightBefore && lightAfter !== lightBefore && cleared;
  console.log(
    `${toggleOk ? 'ok' : 'FAIL'}  living light: tap selects (${selectedLight}, state kept ${stateAfterTap === lightBefore}), Toggle ${lightBefore} -> ${lightAfter}, second tap clears (${cleared})`,
  );

  // Double tap on the light switches it and leaves the view alone; a hold of 500 ms switches it back.
  const flipped = async (from: string) => {
    let now = from;
    for (let i = 0; i < 20 && now === from; i++) {
      await sleep(150);
      now = await stateOf(light);
    }
    return now;
  };
  const viewBefore = await centrePlan();
  const lightIcon = await iconCentre(`.device[title^="Living light:"]`);
  const s0 = await stateOf(light);
  await tap(lightIcon);
  await sleep(120);
  await tap(lightIcon);
  const s1 = await flipped(s0);
  const viewAfter = await centrePlan();
  const doubleOk = s1 !== s0 && Math.hypot(viewAfter[0] - viewBefore[0], viewAfter[1] - viewBefore[1]) < 0.01;
  console.log(`${doubleOk ? 'ok' : 'FAIL'}  double tap on the light: ${s0} -> ${s1}, view kept`);
  await sleep(450);
  await touch('touchStart', [lightIcon]);
  await sleep(650);
  await touch('touchEnd', []);
  const s2 = await flipped(s1);
  const holdOk = s2 !== s1;
  console.log(`${holdOk ? 'ok' : 'FAIL'}  hold on the light: ${s1} -> ${s2}`);
  // Every light takes its own taps: a tap selects it, and one double tap switches it; a second
  // double tap restores the state. [impl->dsn~view-contents~3]
  const lightKeys = await page.evaluate<string[]>(`${CARD}._markers.get('light').filter((m) => m.kind === 'light').map((m) => m.key)`);
  let lightKeysOk = 0;
  for (const key of lightKeys) {
    await tap(empty);
    await sleep(450);
    await tap(await iconCentre(`.device[data-key="${key}"]`));
    await sleep(200);
    const picked = (await selection()) === JSON.stringify({ type: 'marker', key });
    await sleep(450);
    const before = await stateOf(key);
    const icon = await iconCentre(`.device[data-key="${key}"]`);
    await tap(icon);
    await sleep(120);
    await tap(icon);
    let after = before;
    for (let i = 0; i < 20 && after === before; i++) {
      await sleep(150);
      after = await stateOf(key);
    }
    await sleep(450);
    await tap(icon);
    await sleep(120);
    await tap(icon);
    let back = after;
    for (let i = 0; i < 20 && back === after; i++) {
      await sleep(150);
      back = await stateOf(key);
    }
    const ok = picked && after !== before && back === before;
    if (ok) lightKeysOk++;
    console.log(`${ok ? 'ok' : 'FAIL'}  ${key}: tap selects (${picked}), double tap ${before} -> ${after}, restored ${back === before}`);
    await sleep(200);
  }
  console.log(`${lightKeysOk === lightKeys.length ? 'ok' : 'FAIL'}  lights: ${lightKeysOk} of ${lightKeys.length} select and switch by tap`);
  if (lightKeysOk !== lightKeys.length) throw new Error('lights do not take their own taps');
  // Double tap on empty plan resets a view moved by a pan.
  await touch('touchStart', [[cx, cy]]);
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', [[cx + i * 8, cy]]);
    await sleep(16);
  }
  await touch('touchEnd', []);
  await sleep(200);
  await tap(empty);
  await sleep(120);
  await tap(empty);
  await sleep(200);
  const resetAgain = Math.hypot(...((c) => [c[0] - fitted[0], c[1] - fitted[1]] as const)(await centrePlan())) < 0.5;
  console.log(`${resetAgain ? 'ok' : 'FAIL'}  double tap on empty plan resets a panned view`);
  if (!doubleOk || !holdOk || !resetAgain) worst = Infinity;

  // Tab switch keeps zoom and turn: pinch and turn, switch to heating, compare.
  await touch('touchStart', [[cx - 50, cy], [cx + 50, cy]]);
  for (let i = 1; i <= STEPS; i++) {
    await touch('touchMove', [[cx - 50 - i * 2, cy - i], [cx + 50 + i * 2, cy + i]]);
    await sleep(16);
  }
  await touch('touchEnd', []);
  await sleep(100);
  const beforeSwitch = await centrePlan();
  await page.evaluate(`${CARD}.shadowRoot.querySelector('.tab[data-view="heating"]').click()`);
  await sleep(300);
  const afterSwitch = await centrePlan();
  const switchErr = Math.hypot(afterSwitch[0] - beforeSwitch[0], afterSwitch[1] - beforeSwitch[1]);
  const switchOk = switchErr < 0.01 && (await page.evaluate<string>(`${CARD}._view`)) === 'heating';
  console.log(`${switchOk ? 'ok' : 'FAIL'}  tab switch keeps zoom and turn: centre moved ${switchErr.toFixed(3)} cm`);
  if (!switchOk) worst = Infinity;

  // Back to the fit by double tap on a spot with no device under it: a tap on a device would
  // open Home Assistant's more-info dialog, which then takes the next taps.
  const corner = await page.evaluate<P>(`(() => {
    const deep = (x, y) => { let el = document.elementFromPoint(x, y); for (;;) { const inner = el?.shadowRoot?.elementFromPoint(x, y); if (!inner || inner === el) return el; el = inner; } };
    for (let k = 0; k < 40; k++) {
      const p = [${box.x} + 8 + ((k * 37) % (${box.w} - 16)), ${box.y} + 60 + ((k * 53) % (${box.h} - 70))];
      const el = deep(p[0], p[1]);
      if (el && !el.closest('.device, .tabs, .legend')) return p;
    }
    return [${box.x} + ${box.w} - 8, ${box.y} + ${box.h} - 8];
  })()`);
  await tap(corner);
  await sleep(120);
  await tap(corner);
  await sleep(200);
  // Thermostat: tap selects, Details opens more-info.
  await page.evaluate(`window.__moreInfo = []; window.addEventListener('hass-more-info', (e) => window.__moreInfo.push(e.detail.entityId))`);
  await tap(await iconCentre(`.device[title^="Living thermostat:"]`));
  await sleep(200);
  const noDialogOnTap = (await page.evaluate<string[]>('window.__moreInfo')).length === 0;
  await tap(await iconCentre('.action-bar .details, .inspector .details'));
  await sleep(300);
  const moreInfo = (await page.evaluate<string[]>('window.__moreInfo'))[0];
  const moreInfoOk = noDialogOnTap && moreInfo === 'climate.living_thermostat';
  console.log(`${moreInfoOk ? 'ok' : 'FAIL'}  living thermostat: tap selects without a dialog (${noDialogOnTap}), Details opens more-info for ${moreInfo}`);
  // Close Home Assistant's dialog so it does not take the next taps.
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(500);

  // Front door: a tap on its opening selects it; Details opens its contact.
  const door = await page.evaluate<P | null>(`(() => {
    const card = ${CARD};
    const i = card.config.plan.openings.findIndex((o) => o.contact === 'binary_sensor.hall_door');
    const o = card._layout.openings[i];
    const deep = (x, y) => { let el = document.elementFromPoint(x, y); for (;;) { const inner = el?.shadowRoot?.elementFromPoint(x, y); if (!inner || inner === el) return el; el = inner; } };
    for (const f of [0.5, 0.3, 0.7, 0.15, 0.85]) {
      const p = card.clientPoint([o.hinge[0] + o.along[0] * o.opening.width * f, o.hinge[1] + o.along[1] * o.opening.width * f]);
      if (deep(p[0], p[1])?.classList?.contains('hit')) return p;
    }
    return null;
  })()`);
  let doorOk = false;
  if (door) {
    await tap(door);
    await sleep(200);
    const selDoor = JSON.parse(await selection()) as { type: string } | null;
    const name = await barName();
    await tap(await iconCentre('.action-bar .details, .inspector .details'));
    await sleep(300);
    const opened = (await page.evaluate<string[]>('window.__moreInfo')).at(-1);
    doorOk = selDoor?.type === 'opening' && name === 'Hall door' && opened === 'binary_sensor.hall_door';
    console.log(`${doorOk ? 'ok' : 'FAIL'}  front door: tap selects the opening (${selDoor?.type}, bar "${name}"), Details opens more-info for ${opened}`);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(500);
  } else console.log('FAIL  front door: no tappable point on its opening');

  // A tap on empty plan clears the selection.
  await tap(corner);
  await sleep(450);
  const emptyClears = (await selection()) === 'null';
  console.log(`${emptyClears ? 'ok' : 'FAIL'}  tap on empty plan clears the selection`);

  // Legend: closed by default, opens from the info button, closes on a tap outside it.
  const legendOpen = () => page.evaluate<boolean>(`!!${CARD}.shadowRoot.querySelector('.legend-panel')`);
  const closedFirst = !(await legendOpen());
  await tap(await iconCentre('.info'));
  await sleep(200);
  const opens = await legendOpen();
  const rows = await page.evaluate<number>(`${CARD}.shadowRoot.querySelectorAll('.legend-row').length`);
  await tap(corner);
  await sleep(450);
  const closes = !(await legendOpen());
  const legendOk = closedFirst && opens && rows > 0 && closes;
  console.log(`${legendOk ? 'ok' : 'FAIL'}  legend: closed at first (${closedFirst}), opens (${opens}, ${rows} rows), closes on a tap outside (${closes})`);

  // Removed from the page, the card releases its controller and heat worker; put back, it pans again.
  await page.evaluate(`(() => { const c = ${CARD}; window.__parent = c.parentNode; window.__card = c; c.remove(); })()`);
  await sleep(200);
  const released = await page.evaluate<boolean>(`!window.__card._controller && !window.__card._heat.runner`);
  await page.evaluate(`void window.__parent.appendChild(window.__card)`);
  await sleep(800);
  const before = await page.evaluate<P>(`${CARD}.planPoint(${cx}, ${cy})`);
  await touch('touchStart', [[cx, cy]]);
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', [[cx + i * 8, cy]]);
    await sleep(16);
  }
  await touch('touchEnd', []);
  await sleep(200);
  const after = await page.evaluate<P>(`${CARD}.clientPoint(${JSON.stringify(before)})`);
  const lifeOk = released && Math.hypot(after[0] - (cx + 80), after[1] - cy) < LIMIT_PX;
  console.log(`${lifeOk ? 'ok' : 'FAIL'}  removed card releases controller and worker (${released}); put back it pans (finger error ${Math.hypot(after[0] - (cx + 80), after[1] - cy).toFixed(2)} px)`);

  if (!resetOk || !toggleOk || !moreInfoOk || !doorOk || !emptyClears || !legendOk || !lifeOk) worst = Infinity;

  for (const p of page.problems) console.error(`error: ${p}`);
  console.log(`worst ${worst.toFixed(2)} px, limit ${LIMIT_PX} px`);
  process.exitCode = worst <= LIMIT_PX && page.problems.length === 0 ? 0 : 1;
} finally {
  page.close();
}
