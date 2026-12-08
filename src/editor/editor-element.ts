/**
 * The card's visual editor, which Home Assistant shows in its card editor dialog: the dialog's
 * column shows the plan's rooms, devices, heaters by room and problems and a Draw button; drawing happens in the
 * full-window view, opened at once for an empty plan. Every change is reported to Home Assistant
 * as `config-changed`, so its save, cancel, preview and YAML view work as for any card.
 * [impl->dsn~editor-visual-editor~1] [impl->dsn~heaters-on-walls~3] [impl->dsn~editor-entity-picker~2]
 */
import { LitElement, css, html, nothing } from 'lit';
import type { HomeAssistant } from '../ha.ts';
import { validatePlan, type Plan } from '../plan.ts';
import './full-window.ts';
import type { EditorConfig } from './full-window.ts';
import { entityItems, unplacedCount, type Registries } from './picker.ts';

export interface PlanSummary {
  rooms: number;
  devices: number;
  openings: number;
  heaters: number;
  /** validatePlan's messages; empty when the card can show the plan. */
  problems: string[];
}

/** Heaters under the room they stand in, rooms in plan order; a heater of a missing room under its id. */
export function heatersByRoom(plan: Plan): { room: string; name: string; heaters: { width: number; entity?: string }[] }[] {
  const groups = new Map<string, { width: number; entity?: string }[]>();
  for (const h of plan.heaters ?? []) groups.set(h.room, [...(groups.get(h.room) ?? []), { width: h.width, ...(h.entity ? { entity: h.entity } : {}) }]);
  const order = [...plan.rooms.map((r) => r.id), ...[...groups.keys()].filter((id) => !plan.rooms.some((r) => r.id === id))];
  return order.filter((id) => groups.has(id)).map((id) => ({ room: id, name: plan.rooms.find((r) => r.id === id)?.name ?? id, heaters: groups.get(id)! }));
}

/** What the dialog's column shows about a plan, whatever state its drawing is in. */
export function planSummary(plan: unknown): PlanSummary {
  const p = (typeof plan === 'object' && plan !== null ? plan : {}) as Partial<Plan>;
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  const checked = validatePlan(plan);
  return { rooms: count(p.rooms), devices: count(p.devices), openings: count(p.openings), heaters: count(p.heaters), problems: checked.ok ? [] : checked.errors };
}

/** True for a plan without rooms, which the editor opens straight into drawing. */
export function isEmptyPlan(plan: unknown): boolean {
  return planSummary(plan).rooms === 0;
}

export class HomePlanCardEditor extends LitElement {
  static override properties = {
    hass: { attribute: false },
    _config: { state: true },
    _drawing: { state: true },
    _openTool: { state: true },
  };

  declare hass?: HomeAssistant;
  declare _config?: EditorConfig;
  declare _drawing: boolean;
  /** Tool the full-window view opens with; undefined for the default. */
  declare _openTool?: 'devices';
  /** The view opens by itself once per editor, for an empty plan; Done then returns for good. */
  private _opened = false;

  constructor() {
    super();
    this._drawing = false;
  }

  /** Called by Home Assistant with the card configuration, also after each change it accepted. */
  setConfig(config: EditorConfig): void {
    this._config = { ...config, plan: config.plan ?? ({ rooms: [] } as unknown as Plan) };
    if (!this._opened && isEmptyPlan(this._config.plan)) {
      this._opened = true;
      this._drawing = true;
    }
  }

  private draw(tool?: 'devices'): void {
    this._opened = true;
    this._openTool = tool;
    this._drawing = true;
  }

  private changePlan(plan: Plan): void {
    if (!this._config) return;
    this._config = { ...this._config, plan };
    this.dispatchEvent(new CustomEvent('config-changed', { detail: { config: this._config }, bubbles: true, composed: true }));
  }

  /** The option beside the plan, reported like the plan so Home Assistant's save and cancel work. */
  private setOpeningsInAllViews(on: boolean): void {
    if (!this._config) return;
    this._config = { ...this._config, openings_in_all_views: on };
    this.dispatchEvent(new CustomEvent('config-changed', { detail: { config: this._config }, bubbles: true, composed: true }));
  }

