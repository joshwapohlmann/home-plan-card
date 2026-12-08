/**
 * custom:home-plan-card: the floor plan of the home in a Home Assistant dashboard.
 * One container holds the floor (SVG), the data underlay (canvas), walls, openings and presence
 * (SVG), room names and devices (HTML); the view controller moves it as a whole.
 * [impl->dsn~svg-plan-canvas-heat~1]
 */
import { LitElement, css, html, nothing, svg, type PropertyValues } from 'lit';
import { guard } from 'lit/directives/guard.js';
import { declutter, leader, measured, MOVED, rerunOnLayout, type Box, type Movable, type Wall } from './declutter.ts';
import { inside, type Point } from './geometry.ts';
import { cameraImage, moreInfo, type HomeAssistant } from './ha.ts';
import { INSPECTOR_MIN_CARD, INSPECTOR_WIDTH, historyPolyline, historyRequest, inspectorControls, historyKind, inspectorRows, inspectorTemplate, mainEntity, parseHistory, relativeTime, type InspectorView, type StampedState } from './inspector.ts';
import workerSource from '../build/heat-worker.txt';
import { HeatRunner, type HeatGrid } from './heat-runner.ts';
import { OUTER_WALL, WALL, heaterDrawn, heaterFins, heaterHit, heaterState, layout, wallLines, type HeaterState, type Layout, type PlacedOpening, type WallPiece } from './layout.ts';
import { planEntities, type DeviceKind, type Plan } from './plan.ts';
import { sameSelection, selectionInfo, type Selection } from './selection.ts';
import { ItemGesture, RING_MS, switchCall, type Effect, type ServiceCall } from './switching.ts';
import { HEAT_STOPS } from './heat.ts';
import { cardConfig, type CardConfig } from './config.ts';
import { fitName } from './labels.ts';
import { ICONS, legend, type LegendItem } from './symbols.ts';
import { drawEnergy, drawHeat, drawLight, drawSecurity, heatKey, heatSources } from './underlay.ts';
import { angleOf, apply, invert, scaleOf } from './transform.ts';
import { ViewController, type FitMarker } from './view.ts';
import { CONTACT_VIEWS, VIEWS, chipText, markerSize, markers, roomPower, type EntityState, type Marker, type ViewName } from './views.ts';

export type { HomeAssistant } from './ha.ts';

/** `hass` as Home Assistant provides it, with the websocket call the inspector's history uses. */
type WSHass = HomeAssistant & { callWS?(message: Record<string, unknown>): Promise<unknown> };

/** Floor shadow: stroke widths in cm, centred on the walls; each covers half its width inside the room. */
const FLOOR_SHADE = [60, 52, 44, 36, 28, 20, 12, 6] as const;
/** Bitmap resolution of the floor shadow: cm per pixel; the shadow is soft, so 2 cm shows no steps. */
const SHADE_CM_PER_PX = 2;

/** A computed CSS colour, rgb() or color(srgb ...), as rgb() for a canvas. */
function rgbOf(css: string): string {
  const srgb = css.match(/color\(srgb ([^)]+)\)/);
  const m = srgb ?? css.match(/rgba?\(([^)]+)\)/);
  if (!m) return css;
  const v = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
  const k = srgb ? 255 : 1;
  return `rgb(${Math.round(v[0]! * k)}, ${Math.round(v[1]! * k)}, ${Math.round(v[2]! * k)})`;
}
/** Canvas resolution of the data underlay: cm per pixel. */
const UNDERLAY_CM_PER_PX = 5;
const HEAT_CELL_CM = 10;
const HEAT_DEBOUNCE_MS = 250;
const CAMERA_REFRESH_MS = 10_000;
/** Browser storage key of the chosen view. */
const VIEW_KEY = 'home-plan-card:view';


const UNAVAILABLE = new Set(['unavailable', 'unknown']);

/** Whether a marker's first entity counts as active, for its colour. */
function active(kind: DeviceKind, s: EntityState): boolean {
  switch (kind) {
    case 'light':
    case 'plug':
    case 'occupancy':
      return s.state === 'on';
    case 'climate':
      return s.attributes.hvac_action === 'heating';
    case 'power':
      return Number(s.state) > 0;
    default:
      return false;
  }
}

function storedView(): ViewName {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (VIEWS.some((x) => x.name === v)) return v as ViewName;
  } catch {
    // storage blocked: default view
  }
  return 'light';
}

function storeView(v: ViewName): void {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    // storage blocked: the choice lasts until reload
  }
}

const points = (polygon: readonly Point[]) => polygon.map((p) => p.join(',')).join(' ');
const add = (p: Point, v: Point, k: number): Point => [p[0] + v[0] * k, p[1] + v[1] * k];
const offset = (m: Marker) => m.spread * (markerSize(m)[0] + 4);
/** Room names sit this many px above their point. */
const LABEL_LIFT = 30;
/** A camera thumbnail's centre lies this far from its anchor along the turned diagonal, in px. */
const CAMERA_SHIFT: readonly [number, number] = [52, 31];

/** Height in px of the action bar's row below the plan, margins included. */
const BAR_ROW = 64;

/** A plan with neither rooms nor outdoor areas, as the editor starts it. */
const isEmpty = (plan: Plan): boolean => plan.rooms.length === 0 && !plan.outdoor?.length;

export class HomePlanCard extends LitElement {
  static override properties = {
    hass: { attribute: false },
    config: { state: true },
    isPanel: { type: Boolean, attribute: 'is-panel', reflect: true },
    _view: { state: true },
    _tick: { state: true },
    _selected: { state: true },
    _legendOpen: { state: true },
    _wide: { state: true },
    _history: { state: true },
  };

  declare hass?: HomeAssistant;
  declare config?: CardConfig;
  /** Set by Home Assistant in a panel view. */
  declare isPanel: boolean;
  declare _view: ViewName;
  /** Camera refresh counter. */
  declare _tick: number;
  declare _selected?: Selection;
  declare _legendOpen: boolean;
  /** Card at least 900 px wide and wider than tall: the inspector replaces the action bar. */
  declare _wide: boolean;
  /** 24 h samples of the selection's main value, once Home Assistant's history answered. */
  declare _history?: { entity: string; samples: [number, number][] };

  // Underscored: Home Assistant sets its own properties (such as `layout`) on cards.
  private _layout?: Layout;
  private _watched: string[] = [];
  private _markers = new Map<ViewName, Marker[]>();
  private _controller?: ViewController;
  private _resizeObserver?: ResizeObserver;
  private _wallCache?: { plan: Plan; lines: WallPiece[] };
  /** Canvas context measuring room names for their fit. */
  private _text?: CanvasRenderingContext2D;
  private _hostObserver?: ResizeObserver;
  /** Home Assistant's top bar, cached for its height, and the height published to the styles. */
  private _headerEl?: Element;
  private _headerPx?: number;
  private _heightPx?: number;
  private _headerObserver?: ResizeObserver;
  /** Markers a declutter pass found without a layout; their first layout reruns the pass. [impl->dsn~markers-clear~3] */
  private _layoutObserver?: ResizeObserver;
  /** Reruns their layout made since a pass last found every marker measured. */
  private _layoutReruns = 0;
  private readonly _gesture = new ItemGesture();
  private readonly _pointers = new Set<number>();
  private _holdTimers: ReturnType<typeof setTimeout>[] = [];
  private _clearTimer?: ReturnType<typeof setTimeout>;
  private _viewport?: HTMLElement;
  /** Last hvac_mode other than off seen per climate entity, for switching back on. */
  private readonly _lastMode = new Map<string, string>();
  private _historyAsked?: string;
  private _intersection?: IntersectionObserver;
  private _onScreen = false;
  private _cameraTimer?: ReturnType<typeof setInterval>;
  private _underlayInputs: unknown[] = [];
  /** An underlay drawing that came due while the plan moved; drawn at rest. */
  private _paintAtRest?: (ctx: CanvasRenderingContext2D) => void;
  /** A state change arrived while the plan moved; it renders at rest. */
  private _renderAtRest = false;
  /** Plan, theme and dark mode the floor shadow bitmap was drawn for. */
  private _shadeFor: unknown[] = [];
  private _heat: {
    runner?: HeatRunner;
    grid?: HeatGrid;
    /** Key of the inputs last sent to the solver, and of the field drawn. */
    asked?: string;
    key?: string;
    values?: Float32Array;
    distance?: Float32Array;
    timer?: ReturnType<typeof setTimeout>;
    /** Plan identity for the worker's grid. */
    planKey?: string;
    /** A result arrived while the plan moved; it is painted at rest. */
    paintAtRest?: boolean;
  } = {};

  constructor() {
    super();
    this.isPanel = false;
    this._view = storedView();
    this._tick = 0;
    this._legendOpen = false;
    this._wide = false;
  }

  /** Called by Home Assistant with the card's YAML; a thrown error shows as an error card. */
  setConfig(config: unknown): void {
    const checked = cardConfig(config);
    this.config = checked;
    const plan = checked.plan;
    this._layout = layout(plan);
    this._watched = planEntities(plan);
    this._markers = new Map(VIEWS.map((v) => [v.name, markers(this._layout!, v.name)]));
    this._heat.runner?.destroy();
    this._heat = {};
    this._underlayInputs = [];
    // An empty plan shows a hint without the plan's viewport; gestures restart with the next plan.
    if (isEmpty(plan)) this.releaseView();
  }

  private releaseView(): void {
    this._layoutObserver?.disconnect();
    this._layoutObserver = undefined;
    this._resizeObserver?.disconnect();
    this._resizeObserver = undefined;
    this._intersection?.disconnect();
    this._intersection = undefined;
    this._controller?.destroy();
    this._controller = undefined;
    this._viewport?.removeEventListener('pointerdown', this.onItemDown);
    this._viewport?.removeEventListener('contextmenu', preventDefault);
    this._viewport = undefined;
    this.endPointers();
    clearTimeout(this._clearTimer);
  }

  getCardSize(): number {
    return 8;
  }

  /** The visual editor Home Assistant shows when the card is edited. [impl->dsn~editor-visual-editor~1] */
  static async getConfigElement(): Promise<HTMLElement> {
    await import('./editor/editor-element.ts');
    return document.createElement('home-plan-card-editor');
  }

  /** Configuration of a card added from the card picker: an empty plan, which the editor opens into drawing. */
  static getStubConfig(): Record<string, unknown> {
    return { plan: { rooms: [] } };
  }

