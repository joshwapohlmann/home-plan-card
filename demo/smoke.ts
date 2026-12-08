/**
 * Opens the demo dashboard in headless Chrome and fails on any page error.
 * Usage: node demo/smoke.ts [credentials.json] <screenshot.png> [dashboard-path]
 * Checks: home-plan-card is defined and rendered, no error card, no plan entity missing, no
 * exception or console error; in each of the four views, no marker overlaps a room name or another
 * marker on screen, and every marker moved off its device point has a leader starting there; room
 * names against their floor and chip text against the chip reach 4.5:1 in light and dark theme; the
 * floor 5 cm inside a wall differs from the room's centre by a luminance ratio of at least 1.10.
 */
import { CARD, openDashboard, sleep } from './cdp.ts';
import { credentialsArg } from './paths.ts';

const [credentialsFile, [screenshot, path]] = credentialsArg(process.argv.slice(2));
if (!screenshot) {
  console.error('usage: node demo/smoke.ts [credentials.json] <screenshot.png> [dashboard-path]');
  process.exit(2);
}

const page = await openDashboard(credentialsFile, { path });
try {
  const state = await page.evaluate<Record<string, unknown>>(`(() => {
    const all = [];
    const walk = (root) => { for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
    walk(document);
    const card = ${CARD};
    const root = card?.shadowRoot;
    return {
      defined: !!customElements.get('home-plan-card'),
      card: !!card,
      rendered: !!root?.querySelector('ha-card'),
      rooms: root?.querySelectorAll('.floor .room').length ?? 0,
      devices: root?.querySelectorAll('.device').length ?? 0,
      errorCards: all.filter((e) => e.localName === 'hui-error-card').length,
      missing: root?.querySelector('.missing')?.textContent ?? '',
    };
  })()`);
  await page.screenshot(screenshot);
  console.log(
    `card defined: ${state.defined}, on page: ${state.card}, rendered: ${state.rendered}, ` +
      `rooms: ${state.rooms}, devices: ${state.devices}, error cards: ${state.errorCards}`,
  );
  const problems: string[] = [];
  for (const view of ['light', 'heating', 'security', 'energy']) {
    await page.evaluate(`${CARD}.setView(${JSON.stringify(view)})`);
    await sleep(700);
    const clash = await page.evaluate<{ names: string[]; markers: string[]; crossing: string[]; tabHit: number; count: number; leaders: number; away: number; unled: string[] }>(`(() => {
      const root = ${CARD}.shadowRoot;
      const box = (el) => el.getBoundingClientRect();
      const hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
      const labels = [...root.querySelectorAll('.label')];
      const devices = [...root.querySelectorAll('.device')];
      const names = [];
      const markers = [];
      for (const d of devices) for (const l of labels) if (hit(box(d), box(l))) names.push(d.dataset.key + ' on ' + l.dataset.key);
      for (let i = 0; i < devices.length; i++) for (let j = i + 1; j < devices.length; j++) if (hit(box(devices[i]), box(devices[j]))) markers.push(devices[i].dataset.key + ' / ' + devices[j].dataset.key);
      // A room name stays inside its room: no wall line passes through its box. [impl->dsn~markers-clear~3]
      const m = ${CARD}._controller.matrix();
      const scale = Math.hypot(m[0], m[1]);
      const walls = [...root.querySelectorAll('.structure .walls line')].map((l) => ({
        a: ${CARD}.clientPoint([+l.getAttribute('x1'), +l.getAttribute('y1')]),
        b: ${CARD}.clientPoint([+l.getAttribute('x2'), +l.getAttribute('y2')]),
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
      const crossing = labels.filter((l) => !l.classList.contains('outdoor') && wallsThrough(box(l))).map((l) => l.dataset.key);
      // The view tabs share the row with the info button. [impl->dsn~legend-info-button~2]
      const infoBox = box(root.querySelector('.info'));
      const tabHit = [...root.querySelectorAll('.tabs .tab')].filter((t) => hit(box(t), infoBox)).length;
      // Every marker whose box no longer covers its device point needs a leader starting there.
      const card = ${CARD};
      const vp = root.querySelector('.viewport').getBoundingClientRect();
      const starts = [...root.querySelectorAll('svg.leaders line')].map((l) => [vp.left + +l.getAttribute('x1'), vp.top + +l.getAttribute('y1')]);
      const unled = [];
      let away = 0;
      for (const mk of card._markers.get(card._view) ?? []) {
        const el = root.querySelector('.device[data-key="' + CSS.escape(mk.key) + '"]');
        if (!el || mk.type === 'camera') continue;
        const [px, py] = card.clientPoint(mk.position);
        const r = el.getBoundingClientRect();
        if (px >= r.left && px <= r.right && py >= r.top && py <= r.bottom) continue;
        away++;
        if (!starts.some(([x, y]) => Math.hypot(x - px, y - py) < 1)) unled.push(mk.key);
      }
      return { names, markers, crossing, tabHit, count: devices.length, leaders: starts.length, away, unled };
    })()`);
    console.log(`${view}: ${clash.count} markers, ${clash.names.length} on names, ${clash.markers.length} overlapping, ${clash.away} moved off their device, ${clash.leaders} leaders, ${clash.crossing.length} names on walls, ${clash.tabHit} tabs under the info button`);
    for (const k of clash.unled) problems.push(`${view}: ${k} moved off its device without a leader`);
    for (const c of clash.names) problems.push(`${view}: marker ${c}`);
    for (const c of clash.markers) problems.push(`${view}: markers ${c}`);
    for (const k of clash.crossing) problems.push(`${view}: room name ${k} crosses a wall`);
    if (clash.tabHit) problems.push(`${view}: ${clash.tabHit} tab(s) under the info button`);
  }
  // A heater with an entity takes a tap anywhere on its drawn shape and its 44 px area: the topmost
  // element at points over the shape and the hit polygon is the heater's own hit area, and a real
  // mouse click at the shape's centre selects the heater. [impl->dsn~heaters-on-walls~3]
  await page.evaluate(`${CARD}.setView('heating')`);
  await sleep(700);
  const hits = await page.evaluate<{ checked: number; failed: string[]; room: string[]; spots: [string, number, number][] }>(`(() => {
    const card = ${CARD};
    const root = card.shadowRoot;
    const deep = (x, y) => { let el = root.elementFromPoint(x, y); while (el?.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; } return el; };
    const heaterHit = (el, i) => !!el && el.classList.contains('heater-hit') && el.getAttribute('data-heater-hit') === i;
    const failed = [];
    const room = [];
    const spots = [];
    for (const g of root.querySelectorAll('svg.structure g.heater')) {
      const i = g.dataset.heater;
      if (!root.querySelector('svg.hits .heater-hit[data-heater-hit="' + i + '"]')) continue;
      const b = g.querySelector('polygon').getBoundingClientRect();
      // The shape's centre and five points over its empty interior, between the outline and the fins.
      const points = [
        ['centre', b.left + b.width / 2, b.top + b.height / 2],
        ['20%', b.left + b.width * 0.2, b.top + b.height / 2],
        ['40%', b.left + b.width * 0.4, b.top + b.height / 2],
        ['60%', b.left + b.width * 0.6, b.top + b.height / 2],
        ['80%', b.left + b.width * 0.8, b.top + b.height / 2],
        ['lower', b.left + b.width / 2, b.top + b.height * 0.75],
      ];
      for (const [n, x, y] of points) {
        const el = deep(x, y);
        if (!heaterHit(el, i)) failed.push(i + ' ' + n + ': ' + (el ? el.localName + '.' + (el.getAttribute('class') ?? '') : 'nothing'));
      }
      // 20 px into the room: the heater's hit area, or a device marker drawn over it; nothing that
      // takes the tap fails, since a tap there must reach an item. The direction lies along the hit
      // polygon's depth, so a heater on a vertical wall is probed sideways rather than downwards.
      const poly = root.querySelector('svg.hits .heater-hit[data-heater-hit="' + i + '"]');
      const cs = poly.getAttribute('points').split(' ').map((p) => card.clientPoint(p.split(',').map(Number)));
      const mid = (a, c) => [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
      const [near, far] = [mid(cs[0], cs[1]), mid(cs[2], cs[3])];
      const len = Math.hypot(far[0] - near[0], far[1] - near[1]) || 1;
      const into = [(far[0] - near[0]) / len, (far[1] - near[1]) / len];
      const el = deep(b.left + b.width / 2 + into[0] * 20, b.top + b.height / 2 + into[1] * 20);
      room.push(i + ':' + (heaterHit(el, i) ? 'heater' : el?.closest('.device') ? 'marker' : el?.closest('.hit') ? 'opening' : 'nothing'));
      spots.push([i, b.left + b.width / 2, b.top + b.height / 2]);
    }
    return { checked: spots.length, failed, room, spots };
  })()`);
  console.log(`heating hit area: ${hits.checked} heaters with an entity, 6 points each, ${hits.failed.length} missed; 20 px into the room: ${hits.room.join(', ') || 'none'}`);
  for (const f of hits.failed) problems.push(`heating: heater hit area ${f}`);
  for (const r of hits.room) if (r.endsWith(':nothing')) problems.push(`heating: nothing takes a tap inside heater ${r}`);
  for (const [i, x, y] of hits.spots) {
    // Consecutive clicks count as a double tap within 350 ms, which acts instead of selecting.
    await page.evaluate(`${CARD}._selected = undefined;`);
    await sleep(420);
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await sleep(150);
    const selected = await page.evaluate<string>(`JSON.stringify(${CARD}._selected ?? null)`);
    const want = JSON.stringify({ type: 'heater', index: Number(i) });
    if (selected !== want) problems.push(`heating: a click at heater ${i}'s centre selected ${selected}`);
  }
  console.log(`heating click: ${hits.spots.length} heaters clicked at the shape's centre`);
  // Every light takes its own taps: the marker's centre resolves to that light's marker, a click
  // selects the light, one double click switches it, and a second double click restores its state.
  // [impl->dsn~view-contents~3]
  await page.evaluate(`${CARD}.setView('light')`);
  await sleep(900);
  const lights = await page.evaluate<{ key: string; hit: string | null; x: number; y: number }[]>(`(() => {
    const card = ${CARD};
    const root = card.shadowRoot;
    const deep = (x, y) => { let el = root.elementFromPoint(x, y); while (el?.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; } return el; };
    const device = (el) => { for (let n = el; n; n = n.parentNode ?? n.getRootNode?.().host ?? null) if (n.classList?.contains('device')) return n; return null; };
    return card._markers.get('light').filter((m) => m.kind === 'light').map((m) => {
      const b = root.querySelector('.device[data-key="' + m.key + '"]').getBoundingClientRect();
      const [x, y] = [b.left + b.width / 2, b.top + b.height / 2];
      const dev = device(deep(x, y));
      return { key: m.key, hit: dev ? dev.getAttribute('data-key') : null, x, y };
    });
  })()`);
  const click = async (x: number, y: number) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  };
  const lightState = (key: string) => page.evaluate<string>(`${CARD}.hass.states[${JSON.stringify(key)}].state`);
  const flipped = async (key: string, from: string) => {
    let now = from;
    for (let i = 0; i < 20 && now === from; i++) {
      await sleep(150);
      now = await lightState(key);
    }
    return now;
  };
  let lightsOk = 0;
  for (const l of lights) {
    if (l.hit !== l.key) problems.push(`light ${l.key}: the marker's centre resolves to ${l.hit ?? 'nothing'}, not the light`);
    await page.evaluate(`${CARD}._selected = undefined;`);
    await sleep(450);
    await click(l.x, l.y);
    await sleep(150);
    const selected = await page.evaluate<string>(`JSON.stringify(${CARD}._selected ?? null)`);
    if (selected !== JSON.stringify({ type: 'marker', key: l.key })) problems.push(`light ${l.key}: a click selected ${selected}`);
    await sleep(450);
    const before = await lightState(l.key);
    // Two clicks within the 350 ms double-tap window: the second acts on the selected light.
    await click(l.x, l.y);
    await sleep(120);
    await click(l.x, l.y);
    const switched = await flipped(l.key, before);
    if (switched === before) problems.push(`light ${l.key}: a double click left the state ${before}`);
    await sleep(450);
    await click(l.x, l.y);
    await sleep(120);
    await click(l.x, l.y);
    const restored = await flipped(l.key, switched);
    if (restored !== before) problems.push(`light ${l.key}: the state did not come back, ${before} -> ${switched} -> ${restored}`);
    if (l.hit === l.key && selected === JSON.stringify({ type: 'marker', key: l.key }) && switched !== before && restored === before) lightsOk++;
    await sleep(200);
  }
  console.log(`lights: ${lights.length} lights, ${lightsOk} take a click that selects them and a double click that switches them, restored`);
  // Contrast, WCAG relative luminance: room names against their room's floor, chip text against
  // the chip, both computed from rendered colours (translucent ones composited over their backdrop).
  for (const dark of [false, true]) {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
    const c = { names: [] as [string, number][], chips: [] as [string, number][] };
    for (const view of ['light', 'heating', 'security', 'energy']) {
    await page.evaluate(`${CARD}.setView(${JSON.stringify(view)})`);
    await sleep(1200);
    const part = await page.evaluate<{ names: [string, number][]; chips: [string, number][] }>(`(() => {
      const root = ${CARD}.shadowRoot;
      // rgb()/rgba() in 0..255, or color(srgb r g b / a) in 0..1 as Chrome reports color-mix() results.
      const rgba = (s) => {
        const srgb = s.match(/color\\(srgb ([^)]+)\\)/);
        const m = srgb ?? s.match(/rgba?\\(([^)]+)\\)/);
        if (!m) throw new Error('unparsed colour ' + s);
        const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
        const k = srgb ? 255 : 1;
        return [v[0] * k, v[1] * k, v[2] * k, v.length > 3 ? v[3] : 1];
      };
      const over = (top, bottom) => [0, 1, 2].map((k) => top[k] * top[3] + bottom[k] * (1 - top[3]));
      const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const card = rgba(getComputedStyle(root.querySelector('ha-card')).backgroundColor);
      const cardBg = card[3] ? over(card, [255, 255, 255, 1]) : [255, 255, 255];
      const names = [];
      for (const el of root.querySelectorAll('.label')) {
        const room = root.querySelector('.floor .room[data-room="' + CSS.escape(el.dataset.key) + '"]');
        if (!room) continue;
        const floor = over(rgba(getComputedStyle(room).fill), cardBg);
        const text = over(rgba(getComputedStyle(el).color), floor);
        names.push([el.dataset.key, ratio(text, floor)]);
      }
      const chips = [];
      for (const el of root.querySelectorAll('.device.chip')) {
        const bg = over(rgba(getComputedStyle(el).backgroundColor), cardBg);
        const text = over(rgba(getComputedStyle(el.querySelector('span')).color), bg);
        chips.push([el.dataset.key, ratio(text, bg)]);
      }
      return { names, chips };
    })()`);
    c.names.push(...part.names.map(([k, r]) => [`${view} ${k}`, r] as [string, number]));
    c.chips.push(...part.chips.map(([k, r]) => [`${view} ${k}`, r] as [string, number]));
    }
    // Wall weights from the rendered styles: outer walls at least 1.6 times the inner walls; both
    // are plan units, so the ratio holds at every zoom.
    const walls = await page.evaluate<{ inner: number; outer: number; counts: [number, number] }>(`(() => {
      const root = ${CARD}.shadowRoot;
      const w = (sel) => { const el = root.querySelector(sel); return el ? parseFloat(getComputedStyle(el).strokeWidth) : NaN; };
      return { inner: w('.walls line.inner'), outer: w('.walls line.outer'), counts: [root.querySelectorAll('.walls line.inner').length, root.querySelectorAll('.walls line.outer').length] };
    })()`);
    const weight = walls.outer / walls.inner;
    console.log(`walls ${dark ? 'dark' : 'light'}: ${walls.counts[0]} inner at ${walls.inner}, ${walls.counts[1]} outer at ${walls.outer}, ratio ${weight.toFixed(2)}`);
    if (!(weight >= 1.6)) problems.push(`walls ${dark ? 'dark' : 'light'}: outer/inner ${weight.toFixed(2)} below 1.6`);
    // Floor shadow, from rendered pixels with everything above the floor hidden: in each room, the
    // floor 5 cm inside the wall at the middle of its first long edge against the room's centre.
    await page.evaluate(`(() => { const st = document.createElement('style'); st.id = 'shade-probe';
      st.textContent = '.underlay, .labels, .devices, svg.hits, svg.leaders, .presence, .door, .window { display: none !important; }';
      ${CARD}.shadowRoot.appendChild(st); })()`);
    await sleep(300);
    const probes = await page.evaluate<{ room: string; edge: [number, number]; centre: [number, number] }[]>(`(() => {
      const card = ${CARD};
      const rooms = card.config.plan.rooms;
      const inside = (p, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c; } return c; };
      const out = [];
      for (const r of rooms) {
        const xs = r.polygon.map((p) => p[0]), ys = r.polygon.map((p) => p[1]);
        const centre = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
        if (!inside(centre, r.polygon)) continue;
        for (let i = 0; i < r.polygon.length; i++) {
          const a = r.polygon[i], b = r.polygon[(i + 1) % r.polygon.length];
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (len < 100) continue;
          const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          let n = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
          if (!inside([m[0] + n[0] * 20, m[1] + n[1] * 20], r.polygon)) n = [-n[0], -n[1]];
          const outer = !rooms.some((o) => inside([m[0] - n[0] * 2, m[1] - n[1] * 2], o.polygon));
          const depth = (outer ? ${walls.outer} : ${walls.inner}) / 2 + 5;
          out.push({ room: r.id, edge: card.clientPoint([m[0] + n[0] * depth, m[1] + n[1] * depth]), centre: card.clientPoint(centre) });
          break;
        }
      }
      return out;
    })()`);
    const lumOf = (c: number[]) => {
      const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const shade: [string, number][] = [];
    for (const p of probes) {
      const [e, m] = [await page.pixel(Math.round(p.edge[0]), Math.round(p.edge[1])), await page.pixel(Math.round(p.centre[0]), Math.round(p.centre[1]))];
      const [hi, lo] = [lumOf(e), lumOf(m)].sort((x, y) => y - x);
      shade.push([`${p.room} (edge rgb ${e.join(',')}, centre ${m.join(',')})`, (hi! + 0.05) / (lo! + 0.05)]);
    }
    await page.evaluate(`${CARD}.shadowRoot.getElementById('shade-probe').remove()`);
    const lowShade = shade.reduce((m, x) => (x[1] < m[1] ? x : m), ['-', Infinity] as [string, number]);
    console.log(`floor shadow ${dark ? 'dark' : 'light'}: lowest ${lowShade[1].toFixed(2)} (${lowShade[0]}), ${shade.length} rooms`);
    for (const [k, r] of shade) if (r < 1.1) problems.push(`floor shadow ${dark ? 'dark' : 'light'}: ${k} ${r.toFixed(2)} below 1.10`);
    const low = (xs: [string, number][]) => xs.reduce((m, x) => (x[1] < m[1] ? x : m), ['-', Infinity] as [string, number]);
    const [ln, lc] = [low(c.names), low(c.chips)];
    console.log(`contrast ${dark ? 'dark' : 'light'}: names lowest ${ln[1].toFixed(2)}:1 (${ln[0]}, ${c.names.length} names), chip text lowest ${lc[1].toFixed(2)}:1 (${lc[0]}, ${c.chips.length} chips)`);
    for (const [k, r] of [...c.names, ...c.chips]) if (r < 4.5) problems.push(`contrast ${dark ? 'dark' : 'light'}: ${k} ${r.toFixed(2)}:1 below 4.5:1`);
  }
  problems.unshift(...page.problems);
  if (!state.defined || !state.card || !state.rendered) problems.push('home-plan-card did not render');
  if (state.errorCards) problems.push(`${state.errorCards} error card(s) on the page`);
  if (state.missing) problems.push(String(state.missing));
  for (const p of problems) console.error(`error: ${p}`);
  console.log(`screenshot: ${screenshot}`);
  process.exitCode = problems.length ? 1 : 0;
} finally {
  page.close();
}