  private readonly onOpeningsOption = (e: Event): void => {
    if (e.target instanceof HTMLInputElement) this.setOpeningsInAllViews(e.target.checked);
  };

  override render() {
    if (!this._config) return nothing;
    const s = planSummary(this._config.plan);
    return html`<div class="column">
        <div class="counts">
          <span><b>${s.rooms}</b> rooms</span>
          <span><b>${s.devices}</b> devices</span>
          <span><b>${s.openings}</b> doors and windows</span>
          <span><b>${s.heaters}</b> heaters</span>
          ${this.hass && s.problems.length === 0
            ? html`<span class="unplaced"><b>${unplacedCount(entityItems(this.hass as unknown as Registries, this._config.plan))}</b> unplaced entities</span>
              <button class="place" @click=${() => this.draw('devices')}>Place devices</button>`
            : nothing}
        </div>
        ${s.heaters && Array.isArray(this._config.plan.heaters) ? this.heaterList(this._config.plan) : nothing}
        <label class="option">
          <input type="checkbox" .checked=${this._config.openings_in_all_views !== false} @change=${this.onOpeningsOption} />
          <span>Show door and window states in every view</span>
        </label>
        ${s.problems.length
          ? html`<ul class="problems">
              ${s.problems.map((p) => html`<li>${p}</li>`)}
            </ul>`
          : html`<p class="ok">The plan is valid.</p>`}
        <button class="draw" @click=${() => this.draw()}>Draw</button>
      </div>
      ${this._drawing
        ? html`<home-plan-full-window
            .config=${this._config}
            .hass=${this.hass}
            .openTool=${this._openTool}
            @plan-change=${(e: CustomEvent<Plan>) => this.changePlan(e.detail)}
            @done=${() => (this._drawing = false)}
          ></home-plan-full-window>`
        : nothing}`;
  }

  private heaterList(plan: Plan) {
    const name = (e: string) => (this.hass?.states[e]?.attributes.friendly_name as string | undefined) ?? e;
    return html`<div class="heaters">
      ${heatersByRoom(plan).map(
        (g) => html`<div class="heater-room">
          <b>${g.name}</b>
          <ul>
            ${g.heaters.map((h) => html`<li>Heater ${(h.width / 100).toFixed(2)} m${h.entity ? html`, ${name(h.entity)}` : html`, no entity`}</li>`)}
          </ul>
        </div>`,
      )}
    </div>`;
  }

  static override styles = css`
    .option {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 14px;
      cursor: pointer;
    }
    .option input {
      width: 18px;
      height: 18px;
      margin: 0;
    }
    .heaters ul {
      margin: 2px 0 0;
      padding-left: 20px;
      font-size: 13px;
      color: var(--secondary-text-color, #727272);
    }
    .column {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 8px 0;
    }
    .counts {
      display: flex;
      flex-wrap: wrap;
      gap: 16px;
      color: var(--primary-text-color, #212121);
    }
    .problems {
      margin: 0;
      padding-left: 20px;
      color: var(--error-color, #db4437);
      font-size: 13px;
    }
    .ok {
      margin: 0;
      color: var(--secondary-text-color, #727272);
    }
    button.place {
      min-height: 32px;
      padding: 0 16px;
      border: 1px solid var(--primary-color, #03a9f4);
      border-radius: 16px;
      background: transparent;
      color: var(--primary-color, #03a9f4);
      font: inherit;
      cursor: pointer;
    }
    button.draw {
      align-self: flex-start;
      min-width: 120px;
      min-height: 44px;
      border: 0;
      border-radius: 22px;
      background: var(--primary-color, #03a9f4);
      color: var(--text-primary-color, #fff);
      font: inherit;
      font-weight: 500;
      cursor: pointer;
    }
  `;
}

if (!customElements.get('home-plan-card-editor')) customElements.define('home-plan-card-editor', HomePlanCardEditor);