  /** Plan point (cm) under a client position; for tests and tools. */
  planPoint(clientX: number, clientY: number): Point | undefined {
    return this._controller?.planPoint(clientX, clientY);
  }

  /** Client position of a plan point (cm); for tests and tools. */
  clientPoint(p: Point): Point | undefined {
    return this._controller?.clientPoint(p);
  }

  /** Shows one view, remembered per browser; zoom and turn stay. [impl->dsn~view-tabs~1] */
  setView(view: ViewName): void {
    this._view = view;
    storeView(view);
  }

  /** A new `hass` arrives on every state change in Home Assistant; render only when a plan entity changed. */
  protected override shouldUpdate(changed: PropertyValues<this>): boolean {
    // The theme can switch without any entity changing, so the attribute is kept here, before the
    // render decision.
    if (changed.has('hass')) this.toggleAttribute('dark', !!this.hass?.themes?.darkMode);
    if (changed.size === 1 && changed.has('hass')) {
      const old = changed.get('hass') as HomeAssistant | undefined;
      if (old && this.hass && old.themes === this.hass.themes && !this._watched.some((e) => old.states[e] !== this.hass!.states[e])) return false;
      // A state change while the plan moves renders when it comes to rest: a render then would
      // repaint the moving plan, which WebKit does at the gesture's scale, frame by frame.
      if (this._controller?.isMoving) {
        this._renderAtRest = true;
        return false;
      }
    }
    return true;
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (this._heightPx === undefined) this.syncHeader();
    const viewport = this.renderRoot.querySelector<HTMLElement>('.viewport');
    const world = this.renderRoot.querySelector<HTMLElement>('.world');
    if (!viewport || !world || !this._layout) return;
    const shadeFor = [this.config?.plan, this.hass?.themes, this.hasAttribute('dark')];
    if (shadeFor.some((v, i) => v !== this._shadeFor[i])) {
      this._shadeFor = shadeFor;
      this.drawShade();
    }
    if (!this._controller) {
      this._controller = new ViewController(viewport, world, this._layout.bounds, this.config!.plan.orientation);
      // Rest work, all in the one frame the controller settles in (the frame after release):
      // in WebKit every change to the plan at rest costs a full repaint of its layer, so the
      // markers' restyle, decluttering, leaders and what waited for rest (state changes, underlay
      // paints) share that one repaint.
      this._controller.onSettle = () => {
        if (this._renderAtRest) {
          this._renderAtRest = false;
          // Rendered now, so the markers it changes are decluttered in the same frame, by updated().
          this.requestUpdate();
          this.performUpdate();
        } else this.declutter();
        if (this._heat.paintAtRest) {
          this._heat.paintAtRest = false;
          if (this._view === 'heating') this.paintHeat();
        }
        const pending = this._paintAtRest;
        this._paintAtRest = undefined;
        if (pending) this.paint(pending);
      };
      // While the plan moves: leaders hide (they are drawn in screen space) by opacity, which
      // WebKit changes on the compositor where a visibility change cost it a repaint of the card.
      this._controller.onChange = () => {
        const leaders = this.renderRoot.querySelector<SVGElement>('svg.leaders');
        if (leaders && leaders.style.opacity !== '0') leaders.style.opacity = '0';
      };
      // [impl->dsn~gestures-pointer-events~3]: the double-tap reset skips every selectable item.
      this._controller.onItem = (e) => this.itemKey(e) !== undefined;
      this._viewport = viewport;
      viewport.addEventListener('pointerdown', this.onItemDown);
      viewport.addEventListener('contextmenu', preventDefault);
      this._controller.setMarkers(this.fitMarkers());
      this._resizeObserver = new ResizeObserver(([entry]) => {
        const box = entry!.contentRect;
        this._controller?.resize({ width: box.width, height: box.height });
      });
      this._resizeObserver.observe(viewport);
      this._intersection = new IntersectionObserver(([entry]) => {
        this._onScreen = entry!.isIntersecting;
        this.syncCameraTimer();
      });
      this._intersection.observe(this);
      document.addEventListener('visibilitychange', this.syncCameraTimer);
    } else if (changed.has('config')) {
      this._controller.setPlan(this._layout.bounds, this.config!.plan.orientation);
      this._controller.setMarkers(this.fitMarkers());
    }
    this.drawUnderlay();
    this.syncCameraTimer();
    this.declutter();
  }

  /** Walls as drawn, computed once per plan. */
  private wallPieces(): WallPiece[] {
    const plan = this.config!.plan;
    if (this._wallCache?.plan !== plan) this._wallCache = { plan, lines: wallLines(plan) };
    return this._wallCache.lines;
  }

