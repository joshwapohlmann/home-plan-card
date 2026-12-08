/**
 * The symbol table: device icons, chip samples and each view's legend. The plan's markers take
 * their icons from here and the legend lists the same entries, drawn with the same pieces, so a
 * symbol cannot appear on the plan without appearing in the legend. [impl->dsn~legend-info-button~2]
 */
import type { DeviceKind } from './plan.ts';
import type { HeaterState } from './layout.ts';
import { HEAT_STOPS } from './heat.ts';
import { SECURITY_TINT, WARM_WHITE, energyColour, type Rgb } from './underlay.ts';
import { VIEW_KINDS, type ViewName } from './views.ts';

/** Icon of each device kind: [active, inactive]. */
export const ICONS: Record<DeviceKind, [on: string, off: string]> = {
  light: ['mdi:lightbulb', 'mdi:lightbulb-outline'],
  scene: ['mdi:palette', 'mdi:palette'],
  climate: ['mdi:thermostat', 'mdi:thermostat'],
  temperature: ['mdi:thermometer', 'mdi:thermometer'],
  humidity: ['mdi:water-percent', 'mdi:water-percent'],
  occupancy: ['mdi:motion-sensor', 'mdi:motion-sensor-off'],
  plug: ['mdi:power-plug', 'mdi:power-plug-off'],
  power: ['mdi:flash', 'mdi:flash-outline'],
  energy: ['mdi:lightning-bolt', 'mdi:lightning-bolt'],
  camera: ['mdi:cctv', 'mdi:cctv'],
};

export type OpeningState = 'open' | 'closed' | 'unknown';

export type LegendItem =
  | { type: 'icon'; kind: DeviceKind; active: boolean; label: string }
  | { type: 'chip'; kind: DeviceKind; active: boolean; text: string; label: string }
  | { type: 'camera'; label: string }
  | { type: 'heater'; state: HeaterState; label: string }
  | { type: 'opening'; kind: 'door' | 'window'; state: OpeningState; coded: boolean; label: string }
  | { type: 'scale'; stops: readonly [number, Rgb][]; label: string }
  | { type: 'glow'; colours: Rgb[]; label: string }
  | { type: 'tint'; colour: string; label: string }
  | { type: 'presence'; label: string }
  | { type: 'leader'; label: string }
  | { type: 'total'; text: string; label: string };

/** Legend entries of each device kind as its view shows it. */
const DEVICES: Record<DeviceKind, LegendItem[]> = {
  light: [
    { type: 'icon', kind: 'light', active: true, label: 'Light on' },
    { type: 'icon', kind: 'light', active: false, label: 'Light off' },
  ],
  scene: [{ type: 'icon', kind: 'scene', active: false, label: 'Scene' }],
  climate: [
    { type: 'chip', kind: 'climate', active: true, text: '19.5° → 21°', label: 'Thermostat heating: current → target' },
    { type: 'chip', kind: 'climate', active: false, text: '21.2° → 21°', label: 'Thermostat idle' },
  ],
  temperature: [{ type: 'chip', kind: 'temperature', active: false, text: '21.4° · 48%', label: 'Temperature · humidity at one sensor' }],
  humidity: [{ type: 'chip', kind: 'humidity', active: false, text: '48%', label: 'Humidity' }],
  occupancy: [],
  plug: [
    { type: 'chip', kind: 'plug', active: true, text: '926 W', label: 'Plug on, its power' },
    { type: 'icon', kind: 'plug', active: false, label: 'Plug off' },
  ],
  power: [{ type: 'chip', kind: 'power', active: true, text: '60 W', label: 'Power sensor' }],
  energy: [],
  camera: [{ type: 'camera', label: 'Camera: live picture, the dot marks the camera' }],
};

const OPENINGS = (coded: boolean): LegendItem[] =>
  coded
    ? [
        { type: 'opening', kind: 'door', state: 'closed', coded, label: 'Door closed' },
        { type: 'opening', kind: 'door', state: 'open', coded, label: 'Door open' },
        { type: 'opening', kind: 'window', state: 'closed', coded, label: 'Window closed' },
        { type: 'opening', kind: 'window', state: 'open', coded, label: 'Window open' },
        { type: 'opening', kind: 'door', state: 'unknown', coded, label: 'Door or window without a contact or state' },
      ]
    : [
        { type: 'opening', kind: 'door', state: 'open', coded, label: 'Door or window open' },
        { type: 'opening', kind: 'door', state: 'closed', coded, label: 'Door closed' },
      ];

/** Radiators on the walls in every view: off, on but not heating, heating. [impl->dsn~heaters-on-walls~3] */
const HEATERS: LegendItem[] = [
  { type: 'heater', state: 'off', label: 'Radiator off, without an entity, or unavailable' },
  { type: 'heater', state: 'warm', label: 'Radiator on, not heating' },
  { type: 'heater', state: 'heating', label: 'Radiator heating' },
];

const UNDERLAYS: Record<ViewName, LegendItem[]> = {
  light: [{ type: 'glow', colours: [WARM_WHITE], label: 'Light glow: its colour and brightness, up to the walls' }],
  heating: [
    { type: 'scale', stops: HEAT_STOPS, label: 'Heat field 16 to 26 °C; fainter further from a sensor, blank where none reaches' },
  ],
  security: [{ type: 'tint', colour: SECURITY_TINT, label: 'Room with a door or window to the outside open' }],
  energy: [
    { type: 'glow', colours: [energyColour(60), energyColour(2000)], label: 'Consumer glow: larger and redder with more power' },
    { type: 'total', text: '986 W', label: "Room's total power, under its name" },
  ],
};

const COMMON: LegendItem[] = [
  { type: 'presence', label: 'Someone in the room' },
  { type: 'leader', label: 'Marker moved aside; the dot marks the device' },
];

/**
 * Legend of a view: its devices, openings where they show a state (their colours when `coded`, the
 * neutral open and closed in heating, nothing where the card draws no state), its underlay, presence,
 * leaders. [impl->dsn~view-contents~3]
 */
export function legend(view: ViewName, coded: boolean): LegendItem[] {
  return [
    ...VIEW_KINDS[view].flatMap((k) => DEVICES[k]),
    ...HEATERS,
    ...(view === 'security' || coded ? OPENINGS(true) : view === 'heating' ? OPENINGS(false) : []),
    ...UNDERLAYS[view],
    ...COMMON,
  ];
}
