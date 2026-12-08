/**
 * Everything the card takes from or asks of Home Assistant goes through the viewer's `hass`
 * object: states, service calls, the more-info dialog and camera images from Home Assistant's
 * camera proxy. The card makes no other network request. [impl->dsn~card-only~1]
 */
import type { States } from './views.ts';

/** The part of Home Assistant's `hass` object the card uses. */
export interface HomeAssistant {
  states: States;
  callService(domain: string, service: string, data: Record<string, unknown>): Promise<unknown>;
  /** Absolute URL of a path on the Home Assistant server. */
  hassUrl(path?: string): string;
  /** The frontend's theme; `darkMode` follows the user's choice, which may differ from the system's. */
  themes?: { darkMode?: boolean };
}

export const toggleLight = (hass: HomeAssistant, entity: string) => hass.callService('light', 'toggle', { entity_id: entity });

export const activateScene = (hass: HomeAssistant, entity: string) => hass.callService('scene', 'turn_on', { entity_id: entity });

/** Asks Home Assistant's frontend to open its more-info dialog for the entity. */
export function moreInfo(from: HTMLElement, entity: string): void {
  from.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId: entity }, bubbles: true, composed: true }));
}

/**
 * Still image of a camera through Home Assistant's camera proxy: the entity's `entity_picture`
 * carries the access token; `tick` makes the browser fetch a new frame.
 */
export function cameraImage(hass: HomeAssistant, entity: string, tick: number): string | undefined {
  const picture = hass.states[entity]?.attributes.entity_picture;
  if (typeof picture !== 'string') return undefined;
  return `${hass.hassUrl(picture)}${picture.includes('?') ? '&' : '?'}tick=${tick}`;
}

/** Toggles a light or switch through its own domain's service. */
export const toggleEntity = (hass: HomeAssistant, entity: string) => hass.callService(entity.split('.')[0]!, 'toggle', { entity_id: entity });
