/**
 * The demo home: an invented apartment of 7 rooms and a balcony. One room table yields the plan,
 * the Home Assistant configuration of every simulated device, the simulation and the dashboard.
 * [impl->dsn~demo-home~1]
 */
import type { Device, DeviceKind, Heater, Opening, Plan, Point } from '../src/plan.ts';
import type { Value } from './yaml.ts';

type Rect = readonly [x0: number, y0: number, x1: number, y1: number];

interface DemoRoom {
  id: string;
  name: string;
  rect: Rect;
  /** Door carrying the room's door contact. */
  door: { at: Point; width: number };
  window: { at: Point; width: number };
  /** Thermostat set point in °C. */
  target: number;
}

/** Hallway across the middle; living room, bedroom, office above, kitchen, bath, kids' room below. */
export const ROOMS: readonly DemoRoom[] = [
  { id: 'living', name: 'Living', rect: [0, 150, 550, 600], door: { at: [250, 150], width: 100 }, window: { at: [0, 375], width: 150 }, target: 21 },
  { id: 'bedroom', name: 'Bedroom', rect: [550, 150, 950, 600], door: { at: [650, 600], width: 90 }, window: { at: [750, 150], width: 140 }, target: 18 },
  { id: 'office', name: 'Office', rect: [950, 150, 1400, 600], door: { at: [1050, 600], width: 90 }, window: { at: [1175, 150], width: 160 }, target: 20.5 },
  { id: 'hall', name: 'Hall', rect: [0, 600, 1400, 750], door: { at: [0, 675], width: 100 }, window: { at: [1400, 675], width: 100 }, target: 19 },
  { id: 'kitchen', name: 'Kitchen', rect: [0, 750, 450, 1100], door: { at: [200, 750], width: 90 }, window: { at: [0, 925], width: 140 }, target: 20 },
  { id: 'bath', name: 'Bath', rect: [450, 750, 700, 1000], door: { at: [575, 750], width: 80 }, window: { at: [575, 1000], width: 80 }, target: 23 },
  { id: 'kids', name: 'Kids', rect: [700, 750, 1400, 1100], door: { at: [850, 750], width: 90 }, window: { at: [1050, 1100], width: 160 }, target: 21 },
];

/** Door between living room and hall without a contact; the living room's contact sits on its balcony door. */
const EXTRA_DOORS: readonly Opening[] = [{ kind: 'door', at: [275, 600], width: 90 }];

/**
 * Radiators under windows. A heater with an entity carries that room's thermostat, which then has
 * no device marker of its own; the kids' radiator has no entity. [impl->dsn~heaters-on-walls~3]
 */
export const HEATERS: readonly Heater[] = [
  { at: [750, 150], width: 100, room: 'bedroom', entity: 'climate.bedroom_thermostat' },
  { at: [1175, 150], width: 120, room: 'office', entity: 'climate.office_thermostat' },
  { at: [0, 925], width: 100, room: 'kitchen', entity: 'climate.kitchen_thermostat' },
  { at: [1050, 1100], width: 120, room: 'kids' },
];

export const BALCONY = { id: 'balcony', name: 'Balcony', rect: [50, 0, 450, 150] as Rect };

/** Device kinds every room carries; door and window contacts sit on the openings. */
export const ROOM_KINDS: readonly DeviceKind[] = [
  'light', 'scene', 'climate', 'temperature', 'humidity', 'occupancy', 'plug', 'power', 'energy', 'camera',
];

/** Entity id of a demo device or contact. */
export const entity = {
  light: (r: string) => `light.${r}_light`,
  scene: (r: string) => `scene.${r}_bright`,
  climate: (r: string) => `climate.${r}_thermostat`,
  temperature: (r: string) => `sensor.${r}_temperature`,
  humidity: (r: string) => `sensor.${r}_humidity`,
  occupancy: (r: string) => `binary_sensor.${r}_occupancy`,
  plug: (r: string) => `switch.${r}_plug`,
  power: (r: string) => `sensor.${r}_plug_power`,
  energy: (r: string) => `sensor.${r}_plug_energy`,
  camera: (r: string) => `camera.${r}_camera`,
  door: (r: string) => `binary_sensor.${r}_door`,
  window: (r: string) => `binary_sensor.${r}_window`,
} satisfies Record<DeviceKind | 'door' | 'window', (room: string) => string>;

