/**
 * Real-plan preview: simulated entities with the exact entity ids of a plan (a user's own,
 * kept outside the repository), so the demo shows that flat before the card is installed.
 * Each plan entity is a template entity over its own input helper, with a small simulation.
 */
import { inside } from '../src/geometry.ts';
import type { Plan } from '../src/plan.ts';
import { CAMERA_CLIP } from './home.ts';
import type { Value } from './yaml.ts';

export const REAL_DASHBOARD = 'real-plan';

const objectId = (entityId: string) => entityId.split('.')[1]!;
const target = (entityId: string) => ({ entity_id: entityId });
const on = (e: string) => `{{ is_state('${e}', 'on') }}`;
/** Helper behind a plan entity: input_<domain>.real_<object id>[_suffix]. */
export const helper = (domain: 'boolean' | 'number', entity: string, suffix = '') => `input_${domain}.real_${objectId(entity)}${suffix}`;

/** Home Assistant package with one simulated entity per plan entity, and its simulation. */
export function realPackage(plan: Plan): Record<string, Value> {
  const booleans: Record<string, Value> = {};
  const numbers: Record<string, Value> = {};
  const lights: Value[] = [];
  const sensors: Value[] = [];
  const binarySensors: Value[] = [];
  const switches: Value[] = [];
  const climates: Value[] = [];
  const cameras: Value[] = [];
  const scenes: Value[] = [];
  const boolean = (h: string, initial = false) => (booleans[objectId(h)] = { name: objectId(h), initial });
  const number = (h: string, min: number, max: number, step: number, initial: number) =>
    (numbers[objectId(h)] = { name: objectId(h), min, max, step, initial });
  const sensor = (e: string, state: string, unit: string, deviceClass: string, stateClass = 'measurement') =>
    sensors.push({ name: objectId(e), unique_id: `real_${objectId(e)}`, default_entity_id: e, state, unit_of_measurement: unit, device_class: deviceClass, state_class: stateClass });
  const devices = plan.devices ?? [];
  const outdoor = (p: readonly [number, number]) => !plan.rooms.some((r) => inside(p, r.polygon));

  for (const d of devices) {
    const e = d.entity;
    switch (d.kind) {
      case 'light':
        boolean(helper('boolean', e, '_on'));
        number(helper('number', e, '_level'), 0, 255, 1, 180);
        lights.push({
          name: objectId(e), unique_id: `real_${objectId(e)}`, default_entity_id: e,
          state: on(helper('boolean', e, '_on')),
          level: `{{ states('${helper('number', e, '_level')}') | int(0) }}`,
          turn_on: { action: 'input_boolean.turn_on', target: target(helper('boolean', e, '_on')) },
          turn_off: { action: 'input_boolean.turn_off', target: target(helper('boolean', e, '_on')) },
          set_level: [
            { action: 'input_number.set_value', target: target(helper('number', e, '_level')), data: { value: '{{ brightness }}' } },
            { action: 'input_boolean.turn_on', target: target(helper('boolean', e, '_on')) },
          ],
        });
        break;
      case 'scene': {
        const light = devices.find((x) => x.kind === 'light');
        scenes.push({ id: `real_${objectId(e)}`, name: objectId(e), entities: light ? { [light.entity]: { state: 'on', brightness: 255 } } : {} });
        break;
      }
      case 'climate':
        boolean(helper('boolean', e, '_heater'));
        number(helper('number', e, '_temperature'), 5, 35, 0.1, 19.5);
        sensor(`sensor.real_${objectId(e)}_current`, `{{ states('${helper('number', e, '_temperature')}') }}`, '°C', 'temperature');
        climates.push({
          platform: 'generic_thermostat', name: objectId(e), unique_id: `real_${objectId(e)}`,
          heater: helper('boolean', e, '_heater'), target_sensor: `sensor.real_${objectId(e)}_current`,
          min_temp: 15, max_temp: 26, target_temp: 21, initial_hvac_mode: 'heat', precision: 0.1, target_temp_step: 0.5,
        });
        break;
      case 'temperature':
        number(helper('number', e), -20, 40, 0.1, outdoor(d.position) ? 8 : 20);
        sensor(e, `{{ states('${helper('number', e)}') }}`, '°C', 'temperature');
        break;
      case 'humidity':
        number(helper('number', e), 0, 100, 1, 50);
        sensor(e, `{{ states('${helper('number', e)}') }}`, '%', 'humidity');
        break;
      case 'power': {
        number(helper('number', e), 0, 2500, 1, 80);
        // A plug at the same position switches its power sensor.
        const plug = devices.find((x) => x.kind === 'plug' && x.position.join() === d.position.join());
        const load = `states('${helper('number', e)}') | float(0)`;
        sensor(e, plug ? `{{ ${load} if is_state('${plug.entity}', 'on') else 0 }}` : `{{ ${load} }}`, 'W', 'power');
        break;
      }
      case 'energy':
        number(helper('number', e), 0, 100000, 0.001, 12.3);
        sensor(e, `{{ states('${helper('number', e)}') }}`, 'kWh', 'energy', 'total_increasing');
        break;
      case 'occupancy':
        boolean(helper('boolean', e));
        binarySensors.push({ name: objectId(e), unique_id: `real_${objectId(e)}`, default_entity_id: e, state: on(helper('boolean', e)), device_class: 'occupancy' });
        break;
      case 'plug':
        boolean(helper('boolean', e), true);
        switches.push({
          name: objectId(e), unique_id: `real_${objectId(e)}`, default_entity_id: e, state: on(helper('boolean', e)),
          turn_on: { action: 'input_boolean.turn_on', target: target(helper('boolean', e)) },
          turn_off: { action: 'input_boolean.turn_off', target: target(helper('boolean', e)) },
        });
        break;
      case 'camera':
        cameras.push({ platform: 'ffmpeg', name: objectId(e), input: `-re -stream_loop -1 -i ${CAMERA_CLIP}` });
        break;
    }
  }
  for (const o of plan.openings ?? []) {
    if (!o.contact) continue;
    boolean(helper('boolean', o.contact));
    binarySensors.push({
      name: objectId(o.contact), unique_id: `real_${objectId(o.contact)}`, default_entity_id: o.contact,
      state: on(helper('boolean', o.contact)), device_class: o.kind,
    });
  }

  const ofKind = (...kinds: string[]) => devices.filter((d) => kinds.includes(d.kind));
  const occupancy = ofKind('occupancy').map((d) => helper('boolean', d.entity));
  const contacts = (plan.openings ?? []).flatMap((o) => (o.contact ? [helper('boolean', o.contact)] : []));
  const lightHelpers = ofKind('light').map((d) => helper('boolean', d.entity, '_on'));
  const temps = [
    ...ofKind('temperature').map((d) => helper('number', d.entity)),
    ...ofKind('climate').map((d) => helper('number', d.entity, '_temperature')),
  ];
  const loads = ofKind('power').map((d) => helper('number', d.entity));
  const every = (seconds: number) => [{ trigger: 'time_pattern', seconds: `/${seconds}` }];
  const toggleRandom = (id: string, alias: string, seconds: number, entities: string[]): Value[] =>
    entities.length
      ? [{ id, alias, triggers: every(seconds), actions: [{ action: 'input_boolean.toggle', target: { entity_id: `{{ ${JSON.stringify(entities)} | random }}` } }] }]
      : [];
  const automations: Value[] = [
    ...toggleRandom('real_presence', 'Real plan: presence changes', 15, occupancy),
    ...toggleRandom('real_lights', 'Real plan: a light switches', 25, lightHelpers),
    ...toggleRandom('real_openings', 'Real plan: a door or window opens or closes', 40, contacts),
  ];
  if (temps.length) {
    automations.push({
      id: 'real_temperatures',
      alias: 'Real plan: temperatures drift',
      triggers: every(30),
      actions: [{
        repeat: {
          for_each: temps,
          sequence: [{
            action: 'input_number.set_value',
            target: { entity_id: '{{ repeat.item }}' },
            data: { value: '{{ ([[states(repeat.item) | float(20) + (range(-3, 4) | random) / 10, 5] | max, 30] | min) | round(1) }}' },
          }],
        },
      }],
    });
  }
  if (loads.length) {
    automations.push({
      id: 'real_loads',
      alias: 'Real plan: a consumer changes its load',
      triggers: every(20),
      actions: [{ action: 'input_number.set_value', target: { entity_id: `{{ ${JSON.stringify(loads)} | random }}` }, data: { value: '{{ range(5, 2200) | random }}' } }],
    });
  }
  return {
    input_boolean: booleans,
    input_number: numbers,
    template: [{ light: lights, sensor: sensors, binary_sensor: binarySensors, switch: switches }],
    climate: climates,
    camera: cameras,
    scene: scenes,
    automation: automations,
  };
}

/** Dashboard with the real plan's card in a panel view. */
export function realDashboard(card: Record<string, unknown>): Value {
  return { title: 'Real plan', views: [{ title: 'Plan', path: 'plan', type: 'panel', cards: [card as unknown as Value] }] };
}