  /**
   * Moves markers clear of walls, doors and windows with their swings, room names and each other at
   * the current view: names are measured and kept, markers get --nx/--ny offsets in screen px.
   * [impl->dsn~markers-clear~3]
   */
  private declutter(): void {
    const m = this._controller?.matrix();
    if (!m || !this._layout) return;
    const root = this.renderRoot;
    const turn = (angleOf(m) * Math.PI) / 180;
    const zoom = scaleOf(m);
    const context = (this._text ??= document.createElement('canvas').getContext('2d')!);
    const family = getComputedStyle(this).getPropertyValue('--ha-font-family-body').trim() || 'system-ui, sans-serif';
    // [impl->dsn~markers-clear~3] Walls as drawn, doors and windows with their swings, names and markers.
    const walls: Wall[] = this.wallPieces().map((w) => ({ from: apply(m, w.from), to: apply(m, w.to), half: ((w.outer ? OUTER_WALL : WALL) / 2) * zoom }));
    // A box meets a wall when it comes within the wall's drawn band.
    const onWall = (box: { x: number; y: number; w: number; h: number }): boolean =>
      walls.some((w) => {
        const steps = Math.max(1, Math.ceil(Math.hypot(w.to[0] - w.from[0], w.to[1] - w.from[1])));
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const x = w.from[0] + (w.to[0] - w.from[0]) * t;
          const y = w.from[1] + (w.to[1] - w.from[1]) * t;
          if (Math.abs(x - box.x) <= box.w / 2 + w.half && Math.abs(y - box.y) <= box.h / 2 + w.half) return true;
        }
        return false;
      });
    const names: Box[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('.label')) {
      const lb = this._layout.labels.find((x) => x.id === el.dataset.key);
      if (!lb) continue;
      // A name wider than its room shrinks, breaks or is cut to fit it, and its lift keeps it inside
      // a short room and clear of the walls. [impl->dsn~markers-clear~3]
      const space = this._layout.spaces.find((s) => s.id === lb.id);
      const [x, y] = apply(m, lb.at);
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      let lift = LABEL_LIFT;
      if (space) {
        // The name is horizontal on screen, so the room's inner size is its screen extent, not its
        // extent along the plan's axes, which a turned plan maps elsewhere.
        const pts = space.polygon.map((p) => apply(m, p));
        const xs = pts.map((p) => p[0]);
        const ys = pts.map((p) => p[1]);
        const width = Math.max(...xs) - Math.min(...xs) - OUTER_WALL * zoom;
        const height = Math.max(...ys) - Math.min(...ys) - OUTER_WALL * zoom;
        const fit = fitName(lb.name, width, (text, size) => {
          context.font = `600 ${size}px ${family}`;
          return context.measureText(text).width;
        });
        const name = el.querySelector('.name');
        if (name) name.textContent = fit.lines.join('\n');
        el.style.fontSize = `${fit.size}px`;
        lift = Math.max(0, Math.min(lift, height / 2 - h / 2 - 2));
      }
      while (lift > 0 && onWall({ x, y: y - lift, w, h })) lift -= 1;
      if (space) el.style.setProperty('--label-lift', `${lift}px`);
      else el.style.removeProperty('--label-lift');
      names.push({ x, y: y - lift, w, h });
    }
    const shown = (this._markers.get(this._view) ?? []).flatMap((mk) => {
      const el = root.querySelector<HTMLElement>(`.device[data-key="${CSS.escape(mk.key)}"]`);
      return el ? [{ mk, el }] : [];
    });
    const inverse = invert(m);
    const spaces = this._layout.spaces;
    const aabb = (pts: Point[]): Box => {
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
    };
    const fixed: Box[] = [...names];
    for (const o of this._layout.openings) {
      const along = (t: number, n: number): Point => apply(m, [o.hinge[0] + o.along[0] * t + o.into[0] * n, o.hinge[1] + o.along[1] * t + o.into[1] * n]);
      const w = o.opening.width;
      const half = WALL / 2;
      fixed.push(aabb([along(0, -half), along(w, -half), along(w, half), along(0, half)]));
      // A door's swing quarter circle, approximated by its bounding box.
      if (o.opening.kind === 'door') fixed.push(aabb([along(0, 0), along(w, 0), along(w, w), along(0, w)]));
    }
    for (const h of this._layout.heaters) fixed.push(aabb(heaterDrawn(h.rect, zoom).map((p) => apply(m, p))));
    const areas = new Map(spaces.map((sp) => [sp.id, aabb(sp.polygon.map((pt) => apply(m, pt)))] as const));
    const outline = aabb(spaces.flatMap((sp) => sp.polygon.map((pt) => apply(m, pt))));
    const items = shown.map(({ mk, el }) => {
      const device = apply(m, mk.position);
      let [x, y] = device;
      x += offset(mk);
      if (mk.toward) {
        const [cx, cy] = mk.toward;
        x += (cx * Math.cos(turn) - cy * Math.sin(turn)) * CAMERA_SHIFT[0];
        y += (cx * Math.sin(turn) + cy * Math.cos(turn)) * CAMERA_SHIFT[1];
      }
      const polygon = spaces.find((s) => s.id === (mk.room ?? mk.outdoor))?.polygon;
      const area = areas.get(mk.room ?? mk.outdoor ?? '');
      const box: Movable = { x, y, w: el.offsetWidth, h: el.offsetHeight, extent: area && Math.max(area.w, area.h), area, at: device };
      if (polygon) box.home = (sx, sy) => inside(apply(inverse, [sx, sy]), polygon);
      return { mk, el, device, box };
    });
    // Heaters as drawn at this zoom: at least HEATER_MIN_PX deep, with fins, and hit areas grown to
    // HIT_PX on screen. Both are screen-space sizes, so they are set here, at rest.
    // [impl->dsn~heaters-on-walls~3]
    for (const g of root.querySelectorAll<SVGGElement>('.structure .heater')) {
      const h = this._layout.heaters[Number(g.dataset.heater)];
      if (!h) continue;
      const drawn = heaterDrawn(h.rect, zoom);
      g.querySelector('polygon')?.setAttribute('points', drawn.map((p) => p.join(',')).join(' '));
      g.querySelector('path')?.setAttribute('d', heaterFins(drawn).map(([a, b]) => `M${a.join(',')}L${b.join(',')}`).join(''));
    }
    root.querySelectorAll<SVGPolygonElement>('.heater-hit').forEach((el) => {
      const h = this._layout!.heaters[Number(el.dataset.heaterHit)];
      if (h) el.setAttribute('points', heaterHit(heaterDrawn(h.rect, zoom), zoom).map((p) => p.join(',')).join(' '));
    });
    // Markers measured before their first layout are 0 x 0 and stay put; a ResizeObserver reports
    // that layout and the pass reruns, a few times at most. Chrome also reports the 0 x 0 size an
    // unrendered element starts with, which is ignored.
    this._layoutObserver?.disconnect();
    const unmeasured = items.filter((i) => !measured(i.box));
    if (rerunOnLayout(unmeasured.length, this._layoutReruns)) {
      this._layoutObserver ??= new ResizeObserver((entries) => {
        if (!entries.some((e) => measured({ x: 0, y: 0, w: e.contentRect.width, h: e.contentRect.height }))) return;
        this._layoutObserver?.disconnect();
        this._layoutReruns++;
        this.declutter();
      });
      for (const i of unmeasured) this._layoutObserver.observe(i.el);
    } else if (!unmeasured.length) this._layoutReruns = 0;
    // The part of the card showing the plan, in the same viewport px as the markers, and the controls drawn over it.
    const port = this._viewport?.getBoundingClientRect();
    const visible: Box | undefined = port && { x: port.width / 2, y: port.height / 2, w: port.width, h: port.height };
    const covers: Box[] = port
      ? [...root.querySelectorAll<HTMLElement>('.tabs, .info, .legend, .legend-panel, .action-bar, .inspector')].map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.left - port.left + r.width / 2, y: r.top - port.top + r.height / 2, w: r.width, h: r.height };
        })
      : [];
    const offsets = declutter(fixed, items.map((i) => i.box), {
      walls,
      inPlan: (sx, sy) => {
        const p = apply(inverse, [sx, sy]);
        return spaces.some((sp) => inside(p, sp.polygon));
      },
      reach: Math.max(outline.w, outline.h),
      visible,
      covers,
    });
    const lines: string[] = [];
    offsets.forEach(([dx, dy], i) => {
      const { mk, el, device, box } = items[i]!;
      el.style.setProperty('--nx', `${dx}px`);
      el.style.setProperty('--ny', `${dy}px`);
      // A camera's thumbnail always sits beside its anchor; it counts as moved only when pushed further.
      if (mk.type === 'camera' && Math.hypot(dx, dy) <= MOVED) return;
      const line = leader(device, { ...box, x: box.x + dx, y: box.y + dy });
      if (!line) return;
      const [[x1, y1], [x2, y2]] = line;
      lines.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"></line><circle cx="${x1}" cy="${y1}" r="3"></circle>`);
    });
    // Written only when they change, so a render elsewhere leaves them alone.
    const leaders = root.querySelector<SVGElement>('svg.leaders');
    const markup = lines.join('');
    if (leaders && leaders.dataset.markup !== markup) {
      leaders.innerHTML = markup;
      leaders.dataset.markup = markup;
    }
    if (leaders && leaders.style.opacity === '0') leaders.style.opacity = '';
  }

  /** Releases everything the card started: observers, listeners, gestures, timers, the heat worker. */
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.releaseView();
    this._hostObserver?.disconnect();
    this._hostObserver = undefined;
    this._headerObserver?.disconnect();
    this._headerObserver = undefined;
    window.removeEventListener('resize', this.onResize);
    window.visualViewport?.removeEventListener('resize', this.onResize);
    window.visualViewport?.removeEventListener('scroll', this.onResize);
    document.removeEventListener('visibilitychange', this.syncCameraTimer);
    window.removeEventListener('pointerdown', this.closeLegendOutside, { capture: true });
    clearTimeout(this._heat.timer);
    this._heat.runner?.destroy();
    this._heat.runner = undefined;
    this._onScreen = false;
    this.syncCameraTimer();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this._hostObserver = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      // Not-panel height follows the viewport's own aspect, which is below the width from 900 px on.
      this._wide = width >= INSPECTOR_MIN_CARD && (!this.isPanel || width > height);
    });
    this._hostObserver.observe(this);
    // The top bar's height, a phone's safe area included, once the card and Home Assistant's own
    // chrome have rendered, and again whenever either changes. [impl->dsn~selection-action-bar~3]
    requestAnimationFrame(() => {
      if (!this.isConnected) return;
      this.syncHeader();
      const bar = this.headerElement();
      this._headerObserver ??= new ResizeObserver(() => this.syncHeader());
      this._headerObserver.disconnect();
      if (bar) this._headerObserver.observe(bar);
    });
    window.addEventListener('resize', this.onResize);
    window.visualViewport?.addEventListener('resize', this.onResize);
    window.visualViewport?.addEventListener('scroll', this.onResize);
    // Home Assistant moves cards between parents; recreate the controller on return.
    if (this.hasUpdated) {
      this._underlayInputs = [];
      this.requestUpdate();
    }
  }

  private readonly onResize = (): void => {
    this._headerEl = undefined;
    this.syncHeader();
    const bar = this.headerElement();
    if (bar) {
      this._headerObserver ??= new ResizeObserver(() => this.syncHeader());
      this._headerObserver.disconnect();
      this._headerObserver.observe(bar);
    }
  };

  /** Markers of every view, so the fit, and with it zoom and turn, stays the same across tabs. */
  private fitMarkers(): FitMarker[] {
    return [...this._markers.values()].flat().map((m) => {
      const [width, height] = markerSize(m);
      return { at: m.position, dx: offset(m), width, height };
    });
  }

  /** Refreshes camera thumbnails only while the security view shows, the card is on screen and the page visible. */
  private readonly syncCameraTimer = (): void => {
    const cameras = this._markers.get('security')?.some((m) => m.type === 'camera');
    const wanted = this.isConnected && this._view === 'security' && this._onScreen && document.visibilityState === 'visible' && cameras;
    if (wanted && !this._cameraTimer) this._cameraTimer = setInterval(() => this._tick++, CAMERA_REFRESH_MS);
    if (!wanted && this._cameraTimer) {
      clearInterval(this._cameraTimer);
      this._cameraTimer = undefined;
    }
  };

  /** Redraws the underlay when the view or its inputs changed; the heat field is debounced. */
  private drawUnderlay(): void {
    const plan = this.config!.plan;
    const l = this._layout!;
    const states = this.hass?.states ?? {};
    const view = this._view;
    const entities = (kind: DeviceKind) => l.devices.filter((d) => d.device.kind === kind).map((d) => states[d.device.entity]);
    let inputs: unknown[];
    let draw: (ctx: CanvasRenderingContext2D) => void;
    switch (view) {
      case 'light':
        inputs = entities('light');
        draw = (ctx) => drawLight(ctx, plan, l, states);
        break;
      case 'security':
        inputs = l.openings.map((o) => (o.opening.contact ? states[o.opening.contact]?.state : undefined));
        draw = (ctx) => drawSecurity(ctx, plan, l, states);
        break;
      case 'energy':
        inputs = entities('power');
        draw = (ctx) => drawEnergy(ctx, plan, l, states);
        break;
      case 'heating': {
        const src = heatSources(plan, l, states);
        const key = heatKey(src, plan.openings?.length ?? 0);
        const next = [view, key];
        if (next.length === this._underlayInputs.length && next.every((v, i) => v === this._underlayInputs[i])) return;
        this._underlayInputs = next;
        if (this._heat.key === key) {
          this.paintHeat();
          return;
        }
        // On switching to heating the old underlay goes at once; the field follows.
        if (!this._heat.values) this.paint(() => {});
        clearTimeout(this._heat.timer);
        this._heat.timer = setTimeout(
          () => {
            const h = this._heat;
            h.runner ??= new HeatRunner((r) => {
              h.grid = r.grid;
              h.values = r.values;
              h.distance = r.distance;
              h.key = h.asked;
              performance.measure('home-plan-heat', 'home-plan-heat-start');
              // Painting takes tens of ms on a slow phone: while the plan moves it waits for rest.
              if (this._view !== 'heating') return;
              if (this._controller?.isMoving) h.paintAtRest = true;
              else this.paintHeat();
            }, workerSource);
            h.planKey ??= String(Math.random());
            h.asked = key;
            performance.mark('home-plan-heat-start');
            h.runner.solve(plan, h.planKey, HEAT_CELL_CM, src);
          },
          this._heat.values ? HEAT_DEBOUNCE_MS : 0,
        );
        return;
      }
    }
    const next = [view, ...inputs];
    if (next.length === this._underlayInputs.length && next.every((v, i) => v === this._underlayInputs[i])) return;
    this._underlayInputs = next;
    this.paint(draw);
  }

  private paintHeat(): void {
    const { grid, values, distance } = this._heat;
    if (grid && values && distance) this.paint((ctx) => drawHeat(ctx, grid, values, distance));
  }

  /**
   * Draws the underlay into the hidden canvas and shows it at once in place of the shown one. While
   * the plan moves the drawing waits for rest. [impl->dsn~appealing-look~2]
   */
  private paint(draw: (ctx: CanvasRenderingContext2D) => void): void {
    if (this._controller?.isMoving) {
      this._paintAtRest = draw;
      return;
    }
    const [a, b] = [...this.renderRoot.querySelectorAll<HTMLCanvasElement>('canvas.underlay')];
    if (!a || !b) return;
    const [front, back] = a.classList.contains('front') ? [a, b] : [b, a];
    const ctx = back.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, back.width, back.height);
    ctx.setTransform(1 / UNDERLAY_CM_PER_PX, 0, 0, 1 / UNDERLAY_CM_PER_PX, 0, 0);
    draw(ctx);
    back.classList.add('front');
    front.classList.remove('front');
  }

  /** The item under a pointer event: `m:<marker key>` for a device, chip or camera, `o:<index>` for a door or window. */
  private itemKey(e: Event): string | undefined {
    for (const n of e.composedPath()) {
      if (!(n instanceof Element)) continue;
      if (n.classList.contains('device') && n.hasAttribute('data-key')) {
        // A heater's chip selects and switches as its heater, like the heater's own hit area; an
        // empty data-heater must not read as heater 0.
        // [impl->dsn~heaters-on-walls~3]
        const heater = n.getAttribute('data-heater');
        return heater ? `h:${heater}` : `m:${n.getAttribute('data-key')}`;
      }
      if (n.hasAttribute('data-index') && n.closest('svg.hits')) return `o:${n.getAttribute('data-index')}`;
      if (n.hasAttribute('data-heater') && (n.closest('svg.hits') || n.closest('svg.structure'))) return `h:${n.getAttribute('data-heater')}`;
    }
    return undefined;
  }

  private static selectionOf(key: string): Selection {
    if (key.startsWith('h:')) return { type: 'heater', index: Number(key.slice(2)) };
    return key.startsWith('m:') ? { type: 'marker', key: key.slice(2) } : { type: 'opening', index: Number(key.slice(2)) };
  }

  private static keyOf(sel?: Selection): string | undefined {
    return !sel ? undefined : sel.type === 'marker' ? `m:${sel.key}` : sel.type === 'heater' ? `h:${sel.index}` : `o:${sel.index}`;
  }

  /** Entity an item's tap, hold or double tap acts on. */
  private itemEntity(key: string): string | undefined {
    const sel = HomePlanCard.selectionOf(key);
    if (sel.type === 'opening') return this._layout?.openings[sel.index]?.opening.contact;
    if (sel.type === 'heater') return this._layout?.heaters[sel.index]?.heater.entity;
    return this._markers.get(this._view)?.find((m) => m.key === sel.key)?.entities[0];
  }

  /**
   * One pointer on an item or on empty plan: tap selects, a tap on the selected item clears after the
   * double-tap interval, two taps or a hold act on the item. [impl->dsn~hold-to-switch~2]
   * [impl->dsn~selection-action-bar~3]
   */
  private readonly onItemDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this._pointers.size === 0) {
      window.addEventListener('pointermove', this.onItemMove);
      window.addEventListener('pointerup', this.onItemUp);
      window.addEventListener('pointercancel', this.onItemCancel);
    }
    this._pointers.add(e.pointerId);
    const key = this.itemKey(e);
    this._gesture.down(e.pointerId, e.clientX, e.clientY, e.timeStamp, key);
    if (this._pointers.size === 1 && key) {
      this._holdTimers = [setTimeout(() => this.showRing(key), RING_MS), setTimeout(() => this.holdDue(), 500)];
    } else {
      this.endHoldTimers();
    }
  };

  private readonly onItemMove = (e: PointerEvent): void => {
    if (!this._pointers.has(e.pointerId)) return;
    this._gesture.move(e.pointerId, e.clientX, e.clientY);
    if (!this._gesture.holding) this.endHoldTimers();
  };

  private readonly onItemUp = (e: PointerEvent): void => {
    if (!this._pointers.delete(e.pointerId)) return;
    this.endHoldTimers();
    const effects = this._gesture.up(e.pointerId, e.clientX, e.clientY, e.timeStamp, HomePlanCard.keyOf(this._selected));
    if (this._pointers.size === 0) this.endPointers();
    if (effects.length > 0) clearTimeout(this._clearTimer);
    for (const f of effects) this.apply(f);
  };

  private readonly onItemCancel = (e: PointerEvent): void => {
    if (!this._pointers.has(e.pointerId)) return;
    this._gesture.cancel();
    this.endPointers();
  };

  private endPointers(): void {
    this._pointers.clear();
    this.endHoldTimers();
    window.removeEventListener('pointermove', this.onItemMove);
    window.removeEventListener('pointerup', this.onItemUp);
    window.removeEventListener('pointercancel', this.onItemCancel);
  }

  private endHoldTimers(): void {
    for (const t of this._holdTimers) clearTimeout(t);
    this._holdTimers = [];
    this.renderRoot.querySelectorAll('.ring').forEach((r) => r.remove());
  }

  /** The ring fills around the marker from RING_MS into the hold until the hold acts. */
  private showRing(key: string): void {
    if (!this._gesture.holding || !key.startsWith('m:')) return;
    const el = this.renderRoot.querySelector(`.device[data-key="${CSS.escape(key.slice(2))}"]`);
    if (!el) return;
    const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const [w, h] = [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight];
    ring.setAttribute('class', 'ring');
    ring.setAttribute('width', String(w + 8));
    ring.setAttribute('height', String(h + 8));
    ring.innerHTML = `<rect x="2" y="2" width="${w + 4}" height="${h + 4}" rx="16" pathLength="100"></rect>`;
    el.appendChild(ring);
  }

  private holdDue(): void {
    const f = this._gesture.hold(performance.now());
    if (f) {
      this.endHoldTimers();
      this.apply(f);
    } else if (this._gesture.holding) {
      this._holdTimers = [setTimeout(() => this.holdDue(), 10)];
    }
  }

  private apply(f: Effect): void {
    switch (f.type) {
      case 'select':
        this.select(HomePlanCard.selectionOf(f.key));
        break;
      case 'clear':
        this._selected = undefined;
        break;
      case 'clear-later':
        this._clearTimer = setTimeout(() => (this._selected = undefined), f.ms);
        break;
      case 'act':
        this.switchItem(f.key);
        break;
    }
  }

  /** Starts a selection; on a card with an action bar the card scrolls so it and its bar are on screen. [impl->dsn~selection-action-bar~3] */
  private select(sel: Selection): void {
    const starting = !this._selected;
    this._selected = sel;
    if (starting && !this._wide) {
      void this.updateComplete.then(() => this.scrollToShow());
    }
  }

  /**
   * The top bar Home Assistant draws, found from the card outward through the shadow roots: its
   * bottom is where the window's visible area starts, and on a phone its safe area makes it taller
   * than --header-height. [impl->dsn~selection-action-bar~3]
   */
  private headerElement(): Element | undefined {
    const onScreen = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.top < 200;
    };
    if (this._headerEl?.isConnected && onScreen(this._headerEl)) return this._headerEl;
    let node: Node = this;
    for (;;) {
      const root = node.getRootNode();
      if (root instanceof ShadowRoot || root instanceof Document) {
        const hit = root.querySelector('ha-top-app-bar-fixed, .mdc-top-app-bar, app-header, .toolbar');
        if (hit && onScreen(hit)) return (this._headerEl = hit);
      }
      if (!(root instanceof ShadowRoot)) return undefined;
      node = root.host;
    }
  }

  /** Bottom of Home Assistant's top bar in the viewport; --header-height when no bar shows. */
  private headerBottom(): number {
    const el = this.headerElement();
    if (el) return Math.max(0, el.getBoundingClientRect().bottom);
    return parseFloat(getComputedStyle(this).getPropertyValue('--header-height')) || 56;
  }

  /**
   * Height of the visible window below the top bar. The visual viewport is what a phone shows
   * between the top bar and a bottom toolbar or the zoomed edge, which 100dvh need not match.
   */
  private visibleHeight(): number {
    const vv = window.visualViewport;
    const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    return Math.max(0, Math.round(bottom - this.headerBottom()));
  }

  /** Publishes the top bar's bottom and the visible height below it to the styles, which cap the card. */
  private syncHeader(): void {
    const px = this.headerBottom();
    const height = this.visibleHeight();
    if (px === this._headerPx && height === this._heightPx) return;
    this._headerPx = px;
    this._heightPx = height;
    this.style.setProperty('--hp-header', `${px}px`);
    this.style.setProperty('--hp-height', `${height}px`);
  }

  /**
   * A selection's scroll: brings the whole card, its action bar included, between the top bar and the
   * window's bottom edge, by the least amount, in whatever element Home Assistant scrolls. A card
   * already on screen does not move. [impl->dsn~selection-action-bar~3]
   */
  private scrollToShow(): void {
    const top = this.headerBottom();
    const vv = window.visualViewport;
    const bottom = (vv ? vv.offsetTop + vv.height : window.innerHeight) - 8;
    const rect = this.getBoundingClientRect();
    let remaining = rect.bottom > bottom ? rect.bottom - bottom : rect.top < top ? rect.top - top : 0;
    if (Math.abs(remaining) < 0.5) return;
    // Innermost scrollable ancestor first; the window takes what they cannot.
    for (let node: Element | null = this.parentElement; node; ) {
      const cs = getComputedStyle(node);
      if (/(auto|scroll)/.test(cs.overflowY) && node.scrollHeight > node.clientHeight + 1) {
        const before = node.scrollTop;
        node.scrollTop = before + remaining;
        remaining -= node.scrollTop - before;
        if (Math.abs(remaining) < 0.5) return;
      }
      const root = node.getRootNode();
      node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    window.scrollBy(0, remaining);
  }

  /** Hold or double tap: switch or activate the item, or open its settings. Selection stays, except for settings in the inspector. */
  private switchItem(key: string): void {
    const entity = this.itemEntity(key);
    if (!entity || !this.hass) return;
    navigator.vibrate?.(20);
    const call = switchCall(entity, this.hass.states[entity], this._lastMode.get(entity));
    if (call !== 'settings') {
      this.call(call);
    } else if (this._wide) {
      this.select(HomePlanCard.selectionOf(key));
    } else {
      moreInfo(this, entity);
    }
  }

  private call(c: ServiceCall): void {
    void this.hass?.callService(c.domain, c.service, c.data);
  }

  /** Remembers each climate entity's last mode other than off. */
  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('hass') && this.hass) {
      for (const e of this._watched) {
        const st = this.hass.states[e];
        if (e.startsWith('climate.') && st && st.state !== 'off' && st.state !== 'unavailable' && st.state !== 'unknown') this._lastMode.set(e, st.state);
      }
    }
  }

  /** Keyboard activation of an item (a pointer's click is handled by the pointer events). */
  private keyboardSelect(e: Event, sel: Selection): void {
    e.stopPropagation();
    if ((e as MouseEvent).detail !== 0) return;
    this._selected = sameSelection(this._selected, sel) ? undefined : sel;
  }

  private act(entity: string, action: 'toggle' | 'activate'): void {
    const c = switchCall(entity, this.hass?.states[entity]);
    if (c !== 'settings') this.call(c);
    else if (action === 'activate') this.call({ domain: 'scene', service: 'turn_on', data: { entity_id: entity } });
  }

  /** Legend open: a tap anywhere outside it or its button closes it. */
  private readonly closeLegendOutside = (e: PointerEvent): void => {
    const inside = e.composedPath().some((n) => n instanceof Element && (n.classList.contains('legend-panel') || n.classList.contains('info')));
    if (!inside) this.toggleLegend(false);
  };

  private toggleLegend(open = !this._legendOpen): void {
    this._legendOpen = open;
    if (open) window.addEventListener('pointerdown', this.closeLegendOutside, { capture: true });
    else window.removeEventListener('pointerdown', this.closeLegendOutside, { capture: true });
  }

  /** Entities of the selected item, the one it acts on first. */
  private selectedEntities(sel: Selection, shown: readonly Marker[]): string[] {
    if (sel.type === 'opening') {
      const c = this._layout?.openings[sel.index]?.opening.contact;
      return c ? [c] : [];
    }
    if (sel.type === 'heater') {
      const e = this._layout?.heaters[sel.index]?.heater.entity;
      return e ? [e] : [];
    }
    return shown.find((m) => m.key === sel.key)?.entities ?? [];
  }

  private mainOf(sel: Selection, shown: readonly Marker[]): string | undefined {
    return mainEntity(this.selectedEntities(sel, shown), this.hass?.states ?? {});
  }

  /** Fetches the last 24 h of the main value from Home Assistant's history once per selected entity. Unverified against a running Home Assistant. */
  private askHistory(entity: string | undefined): void {
    const kind = entity ? historyKind(entity, this.hass?.states[entity]) : undefined;
    if (!this._wide || !entity || !kind || !(this.hass as WSHass | undefined)?.callWS || this._historyAsked === entity) return;
    this._historyAsked = entity;
    (this.hass as WSHass)
      .callWS!(historyRequest(entity, Date.now(), kind))
      .then((r) => {
        if (this._historyAsked === entity) this._history = { entity, samples: parseHistory(r, entity, kind) };
      })
      .catch(() => {
        if (this._historyAsked === entity) this._history = { entity, samples: [] };
      });
  }

  /** [impl->dsn~inspector~1] */
  private inspectorView(info: ReturnType<typeof selectionInfo>): InspectorView | undefined {
    const sel = this._selected;
    if (!sel || !info || !this._layout) return undefined;
    const shown = this._markers.get(this._view) ?? [];
    const states = this.hass?.states ?? {};
    const entities = this.selectedEntities(sel, shown);
    const l = this._layout;
    const roomId =
      sel.type === 'marker' ? (shown.find((m) => m.key === sel.key)?.room ?? shown.find((m) => m.key === sel.key)?.outdoor) : sel.type === 'heater' ? l.heaters[sel.index]?.heater.room : l.openings[sel.index]?.rooms[0];
    const room = [...this.config!.plan.rooms, ...(this.config!.plan.outdoor ?? [])].find((r) => r.id === roomId)?.name;
    const primary = entities[0];
    const main = mainEntity(entities, states);
    const now = Date.now();
    const history = main && this._history?.entity === main ? historyPolyline(this._history.samples, now, 280, 70, historyKind(main, states[main]) === 'step') : null;
    const camera = sel.type === 'marker' && shown.find((m) => m.key === sel.key)?.type === 'camera';
    return {
      name: info.name,
      room,
      state: info.state,
      changed: relativeTime((primary ? (states[primary] as StampedState | undefined) : undefined)?.last_changed, now),
      rows: inspectorRows(entities, states),
      entity: info.entity,
      action: info.action,
      controls: primary ? inspectorControls(primary, states[primary]) : {},
      image: camera && this.hass && primary ? cameraImage(this.hass, primary, this._tick) : undefined,
      history: history ? { ...history, step: historyKind(main!, states[main!]) === 'step', unit: typeof states[main!]?.attributes.unit_of_measurement === 'string' ? ` ${states[main!]!.attributes.unit_of_measurement}` : '' } : undefined,
    };
  }

  override render() {
    if (!this.config || !this._layout) return nothing;
    const plan = this.config.plan;
    if (isEmpty(plan)) return html`<ha-card><div class="empty-plan">No plan yet. Edit this card to draw the plan.</div></ha-card>`;
    const l = this._layout;
    const view = this._view;
    const width = l.bounds.x1;
    const height = l.bounds.y1;
    const states = this.hass?.states ?? {};
    const missing = this.hass ? this._watched.filter((e) => !states[e]) : [];
    // Door and window states in every view unless the card turns that off; heating and security
    // always read them. [impl->dsn~view-contents~3]
    const coded = view === 'security' || this.config.openings_in_all_views;
    const contacts = coded || CONTACT_VIEWS.has(view);
    const totals = view === 'energy' ? roomPower(l, states) : undefined;
    const shown = this._markers.get(view) ?? [];
    const selected = this._selected;
    const info = selected ? selectionInfo(selected, shown, l, states) : undefined;
    this.askHistory(info?.entity ? this.mainOf(selected!, shown) : undefined);
    return html`<ha-card class=${this._wide ? 'wide' : ''}>
      <div class="viewport">
        <div class="world" style="width:${width}px;height:${height}px">
          ${guard([plan], () => this.floor(plan, width, height))}
          <canvas
            class="shade"
            width=${Math.ceil(width / SHADE_CM_PER_PX)}
            height=${Math.ceil(height / SHADE_CM_PER_PX)}
            style="width:${width}px;height:${height}px"
          ></canvas>
          ${[0, 1].map(
            (i) => html`<canvas
              class="underlay ${i === 0 ? 'front' : ''}"
              width=${Math.ceil(width / UNDERLAY_CM_PER_PX)}
              height=${Math.ceil(height / UNDERLAY_CM_PER_PX)}
              style="width:${width}px;height:${height}px"
            ></canvas>`,
          )}
          <svg class="structure" viewBox="0 0 ${width} ${height}" width=${width} height=${height}>
            ${guard([plan], () => this.walls(plan, l))}
            ${l.openings.map((o) => {
              const s = contacts && o.opening.contact ? states[o.opening.contact] : undefined;
              return guard([o, contacts, coded, s], () => this.opening(o, contacts, s, coded));
            })}
            ${l.heaters.map((h, i) => {
              const state = heaterState(h.heater.entity ? states[h.heater.entity] : undefined);
              return guard([h, state], () => this.heater(h.rect, state, i));
            })}
            ${plan.rooms.map((r) => {
              const sensors = (l.presence.get(r.id) ?? []).map((e) => states[e]);
              return guard([r, ...sensors], () => this.presence(r.id, r.polygon, sensors.some((s) => s?.state === 'on')));
            })}
          </svg>
          <svg class="hits" viewBox="0 0 ${width} ${height}" width=${width} height=${height}>
            ${l.openings.map((o, i) => {
              const on = selected?.type === 'opening' && selected.index === i;
              return guard([o, on], () => {
                const end = add(o.hinge, o.along, o.opening.width);
                const line = (cls: string) => svg`<line class=${cls} x1=${o.hinge[0]} y1=${o.hinge[1]} x2=${end[0]} y2=${end[1]}></line>`;
                return svg`<g data-index=${i} @click=${(e: Event) => this.keyboardSelect(e, { type: 'opening', index: i })}>
                  ${on ? line('mark') : nothing}${line('hit')}
                </g>`;
              });
            })}
            ${l.heaters.map((h, i) => {
              if (!h.heater.entity) return nothing;
              const on = selected?.type === 'heater' && selected.index === i;
              const pts = h.rect.map((p) => p.join(',')).join(' ');
              // Above the openings' hit lines, since a radiator mostly stands under a window and its
              // drawn shape and 44 px area are what a tap there selects. The hit polygon is sized to
              // the zoom at rest (rewritten by declutter()); this is its rectangle until then.
              // [impl->dsn~heaters-on-walls~3]
              return guard([h, on], () => svg`<g data-heater=${i} @click=${(e: Event) => this.keyboardSelect(e, { type: 'heater', index: i })}>
                ${on ? svg`<polygon class="mark" points=${pts}></polygon>` : nothing}<polygon class="heater-hit" data-heater-hit=${i} points=${pts}></polygon>
              </g>`);
            })}
          </svg>
          <div class="labels">
            ${l.labels.map((lb) => {
              const total = totals?.get(lb.id);
              return guard(
                [lb, total],
                () => html`<div class="label ${lb.outdoor ? 'outdoor' : ''}" data-key=${lb.id} style="left:${lb.at[0]}px;top:${lb.at[1]}px">
                  <span class="name">${lb.name}</span>${total === undefined ? nothing : html`<span class="total">${Math.round(total)} W</span>`}
                </div>`,
              );
            })}
          </div>
          <div class="devices">${shown.map((m) => this.marker(m, selected?.type === 'marker' ? selected.key === m.key : selected?.type === 'heater' && selected.index === m.heater))}</div>
        </div>
        <svg class="leaders"></svg>
      </div>
      <div class="tabs ${this._wide ? 'labelled' : 'compact'}">
        ${VIEWS.map(
          (v) => html`<button class="tab ${v.name === view ? 'active' : ''}" data-view=${v.name} @click=${() => this.setView(v.name)}>
            <ha-icon icon=${v.icon}></ha-icon>${this._wide || v.name === view ? html`<span>${v.label}</span>` : nothing}
          </button>`,
        )}
      </div>
      <button class="info ${this._legendOpen ? 'open' : ''}" title="Legend" @click=${() => this.toggleLegend()}>
        <ha-icon icon="mdi:information-outline"></ha-icon>
      </button>
      ${this._legendOpen ? this.legendPanel(view, coded) : nothing}
      ${view === 'heating' ? html`<div class="legend "><span>16°</span><div class="scale"></div><span>26°</span></div>` : nothing}
      ${this._wide ? inspectorTemplate(this.inspectorView(info), { call: (c) => this.call(c), act: () => info?.entity && info.action && this.act(info.entity, info.action), details: () => info?.entity && moreInfo(this, info.entity) }) : nothing}
      ${!this._wide
        ? html`<div class="action-bar ${info ? '' : 'hint'}">
            <div class="what">
              ${info
                ? html`<span class="name">${info.name}</span><span class="state">${info.state}</span>`
                : html`<span class="state">Tap an item to select it. Hold or double tap to switch it.</span>`}
            </div>
            ${info?.action && info.entity
              ? html`<button class="action" @click=${() => this.act(info.entity!, info.action!)}>
                  <ha-icon icon=${info.action === 'toggle' ? 'mdi:toggle-switch-outline' : 'mdi:play'}></ha-icon>${info.action === 'toggle' ? 'Toggle' : 'Activate'}
                </button>`
              : nothing}
            ${info?.entity
              ? html`<button class="details" @click=${() => moreInfo(this, info.entity!)}><ha-icon icon="mdi:dots-horizontal"></ha-icon>Details</button>`
              : nothing}
          </div>`
        : nothing}
      ${missing.length ? html`<div class="missing">Not in Home Assistant: ${missing.join(', ')}</div>` : nothing}
    </ha-card>`;
  }

  /**
   * Floors, each with a soft shadow along its walls fading inward over about 30 cm: strokes of the
   * room's outline clipped to the room, the wider ones fainter; below the data underlay.
   */
  private floor(plan: Plan, width: number, height: number) {
    return html`<svg class="floor" viewBox="0 0 ${width} ${height}" width=${width} height=${height}>
      ${(plan.outdoor ?? []).map((o) => svg`<polygon class="outdoor" points=${points(o.polygon)}></polygon>`)}
      ${plan.rooms.map((r) => svg`<polygon class="room" data-room=${r.id} points=${points(r.polygon)}></polygon>`)}
    </svg>`;
  }

  /**
   * Floor shadow along each room's walls, fading inward over about 30 cm: strokes of falling width
   * clipped to the room, drawn once per plan and theme into a bitmap, since vector strokes would be
   * rasterised again on every repaint of the plan. [impl->dsn~appealing-look~2]
   */
  private drawShade(): void {
    const canvas = this.renderRoot.querySelector<HTMLCanvasElement>('canvas.shade');
    const ctx = canvas?.getContext('2d');
    const plan = this.config?.plan;
    if (!canvas || !ctx || !plan) return;
    const style = getComputedStyle(canvas);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(1 / SHADE_CM_PER_PX, 0, 0, 1 / SHADE_CM_PER_PX, 0, 0);
    ctx.strokeStyle = rgbOf(style.color);
    ctx.globalAlpha = Number(style.getPropertyValue('--shade-opacity')) || 0;
    for (const r of plan.rooms) {
      const path = new Path2D();
      r.polygon.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
      path.closePath();
      ctx.save();
      ctx.clip(path);
      for (const w of FLOOR_SHADE) {
        ctx.lineWidth = w;
        ctx.stroke(path);
      }
      ctx.restore();
    }
  }

  /**
   * Walls as strokes, outer walls thicker than inner ones, joined by square caps; openings cut gaps
   * through a mask. [impl->dsn~appealing-look~2]
   */
  private walls(plan: Plan, l: Layout) {
    // Openings are cut out of the wall lines themselves: an SVG mask costs WebKit an offscreen
    // buffer on every rasterisation, which made pinching stutter in Safari.
    return svg`<defs>
        ${plan.rooms.map((r) => svg`<clipPath id="room-${r.id}"><polygon points=${points(r.polygon)}></polygon></clipPath>`)}
      </defs>
      <g class="walls">
        ${wallLines(plan).map(
          (w) => svg`<line class=${w.outer ? 'outer' : 'inner'} x1=${w.from[0]} y1=${w.from[1]} x2=${w.to[0]} y2=${w.to[1]}></line>`,
        )}
      </g>`;
  }

  /**
   * Door: leaf and swing arc, leaf in the wall while closed. Window: double line, a sash while open.
   * Contact states show only in views that use them.
   */
  private opening(o: PlacedOpening, contacts: boolean, s: EntityState | undefined, coded: boolean) {
    const w = o.opening.width;
    const state = !contacts || !o.opening.contact || !s || UNAVAILABLE.has(s.state) ? 'unknown' : s.state === 'on' ? 'open' : 'closed';
    // Every opening in its state colour in the views that show states. [impl->dsn~view-contents~3]
    const kind = `${o.opening.kind} ${state}${coded ? ' coded' : ''}`;
    const shut = add(o.hinge, o.along, w);
    if (o.opening.kind === 'door') {
      const swung = add(o.hinge, o.into, w);
      const sweep = o.along[0] * o.into[1] - o.along[1] * o.into[0] > 0 ? 1 : 0;
      const leaf = state === 'closed' ? shut : swung;
      return svg`<g class="${kind}">
        <path class="swing" d="M ${shut.join(' ')} A ${w} ${w} 0 0 ${sweep} ${swung.join(' ')}"></path>
        <line class="leaf" x1=${o.hinge[0]} y1=${o.hinge[1]} x2=${leaf[0]} y2=${leaf[1]}></line>
      </g>`;
    }
    const k = WALL / 4;
    const sash = add(o.hinge, [o.along[0] * 0.87 + o.into[0] * 0.5, o.along[1] * 0.87 + o.into[1] * 0.5], w / 2);
    return svg`<g class="${kind}">
      ${[k, -k].map((d) => {
        const a = add(o.hinge, o.into, d);
        const b = add(shut, o.into, d);
        return svg`<line x1=${a[0]} y1=${a[1]} x2=${b[0]} y2=${b[1]}></line>`;
      })}
      ${state === 'open' ? svg`<line class="sash" x1=${o.hinge[0]} y1=${o.hinge[1]} x2=${sash[0]} y2=${sash[1]}></line>` : nothing}
    </g>`;
  }

  /**
   * Radiator: its rectangle in the walls' colour with thin fins across it, outlined in the warm end
   * of the heat scale while its thermostat is on, filled while it heats; its depth is recomputed at
   * rest, where the zoom is known (declutter). [impl->dsn~heaters-on-walls~3]
   */
  private heater(rect: readonly Point[], state: HeaterState, index: number) {
    const pts = rect.map((p) => p.join(',')).join(' ');
    const fins = heaterFins(rect).map(([a, b]) => `M${a.join(',')}L${b.join(',')}`).join('');
    const warm = HEAT_STOPS[HEAT_STOPS.length - 1]![1].join(',');
    return svg`<g class="heater ${state}" data-heater=${index} style="--heater-warm:rgb(${warm})">
      <polygon points=${pts}></polygon><path d=${fins}></path>
    </g>`;
  }

  /** Glowing frame along the walls, unfilled, while someone is in the room. [impl->dsn~presence-frame~2] */
  private presence(room: string, polygon: readonly Point[], on: boolean) {
    const pts = points(polygon);
    return svg`<g class="presence ${on ? 'on' : ''}" clip-path="url(#room-${room})">
      <polygon class="glow" points=${pts}></polygon>
      <polygon class="frame" points=${pts}></polygon>
    </g>`;
  }

  /**
   * Icon, value chip or camera thumbnail; re-rendered only when one of its entities changed. A
   * heater's chip carries its heater's index and acts on the heater rather than on itself.
   * [impl->dsn~heaters-on-walls~3]
   */
  private marker(m: Marker, selected: boolean) {
    const states = m.entities.map((e) => this.hass?.states[e]);
    const tick = m.type === 'camera' ? this._tick : 0;
    return guard([m, tick, selected, ...states], () => {
      const s = states[0];
      // A scene never activated reports "unknown"; only "unavailable" dims it.
      const unavailable = !s || (m.kind === 'scene' ? s.state === 'unavailable' : UNAVAILABLE.has(s.state));
      const on = !unavailable && active(m.kind, s);
      const icon = ICONS[m.kind][on || (m.kind !== 'light' && m.kind !== 'plug') ? 0 : 1];
      const names = m.entities.map((e, i) => `${(states[i]?.attributes.friendly_name as string | undefined) ?? e}: ${states[i]?.state ?? 'not in Home Assistant'}`);
      const image = m.type === 'camera' && this.hass ? cameraImage(this.hass, m.entities[0]!, tick) : undefined;
      const at = `left:${m.position[0]}px;top:${m.position[1]}px`;
      const toward = m.toward ? `;--cx:${m.toward[0]};--cy:${m.toward[1]}` : '';
      return html`${m.type === 'camera' ? html`<div class="camera-anchor" style=${at}></div>` : nothing}<button
        class="device ${m.type} ${m.kind} ${on ? 'on' : ''} ${unavailable ? 'unavailable' : ''} ${selected ? 'selected' : ''}"
        data-key=${m.key}
        data-heater=${m.heater ?? nothing}
        style="${at};--dx:${offset(m)}px${toward}"
        title=${names.join('\n')}
        @click=${(e: Event) => this.keyboardSelect(e, m.heater === undefined ? { type: 'marker', key: m.key } : { type: 'heater', index: m.heater })}
      >
        ${image
          ? html`<img alt="" src=${image} />`
          : html`<ha-icon icon=${icon}></ha-icon>${m.type === 'chip' ? html`<span>${chipText(m, this.hass?.states ?? {})}</span>` : nothing}`}
      </button>`;
    });
  }

  /** The current view's legend, each sample drawn with the plan's own pieces. */
  private legendPanel(view: ViewName, coded: boolean) {
    const sample = (i: LegendItem) => {
      switch (i.type) {
        case 'icon':
          return html`<span class="device icon ${i.kind} ${i.active ? 'on' : ''} sample"><ha-icon icon=${ICONS[i.kind][i.active || (i.kind !== 'light' && i.kind !== 'plug') ? 0 : 1]}></ha-icon></span>`;
        case 'chip':
          return html`<span class="device chip ${i.kind} ${i.active ? 'on' : ''} sample"><ha-icon icon=${ICONS[i.kind][0]}></ha-icon><span>${i.text}</span></span>`;
        case 'camera':
          return html`<span class="device camera sample"><ha-icon icon=${ICONS.camera[0]}></ha-icon></span>`;
        case 'opening': {
          const o: PlacedOpening = {
            opening: { kind: i.kind, at: [50, 0], width: 100, contact: 'sample' },
            along: [1, 0], into: [0, -1], hinge: [0, 0], rooms: [], outside: false,
          };
          const s = i.state === 'unknown' ? undefined : { state: i.state === 'open' ? 'on' : 'off', attributes: {} };
          return html`<svg class="sample-svg" viewBox="-30 -110 160 130">
            <g class="walls"><line x1="-30" y1="0" x2="-6" y2="0"></line><line x1="106" y1="0" x2="130" y2="0"></line></g>
            ${this.opening(o, true, s, i.coded)}
          </svg>`;
        }
        case 'scale':
          return html`<span class="sample-scale" style="background:linear-gradient(to right, ${i.stops.map(([, c]) => `rgb(${c.join(',')})`).join(', ')})"></span>`;
        case 'glow':
          return html`<span class="sample-glow" style="background:radial-gradient(circle, ${i.colours.map((c, k) => `rgb(${c.join(',')}) ${k * 45}%`).join(', ')}, transparent 72%)"></span>`;
        case 'tint':
          return html`<span class="sample-tint" style="background:${i.colour}"></span>`;
        case 'presence':
          return html`<svg class="sample-svg" viewBox="0 0 160 100"><g class="presence on"><rect class="glow" x="0" y="0" width="160" height="100"></rect><rect class="frame" x="0" y="0" width="160" height="100"></rect></g></svg>`;
        case 'heater':
          return html`<svg class="sample-svg" viewBox="0 0 80 28"><g class="heater ${i.state}" style="--heater-warm:rgb(${HEAT_STOPS[HEAT_STOPS.length - 1]![1].join(',')})"><polygon points="6,8 74,8 74,20 6,20"></polygon><path d=${heaterFins([[6, 8], [74, 8], [74, 20], [6, 20]]).map(([a, b]) => `M${a.join(',')}L${b.join(',')}`).join('')}></path></g></svg>`;
        case 'leader':
          return html`<svg class="sample-svg" viewBox="0 0 56 28"><g class="leaders"><line x1="6" y1="22" x2="50" y2="6"></line><circle cx="6" cy="22" r="3"></circle></g></svg>`;
        case 'total':
          return html`<span class="sample-total">${i.text}</span>`;
      }
    };
    return html`<div class="legend-panel">
      ${legend(view, coded).map((i) => html`<div class="legend-row"><span class="legend-sample">${sample(i)}</span><span>${i.label}</span></div>`)}
    </div>`;
  }

  static override styles = css`
    :host {
      display: block;
    }
    /* A card never grows past the window's visible area, measured from the top bar's real bottom
       (--hp-header, a phone's safe area included). [impl->dsn~selection-action-bar~3] */
    ha-card {
      position: relative;
      display: flex;
      flex-direction: column;
      max-height: calc(var(--hp-height, calc(100dvh - var(--header-height, 56px))) - 8px);
      overflow: hidden;
    }
    ha-card.wide {
      max-height: none;
    }
    .viewport {
      position: relative;
      width: 100%;
      aspect-ratio: 4 / 3;
      flex: 0 1 auto;
      min-height: 0;
      overflow: hidden;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
    }
    :host([is-panel]) ha-card {
      border-radius: 0;
      border: none;
      height: var(--hp-height, calc(100dvh - var(--header-height, 56px)));
      max-height: none;
    }
    :host([is-panel]) .viewport {
      aspect-ratio: auto;
      flex: 1 1 auto;
    }
    .action-bar {
      flex: none;
    }
    .world {
      position: absolute;
      left: 0;
      top: 0;
      transform-origin: 0 0;
    }
    .world > svg,
    .world > canvas,
    .labels,
    .devices {
      position: absolute;
      left: 0;
      top: 0;
    }
    svg {
      overflow: visible;
    }
    .floor .room {
      fill: var(--secondary-background-color, #eef0f2);
    }
    .floor .outdoor {
      fill: none;
      stroke: var(--divider-color, #c4c7cc);
      stroke-width: 3;
      stroke-dasharray: 10 8;
    }
    .underlay,
    .structure {
      pointer-events: none;
    }
    /* Leaders from moved markers to their devices, in screen space over the plan. */
    .leaders {
      position: absolute;
      left: 0;
      top: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      will-change: opacity;
    }
    .leaders line {
      stroke: var(--divider-color, #c4c7cc);
      stroke-width: 1;
    }
    .leaders circle {
      fill: var(--divider-color, #c4c7cc);
    }
    /* Opacity on the group, so overlapping caps at joins do not darken. */
    .walls {
      opacity: 0.8;
    }
    .walls line {
      fill: none;
      stroke: var(--primary-text-color, #212121);
      stroke-width: ${WALL};
      stroke-linecap: butt;
    }
    .walls line.outer {
      stroke-width: ${OUTER_WALL};
    }
    /* Radiators in the walls' colour; on but not heating outlined, heating filled, in the warm end
       of the heat scale. */
    .heater polygon {
      fill: none;
      stroke-width: 1.5;
      opacity: 0.8;
    }
    .heater path {
      fill: none;
      stroke-width: 1;
      opacity: 0.8;
    }
    .heater.off polygon,
    .heater.off path {
      stroke: var(--primary-text-color, #212121);
    }
    .heater.warm polygon,
    .heater.warm path {
      stroke: var(--heater-warm);
    }
    .heater.heating polygon {
      fill: var(--heater-warm);
      stroke: var(--heater-warm);
    }
    .heater.heating path {
      stroke: var(--heater-warm);
    }
    /* The drawn shape takes taps by its fill too, so every point between the outline and the fins
       selects the heater even before the hit polygon is sized at rest.
       [impl->dsn~heaters-on-walls~3] */
    .structure .heater polygon {
      pointer-events: fill;
    }
    /* Hit area of a heater: its fill takes the taps, transparent so it is never painted; sized at
       rest in screen px by heaterHit. [impl->dsn~heaters-on-walls~3] */
    .hits .heater-hit {
      fill: rgba(0, 0, 0, 0);
      pointer-events: fill;
      cursor: pointer;
    }
    .hits polygon.mark {
      fill: none;
      stroke: var(--primary-color, #03a9f4);
      stroke-width: 3;
      vector-effect: non-scaling-stroke;
    }
    /* Colour and opacity of each floor shadow stroke, read when the bitmap is drawn. */
    canvas.shade {
      color: color-mix(in srgb, var(--secondary-background-color, #eef0f2), #000 55%);
      --shade-opacity: 0.035;
    }
    /* A dark floor needs a darker, denser shade to show: 5 cm inside a wall at least 1.10 times
       the luminance contrast of the room's centre, as in the light theme. */
    :host([dark]) canvas.shade {
      color: #000;
      --shade-opacity: 0.06;
    }
    /* The canvas not shown is hidden, so WebKit does not paint it with the plan. State changes
       switch at once, without a transition. [impl->dsn~appealing-look~2] */
    .underlay {
      visibility: hidden;
    }
    .underlay.front {
      visibility: visible;
    }
    .door .swing {
      fill: none;
      stroke: var(--secondary-text-color, #727272);
      stroke-width: 1.5;
      stroke-dasharray: 6 5;
    }
    .door .leaf,
    .window line {
      stroke: var(--secondary-text-color, #727272);
      stroke-width: 3;
      stroke-linecap: round;
    }
    .door.closed .swing {
      stroke-opacity: 0.35;
    }
    .door.open .leaf,
    .door.open .swing,
    .window.open line {
      stroke: var(--error-color, #db4437);
    }
    .door.open .leaf,
    .window.open line {
      stroke-width: 5;
    }
    .coded.closed .leaf,
    .coded.closed .swing,
    .window.coded.closed line {
      stroke: var(--success-color, #43a047);
      stroke-width: 5;
    }
    .coded.unknown .leaf,
    .coded.unknown .swing,
    .window.coded.unknown line {
      stroke: var(--disabled-color, #bdbdbd);
    }
    .presence {
      opacity: 0;
    }
    .presence.on {
      opacity: 1;
    }
    .presence .glow,
    .presence .frame {
      fill: none;
      stroke: var(--accent-color, #ff9800);
    }
    .presence .glow {
      stroke-width: 44;
      stroke-opacity: 0.25;
    }
    .presence .frame {
      stroke-width: 22;
      stroke-opacity: 0.7;
    }
    .labels,
    .devices {
      width: 0;
      height: 0;
    }
    .label,
    .device {
      position: absolute;
      transform-origin: 0 0;
    }
    .label {
      transform: rotate(calc(-1 * var(--turn, 0deg))) scale(var(--inv-zoom, 1)) translate(-50%, calc(-50% - var(--label-lift, 30px))); /* LABEL_LIFT */
      display: flex;
      flex-direction: column;
      align-items: center;
      white-space: nowrap;
      line-height: 1.15;
      font: 600 13px var(--ha-font-family-body, system-ui, sans-serif);
      color: var(--secondary-text-color, #727272);
      pointer-events: none;
    }
    .label .name {
      white-space: pre;
      text-align: center;
    }
    .label.outdoor {
      font-weight: 500;
      font-style: italic;
    }
    .label .total {
      font-size: 12px;
      color: var(--primary-text-color, #212121);
    }
    .device {
      transform: rotate(calc(-1 * var(--turn, 0deg))) scale(var(--inv-zoom, 1)) translate(calc(var(--dx, 0px) + var(--nx, 0px)), var(--ny, 0px))
        translate(-50%, -50%);
      width: 32px;
      height: 32px;
      margin: 0;
      padding: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      border-radius: 16px;
      border: 1px solid var(--divider-color, #c4c7cc);
      background: var(--card-background-color, #fff);
      color: var(--state-icon-color, var(--secondary-text-color, #727272));
      cursor: pointer;
      --mdc-icon-size: 20px;
    }
    .device.chip {
      width: auto;
      height: 28px;
      padding: 0 10px 0 6px;
      white-space: nowrap;
      font: 600 12px var(--ha-font-family-body, system-ui, sans-serif);
      color: var(--primary-text-color, #212121);
      --mdc-icon-size: 16px;
    }
    .device.chip ha-icon {
      color: var(--state-icon-color, var(--secondary-text-color, #727272));
    }
    /* Thumbnail beside its anchor: the plan-axis diagonal (--cx, --cy) turned with the view. */
    .device.camera {
      width: 96px;
      height: 54px;
      border-radius: 6px;
      overflow: hidden;
      --mdc-icon-size: 24px;
      transform: rotate(calc(-1 * var(--turn, 0deg))) scale(var(--inv-zoom, 1))
        translate(
          calc((var(--cx, 1) * cos(var(--turn, 0deg)) - var(--cy, 1) * sin(var(--turn, 0deg))) * 52px + var(--nx, 0px)),
          calc((var(--cx, 1) * sin(var(--turn, 0deg)) + var(--cy, 1) * cos(var(--turn, 0deg))) * 31px + var(--ny, 0px))
        )
        translate(-50%, -50%);
    }
    .camera-anchor {
      position: absolute;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--primary-color, #03a9f4);
      border: 2px solid var(--card-background-color, #fff);
      transform-origin: 0 0;
      transform: rotate(calc(-1 * var(--turn, 0deg))) scale(var(--inv-zoom, 1)) translate(-50%, -50%);
      pointer-events: none;
    }
    .device.camera img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .device.on {
      color: var(--state-active-color, #ffc107);
      border-color: currentColor;
    }
    .device.chip.on {
      border-color: var(--state-active-color, #ffc107);
    }
    .device.chip.on ha-icon {
      color: var(--state-active-color, #ffc107);
    }
    .device.light.on {
      color: var(--state-light-active-color, #ffb300);
      background: color-mix(in srgb, var(--state-light-active-color, #ffb300) 22%, var(--card-background-color, #fff));
    }
    .device.climate.on,
    .device.climate.on ha-icon {
      color: var(--state-climate-heat-color, #ff8100);
      border-color: var(--state-climate-heat-color, #ff8100);
    }
    /* Chip text stays in the theme's text colour in every state; the state shows in icon and border. */
    .device.chip span {
      color: var(--primary-text-color, #212121);
    }
    .device.unavailable {
      opacity: 0.45;
      border-style: dashed;
    }
    /* The tabs and the info button share the top row: the tab strip stops before the button, and
       on a narrow card only the selected tab carries its name. [impl->dsn~legend-info-button~2] */
    .tabs {
      position: absolute;
      top: 8px;
      left: 8px;
      max-width: calc(100% - 64px);
      display: flex;
      gap: 4px;
      padding: 4px;
      border-radius: 12px;
      background: var(--card-background-color, #fff);
      border: 1px solid var(--divider-color, #c4c7cc);
      overflow: hidden;
    }
    .tab {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 10px;
      border: none;
      border-radius: 8px;
      background: none;
      color: var(--secondary-text-color, #727272);
      font: 500 13px var(--ha-font-family-body, system-ui, sans-serif);
      cursor: pointer;
      white-space: nowrap;
      flex: none;
      --mdc-icon-size: 18px;
    }
    .tabs.compact .tab {
      padding: 6px 8px;
    }
    .tab.active {
      background: color-mix(in srgb, var(--primary-color, #03a9f4) 18%, transparent);
      color: var(--primary-color, #03a9f4);
    }
    .legend {
      position: absolute;
      left: 12px;
      bottom: 12px;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 10px;
      border-radius: 10px;
      background: var(--card-background-color, #fff);
      border: 1px solid var(--divider-color, #c4c7cc);
      font: 600 12px var(--ha-font-family-body, system-ui, sans-serif);
      color: var(--primary-text-color, #212121);
    }
    .legend .scale {
      width: 120px;
      height: 10px;
      border-radius: 5px;
      background: linear-gradient(to right, rgb(33, 102, 255), rgb(30, 190, 90), rgb(230, 40, 40));
    }
    .device.selected {
      box-shadow: 0 0 0 3px var(--primary-color, #03a9f4);
    }
    .hits {
      position: absolute;
      left: 0;
      top: 0;
      pointer-events: none;
    }
    /* A wide stroke along each opening takes its taps; hidden, so it is never painted, while
       pointer-events: stroke still hits it. */
    .hits .hit {
      visibility: hidden;
      stroke: #000;
      stroke-width: 60;
      pointer-events: stroke;
      cursor: pointer;
    }
    .hits .mark {
      stroke: var(--primary-color, #03a9f4);
      stroke-width: 18;
      stroke-linecap: round;
      stroke-opacity: 0.55;
    }
    .info {
      position: absolute;
      top: 8px;
      right: 8px;
      width: 40px;
      height: 40px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 12px;
      border: 1px solid var(--divider-color, #c4c7cc);
      background: var(--card-background-color, #fff);
      color: var(--secondary-text-color, #727272);
      cursor: pointer;
    }
    .info.open {
      color: var(--primary-color, #03a9f4);
    }
    .legend-panel {
      position: absolute;
      top: 54px;
      right: 8px;
      width: min(320px, calc(100% - 16px));
      max-height: calc(100% - 70px);
      overflow: auto;
      padding: 8px 10px;
      border-radius: 12px;
      border: 1px solid var(--divider-color, #c4c7cc);
      background: var(--card-background-color, #fff);
      color: var(--primary-text-color, #212121);
      font: 13px var(--ha-font-family-body, system-ui, sans-serif);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
    }
    .legend-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 4px 0;
    }
    .legend-sample {
      flex: 0 0 auto;
      width: 104px;
      min-height: 32px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .legend-panel .device.sample {
      position: static;
      transform: none;
      cursor: default;
    }
    .legend-panel .device.camera.sample {
      width: 72px;
      height: 40px;
    }
    .sample-svg {
      width: 72px;
      height: 40px;
      overflow: visible;
    }
    .sample-scale {
      width: 96px;
      height: 10px;
      border-radius: 5px;
    }
    .sample-glow {
      width: 40px;
      height: 40px;
      border-radius: 50%;
    }
    .sample-tint {
      width: 56px;
      height: 28px;
      border-radius: 4px;
    }
    .sample-total {
      font-weight: 600;
      font-size: 12px;
    }
    /* The bar's row lies below the plan at all times (BAR_ROW px with its margins), so the plan
       never refits when a selection starts or ends. [impl->dsn~selection-action-bar~3] */
    .action-bar {
      box-sizing: border-box;
      height: ${BAR_ROW - 16}px;
      margin: 8px;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 12px;
      border: 1px solid var(--divider-color, #c4c7cc);
      background: var(--card-background-color, #fff);
      color: var(--primary-text-color, #212121);
      font: 14px var(--ha-font-family-body, system-ui, sans-serif);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
    }
    .action-bar .what {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .action-bar .name {
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .action-bar .state {
      color: var(--secondary-text-color, #727272);
      font-size: 13px;
    }
    .action-bar button {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 12px;
      border-radius: 10px;
      border: 1px solid var(--divider-color, #c4c7cc);
      background: none;
      color: var(--primary-color, #03a9f4);
      font: 500 13px var(--ha-font-family-body, system-ui, sans-serif);
      cursor: pointer;
      --mdc-icon-size: 18px;
    }
    ha-card:not(.wide) .legend {
      bottom: ${BAR_ROW + 12}px;
    }
    ha-card:not(.wide) .missing {
      bottom: ${BAR_ROW + 8}px;
    }
    ha-card:not(.wide) .legend-panel {
      max-height: calc(100% - 70px - ${BAR_ROW}px);
    }
    ha-card.wide .legend-panel {
      right: ${INSPECTOR_WIDTH + 8}px;
    }
    ha-card.wide .viewport {
      width: calc(100% - ${INSPECTOR_WIDTH}px);
    }
    ha-card.wide .info {
      right: ${INSPECTOR_WIDTH + 8}px;
    }
    ha-card.wide .missing {
      right: ${INSPECTOR_WIDTH + 8}px;
    }
    .inspector {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      width: ${INSPECTOR_WIDTH}px;
      box-sizing: border-box;
      overflow-y: auto;
      padding: 12px;
      border-left: 1px solid var(--divider-color, #c4c7cc);
      background: var(--card-background-color, #fff);
      color: var(--primary-text-color, #212121);
      font: 14px var(--ha-font-family-body, system-ui, sans-serif);
    }
    .inspector.empty {
      display: flex;
      align-items: center;
      justify-content: center;
      text-align: center;
      color: var(--secondary-text-color, #727272);
    }
    .inspector .head {
      display: flex;
      flex-direction: column;
      margin-bottom: 8px;
    }
    .inspector .name {
      font-weight: 600;
      font-size: 16px;
    }
    .inspector .state {
      color: var(--secondary-text-color, #727272);
    }
    .inspector dl {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 4px 12px;
      margin: 0 0 12px;
    }
    .inspector dt {
      color: var(--secondary-text-color, #727272);
    }
    .inspector dd {
      margin: 0;
      text-align: right;
    }
    .inspector .live {
      width: 100%;
      border-radius: 8px;
      margin-bottom: 12px;
    }
    .inspector .history svg {
      width: 100%;
      height: 70px;
      border-bottom: 1px solid var(--divider-color, #c4c7cc);
    }
    .inspector .history polyline {
      fill: none;
      stroke: var(--primary-color, #03a9f4);
      stroke-width: 2;
      vector-effect: non-scaling-stroke;
    }
    .inspector .axis {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      color: var(--secondary-text-color, #727272);
      margin-bottom: 12px;
    }
    .inspector .control {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
    }
    .inspector .control input[type='range'] {
      flex: 1;
    }
    .inspector .target {
      flex: 1;
      text-align: center;
    }
    .inspector button {
      padding: 8px 12px;
      border-radius: 10px;
      border: 1px solid var(--divider-color, #c4c7cc);
      background: none;
      color: var(--primary-color, #03a9f4);
      font: 500 13px var(--ha-font-family-body, system-ui, sans-serif);
      cursor: pointer;
    }
    .inspector .buttons {
      display: flex;
      gap: 8px;
    }
    /* Ring that fills around a marker during a hold; an animation of the stroke, not a transition. */
    .device .ring {
      position: absolute;
      left: -4px;
      top: -4px;
      pointer-events: none;
      overflow: visible;
    }
    .device.camera .ring {
      left: 0;
      top: 0;
    }
    .ring rect {
      fill: none;
      stroke: var(--primary-color, #03a9f4);
      stroke-width: 3;
      stroke-dasharray: 100;
      stroke-dashoffset: 100;
      animation: hold-fill 350ms linear forwards;
    }
    @keyframes hold-fill {
      to {
        stroke-dashoffset: 0;
      }
    }
    .empty-plan {
      padding: 24px 16px;
      text-align: center;
      color: var(--secondary-text-color, #727272);
    }
    .missing {
      position: absolute;
      left: 8px;
      right: 8px;
      bottom: 8px;
      padding: 6px 10px;
      border-radius: 8px;
      background: var(--card-background-color, #fff);
      color: var(--error-color, #db4437);
      font-size: 12px;
    }
  `;
}

if (!customElements.get('home-plan-card')) {
  customElements.define('home-plan-card', HomePlanCard);
  const w = window as unknown as { customCards?: unknown[] };
  (w.customCards ??= []).push({
    type: 'home-plan-card',
    name: 'Home Plan Card',
    description: 'Floor plan of the home with one view per topic.',
  });
}

const preventDefault = (e: Event) => e.preventDefault();