const polygon = ([x0, y0, x1, y1]: Rect): Point[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Point `inward` cm into the room from an opening, shifted `along` cm along its wall. */
function nearOpening(rect: Rect, at: Point, inward: number, along: number): Point {
  const [x0, y0, x1, y1] = rect;
  const horizontal = at[1] === y0 || at[1] === y1;
  if (horizontal) return [at[0] + along, at[1] + (at[1] === y0 ? inward : -inward)];
  return [at[0] + (at[0] === x0 ? inward : -inward), at[1] + along];
}

function roomDevices(r: DemoRoom): Device[] {
  const [x0, y0, x1, y1] = r.rect;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const at: Record<DeviceKind, Point> = {
    light: [cx, cy],
    scene: nearOpening(r.rect, r.door.at, 10, r.door.width / 2 + 15),
    climate: nearOpening(r.rect, r.window.at, 15, 0),
    // One physical sensor: the card shows both in one chip.
    temperature: [x0 + 30, y0 + 60],
    humidity: [x0 + 30, y0 + 60],
    occupancy: [x1 - 30, y0 + 30],
    plug: [x1 - 80, y1 - 30],
    power: [x1 - 80, y1 - 30],
    energy: [x1 - 80, y1 - 30],
    // Shares the occupancy sensor's spot; no view shows both.
    camera: [x1 - 30, y0 + 30],
  };
  const carried = new Set(HEATERS.flatMap((h) => (h.entity ? [h.entity] : [])));
  return ROOM_KINDS.filter((kind) => !carried.has(entity[kind](r.id))).map((kind) => ({
    entity: entity[kind](r.id),
    kind,
    position: at[kind],
    ...(kind === 'camera' ? { rotation: 135 } : {}),
  }));
}

export function demoPlan(): Plan {
  const [bx0, , bx1, by1] = BALCONY.rect;
  return {
    rooms: ROOMS.map((r) => ({ id: r.id, name: r.name, area: r.id, polygon: polygon(r.rect) })),
    outdoor: [{ id: BALCONY.id, name: BALCONY.name, area: BALCONY.id, polygon: polygon(BALCONY.rect) }],
    openings: [
      ...ROOMS.flatMap((r): Opening[] => [
        { kind: 'door', at: r.door.at, width: r.door.width, contact: entity.door(r.id) },
        { kind: 'window', at: r.window.at, width: r.window.width, contact: entity.window(r.id) },
      ]),
      ...EXTRA_DOORS,
    ],
    heaters: HEATERS.map((h) => ({ ...h })),
    devices: [
      ...ROOMS.flatMap(roomDevices),
      { entity: entity.temperature(BALCONY.id), kind: 'temperature', position: [bx0 + 30, by1 - 30] },
      { entity: entity.humidity(BALCONY.id), kind: 'humidity', position: [bx0 + 30, by1 - 30] },
      { entity: entity.camera(BALCONY.id), kind: 'camera', position: [bx1 - 30, 30], rotation: 135 },
    ],
  };
}

/** Area of each entity, as provisioned into Home Assistant's registries. */
export function entityAreas(): Record<string, string> {
  const plan = demoPlan();
  const areas: Record<string, string> = {};
  for (const r of ROOMS) {
    for (const kind of ROOM_KINDS) areas[entity[kind](r.id)] = r.id;
    areas[entity.door(r.id)] = r.id;
    areas[entity.window(r.id)] = r.id;
  }
  for (const d of plan.devices ?? []) if (d.entity.includes(`.${BALCONY.id}_`)) areas[d.entity] = BALCONY.id;
  return areas;
}

// ---------------------------------------------------------------- Home Assistant configuration

const helper = {
  light: (r: string) => `input_boolean.${r}_light_on`,
  level: (r: string) => `input_number.${r}_light_level`,
  occupied: (r: string) => `input_boolean.${r}_occupied`,
  door: (r: string) => `input_boolean.${r}_door_open`,
  window: (r: string) => `input_boolean.${r}_window_open`,
  plug: (r: string) => `input_boolean.${r}_plug_on`,
  load: (r: string) => `input_number.${r}_plug_load`,
  heater: (r: string) => `input_boolean.${r}_heater`,
  temperature: (r: string) => `input_number.${r}_temperature`,
  humidity: (r: string) => `input_number.${r}_humidity`,
};

const objectId = (entityId: string) => entityId.split('.')[1]!;
const target = (entityId: string) => ({ entity_id: entityId });
const on = (e: string) => `{{ is_state('${e}', 'on') }}`;

export const CAMERA_CLIP = '/config/demo-media/camera.mp4';
/** Where Home Assistant serves the deployed card: /config/www/home-plan/ as /local/home-plan/. */
export const CARD_DIR = 'home-plan';
export const DASHBOARD = 'home-plan';
/** Storage-mode dashboard with one card, so Home Assistant offers the card editor on the demo; created by provisioning, never overwritten. */
export const EDITOR_DASHBOARD = 'plan-editor';

function helpers(): Record<string, Value> {
  const booleans: Record<string, Value> = {};
  const numbers: Record<string, Value> = {};
  for (const r of ROOMS) {
    const b = (h: string, name: string, initial: boolean) => (booleans[objectId(h)] = { name: `${r.name} ${name}`, initial });
    b(helper.light(r.id), 'light on', false);
    b(helper.occupied(r.id), 'occupied', false);
    b(helper.door(r.id), 'door open', false);
    b(helper.window(r.id), 'window open', false);
    b(helper.plug(r.id), 'plug on', r.id === 'office' || r.id === 'living');
    b(helper.heater(r.id), 'heater', false);
    numbers[objectId(helper.level(r.id))] = { name: `${r.name} light level`, min: 0, max: 255, step: 1, initial: 180 };
    numbers[objectId(helper.load(r.id))] = { name: `${r.name} plug load`, min: 0, max: 2500, step: 1, unit_of_measurement: 'W', initial: 60 };
    numbers[objectId(helper.temperature(r.id))] = { name: `${r.name} temperature`, min: 5, max: 35, step: 0.1, unit_of_measurement: '°C', initial: r.target - 1.5 };
    numbers[objectId(helper.humidity(r.id))] = { name: `${r.name} humidity`, min: 20, max: 90, step: 1, unit_of_measurement: '%', initial: r.id === 'bath' ? 65 : 45 };
  }
  numbers[objectId(helper.temperature(BALCONY.id))] = { name: 'Balcony temperature', min: -20, max: 40, step: 0.1, unit_of_measurement: '°C', initial: 8 };
  numbers[objectId(helper.humidity(BALCONY.id))] = { name: 'Balcony humidity', min: 20, max: 100, step: 1, unit_of_measurement: '%', initial: 75 };
  return { input_boolean: booleans, input_number: numbers };
}

function templates(): Value {
  const lights: Value[] = [];
  const sensors: Value[] = [];
  const binarySensors: Value[] = [];
  const switches: Value[] = [];
  const sensor = (id: string, name: string, state: string, unit: string, deviceClass: string): Value => ({
    name, unique_id: objectId(id), default_entity_id: id, state, unit_of_measurement: unit, device_class: deviceClass, state_class: 'measurement',
  });
  for (const r of ROOMS) {
    lights.push({
      name: `${r.name} light`,
      unique_id: objectId(entity.light(r.id)),
      default_entity_id: entity.light(r.id),
      state: on(helper.light(r.id)),
      level: `{{ states('${helper.level(r.id)}') | int(0) }}`,
      turn_on: { action: 'input_boolean.turn_on', target: target(helper.light(r.id)) },
      turn_off: { action: 'input_boolean.turn_off', target: target(helper.light(r.id)) },
      set_level: [
        { action: 'input_number.set_value', target: target(helper.level(r.id)), data: { value: '{{ brightness }}' } },
        { action: 'input_boolean.turn_on', target: target(helper.light(r.id)) },
      ],
    });
    sensors.push(
      sensor(entity.temperature(r.id), `${r.name} temperature`, `{{ states('${helper.temperature(r.id)}') }}`, '°C', 'temperature'),
      sensor(entity.humidity(r.id), `${r.name} humidity`, `{{ states('${helper.humidity(r.id)}') }}`, '%', 'humidity'),
      sensor(entity.power(r.id), `${r.name} plug power`,
        `{{ states('${helper.load(r.id)}') | float(0) if is_state('${helper.plug(r.id)}', 'on') else 0 }}`, 'W', 'power'),
    );
    const binary = (id: string, name: string, h: string, deviceClass: string): Value => ({
      name, unique_id: objectId(id), default_entity_id: id, state: on(h), device_class: deviceClass,
    });
    binarySensors.push(
      binary(entity.occupancy(r.id), `${r.name} occupancy`, helper.occupied(r.id), 'occupancy'),
      binary(entity.door(r.id), `${r.name} door`, helper.door(r.id), 'door'),
      binary(entity.window(r.id), `${r.name} window`, helper.window(r.id), 'window'),
    );
    switches.push({
      name: `${r.name} plug`,
      unique_id: objectId(entity.plug(r.id)),
      default_entity_id: entity.plug(r.id),
      state: on(helper.plug(r.id)),
      turn_on: { action: 'input_boolean.turn_on', target: target(helper.plug(r.id)) },
      turn_off: { action: 'input_boolean.turn_off', target: target(helper.plug(r.id)) },
    });
  }
  sensors.push(
    sensor(entity.temperature(BALCONY.id), 'Balcony temperature', `{{ states('${helper.temperature(BALCONY.id)}') }}`, '°C', 'temperature'),
    sensor(entity.humidity(BALCONY.id), 'Balcony humidity', `{{ states('${helper.humidity(BALCONY.id)}') }}`, '%', 'humidity'),
  );
  return [{ light: lights, sensor: sensors, binary_sensor: binarySensors, switch: switches }];
}

/** Names of YAML-platform entities; Home Assistant derives their entity ids from them. */
const nameOf = (entityId: string) =>
  objectId(entityId).split('_').map((w, i) => (i === 0 ? w[0]!.toUpperCase() + w.slice(1) : w)).join(' ');

const cameraSpaces = [...ROOMS.map((r) => r.id), BALCONY.id];

function platforms(): Record<string, Value> {
  return {
    climate: ROOMS.map((r) => ({
      platform: 'generic_thermostat',
      name: nameOf(entity.climate(r.id)),
      unique_id: objectId(entity.climate(r.id)),
      heater: helper.heater(r.id),
      target_sensor: entity.temperature(r.id),
      min_temp: 15,
      max_temp: 26,
      target_temp: r.target,
      initial_hvac_mode: 'heat',
      precision: 0.1,
      target_temp_step: 0.5,
      cold_tolerance: 0.2,
      hot_tolerance: 0.2,
    })),
    sensor: ROOMS.map((r) => ({
      platform: 'integration',
      name: nameOf(entity.energy(r.id)),
      unique_id: objectId(entity.energy(r.id)),
      source: entity.power(r.id),
      unit_prefix: 'k',
      round: 3,
      method: 'left',
      max_sub_interval: { minutes: 1 },
    })),
    // ffmpeg cameras take no unique_id, so Home Assistant cannot assign them an area.
    // [impl->dsn~demo-camera~1]
    camera: cameraSpaces.map((s) => ({
      platform: 'ffmpeg',
      name: nameOf(entity.camera(s)),
      input: `-re -stream_loop -1 -i ${CAMERA_CLIP}`,
    })),
    scene: ROOMS.map((r) => ({
      id: objectId(entity.scene(r.id)),
      name: nameOf(entity.scene(r.id)),
      entities: { [entity.light(r.id)]: { state: 'on', brightness: 255 } },
    })),
  };
}

const roomIds = ROOMS.map((r) => r.id);
const every = (seconds: number) => [{ trigger: 'time_pattern', seconds: `/${seconds}` }];

/** Automations that keep the demo home moving. */
function simulation(): Value[] {
  const out = helper.temperature(BALCONY.id);
  return [
    {
      id: 'demo_presence',
      alias: 'Demo: someone enters or leaves a room',
      triggers: every(15),
      actions: [
        { variables: { room: `{{ ${JSON.stringify(roomIds)} | random }}` } },
        { action: 'input_boolean.toggle', target: { entity_id: '{{ "input_boolean." ~ room ~ "_occupied" }}' } },
      ],
    },
    {
      id: 'demo_lights_follow_presence',
      alias: 'Demo: lights follow presence',
      mode: 'parallel',
      triggers: [{ trigger: 'state', entity_id: roomIds.map(helper.occupied) }],
      actions: [
        { variables: { room: "{{ trigger.entity_id.split('.')[1] | replace('_occupied', '') }}" } },
        {
          if: [{ condition: 'template', value_template: "{{ trigger.to_state.state == 'on' }}" }],
          then: [{ action: 'light.turn_on', target: { entity_id: '{{ "light." ~ room ~ "_light" }}' }, data: { brightness: '{{ range(40, 256) | random }}' } }],
          else: [{ action: 'light.turn_off', target: { entity_id: '{{ "light." ~ room ~ "_light" }}' } }],
        },
      ],
    },
    {
      id: 'demo_climate',
      alias: 'Demo: room temperatures follow heaters, open windows and the outside',
      triggers: every(30),
      actions: [
        {
          action: 'input_number.set_value',
          target: target(out),
          data: { value: `{{ ([[states('${out}') | float(8) + (range(-3, 4) | random) / 10, 0] | max, 16] | min) | round(1) }}` },
        },
        {
          repeat: {
            for_each: roomIds,
            sequence: [
              {
                variables: {
                  t: "{{ states('input_number.' ~ repeat.item ~ '_temperature') | float(20) }}",
                  outside: `{{ states('${out}') | float(8) }}`,
                  heat: "{{ 0.3 if is_state('input_boolean.' ~ repeat.item ~ '_heater', 'on') else 0 }}",
                  draft: "{{ 0.03 if is_state('input_boolean.' ~ repeat.item ~ '_window_open', 'on') else 0 }}",
                  h: "{{ states('input_number.' ~ repeat.item ~ '_humidity') | float(45) }}",
                },
              },
              {
                action: 'input_number.set_value',
                target: { entity_id: "{{ 'input_number.' ~ repeat.item ~ '_temperature' }}" },
                data: { value: '{{ (t + heat - (0.01 + draft) * (t - outside) + (range(-3, 4) | random) / 100) | round(1) }}' },
              },
              {
                action: 'input_number.set_value',
                target: { entity_id: "{{ 'input_number.' ~ repeat.item ~ '_humidity' }}" },
                data: { value: '{{ [[h + (range(-2, 3) | random), 30] | max, 80] | min }}' },
              },
            ],
          },
        },
      ],
    },
    {
      id: 'demo_plugs',
      alias: 'Demo: a plug switches or changes its load',
      triggers: every(20),
      actions: [
        { variables: { room: `{{ ${JSON.stringify(roomIds)} | random }}` } },
        {
          if: [{ condition: 'template', value_template: "{{ is_state('input_boolean.' ~ room ~ '_plug_on', 'on') and range(2) | random == 0 }}" }],
          then: [{ action: 'input_boolean.turn_off', target: { entity_id: "{{ 'input_boolean.' ~ room ~ '_plug_on' }}" } }],
          else: [
            { action: 'input_number.set_value', target: { entity_id: "{{ 'input_number.' ~ room ~ '_plug_load' }}" }, data: { value: '{{ range(5, 2200) | random }}' } },
            { action: 'input_boolean.turn_on', target: { entity_id: "{{ 'input_boolean.' ~ room ~ '_plug_on' }}" } },
          ],
        },
      ],
    },
    {
      id: 'demo_openings',
      alias: 'Demo: a door or window opens or closes',
      triggers: every(45),
      actions: [
        {
          action: 'input_boolean.toggle',
          target: { entity_id: `{{ 'input_boolean.' ~ (${JSON.stringify(roomIds)} | random) ~ (['_door_open', '_window_open'] | random) }}` },
        },
      ],
    },
  ];
}

/** `cardFile`: the deployed bundle's file name, which carries its content hash. */
export function configuration(cardFile: string): Record<string, Value> {
  return {
    homeassistant: {
      name: 'Home plan demo',
      latitude: 52.52,
      longitude: 13.405,
      elevation: 34,
      unit_system: 'metric',
      time_zone: 'Europe/Berlin',
      country: 'DE',
      currency: 'EUR',
      language: 'en',
    },
    frontend: {},
    config: {},
    history: {},
    logbook: {},
    logger: { default: 'warning' },
    ffmpeg: {},
    lovelace: {
      resource_mode: 'yaml',
      resources: [{ url: `/local/${CARD_DIR}/${cardFile}`, type: 'module' }],
      dashboards: {
        [DASHBOARD]: { mode: 'yaml', filename: 'dashboards/home-plan.yaml', title: 'Home plan', icon: 'mdi:floor-plan', show_in_sidebar: true },
        ...Object.fromEntries(
          Object.entries(PHONE_DASHBOARDS).map(([id, title]) => [
            id,
            { mode: 'yaml', filename: `dashboards/${id}.yaml`, title, icon: 'mdi:cellphone', show_in_sidebar: true },
          ]),
        ),
      },
    },
    ...helpers(),
    template: templates(),
    ...platforms(),
    automation: simulation(),
  };
}

/** Dashboards whose url path is a view type the card sits in on a phone, outside a panel. */
export const PHONE_DASHBOARDS: Record<string, string> = {
  'phone-masonry': 'Phone: masonry',
  'phone-sections': 'Phone: sections',
  'phone-tabs': 'Phone: tabs',
};

/** A small card above the plan: the first entities of a room, as a dashboard has beside the plan. */
function beside(space: string, count = 4): Value {
  return {
    type: 'entities',
    title: space === BALCONY.id ? BALCONY.name : ROOMS.find((r) => r.id === space)!.name,
    entities: Object.entries(entityAreas())
      .filter(([, a]) => a === space)
      .map(([e]) => e)
      .slice(0, count),
  };
}

/**
 * A dashboard of one kind the card meets outside a panel view: a masonry view with two cards above
 * the plan, a sections view with the same, and four views so their tabs stand in Home Assistant's
 * top bar. `demo/phone.ts` and `demo/webkit.ts` check the action bar's place in each.
 */
export function phoneDashboard(urlPath: string): Value {
  const plan = demoPlan();
  const card = { type: 'custom:home-plan-card', plan: plan as unknown as Value };
  const views: Value[] = [
    { title: 'Plan', path: 'plan', type: 'masonry', cards: [beside('living', 3), beside('bedroom', 2), card] },
  ];
  if (urlPath === 'phone-sections') {
    views[0] = {
      title: 'Plan',
      path: 'plan',
      type: 'sections',
      sections: [{ cards: [beside('living', 3), beside('bedroom', 2)] }, { cards: [card] }],
    };
  }
  if (urlPath === 'phone-tabs') {
    views[0] = { title: 'Plan', path: 'plan', type: 'masonry', cards: [beside('hall', 3), beside('kitchen', 2), card] };
    views.push(
      { title: 'Living', path: 'living', type: 'masonry', cards: [beside('living')] },
      { title: 'Bedroom', path: 'bedroom', type: 'masonry', cards: [beside('bedroom')] },
      { title: 'Office', path: 'office', type: 'masonry', cards: [beside('office')] },
    );
  }
  return { title: PHONE_DASHBOARDS[urlPath]!, views };
}

export function dashboard(): Value {
  const plan = demoPlan();
  return {
    title: 'Home plan demo',
    views: [
      { title: 'Plan', path: 'plan', type: 'panel', cards: [{ type: 'custom:home-plan-card', plan: plan as unknown as Value }] },
      {
        title: 'Devices',
        path: 'devices',
        cards: [...ROOMS.map((r) => r.id), BALCONY.id].map((space) => ({
          type: 'entities',
          title: space === BALCONY.id ? BALCONY.name : ROOMS.find((r) => r.id === space)!.name,
          entities: Object.entries(entityAreas())
            .filter(([, a]) => a === space)
            .map(([e]) => e),
        })),
      },
    ],
  };
}
