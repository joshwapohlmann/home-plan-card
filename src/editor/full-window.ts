/**
 * Full-window drawing view over Home Assistant's card editor dialog. The view is a popover in the
 * browser's top layer: it covers the whole viewport above the modal dialog and, being a
 * descendant of the dialog, stays interactive; a fixed element inside the dialog is placed and
 * clipped by the dialog's panel instead, and one appended to the page lies under the modal
 * dialog and gets no input. [impl->dsn~editor-visual-editor~1]
 *
 * Drawing: a toolbar of tools, the plan drawn in screen space over the viewer's own pan, pinch and
 * rotate (ViewController) with a 1 m grid, a scale bar and lengths in metres, and a side panel
 * for the selection, the entity picker and the plan's problems. A pointer a tool claims never
 * reaches the ViewController; a second finger hands the first one over to it, so two fingers
 * always pinch. Every change goes through History and out as `plan-change` (detail: the plan);
 * Done sends `done`. [impl->dsn~editor-drawing~2] [impl->dsn~editor-entity-picker~2]
 * A backdrop picture lies between grid and plan, placed in Picture mode; the Scale tool sets the
 * length of a line drawn on it. [impl->dsn~editor-backdrop~1] [impl->dsn~editor-scale~1]
 * Heaters stand on a room's edge: placed by a tap inside the room, slid along the edge, sized by
 * their end handles, bound to a climate entity in the panel. [impl->dsn~heaters-on-walls~3]
 */
import { LitElement, css, html, nothing, svg, type PropertyValues } from 'lit';
import type { HomeAssistant } from '../ha.ts';
import { distance, edges, type Point, type Segment } from '../geometry.ts';
import { centroid, heaterFins } from '../layout.ts';
import { DEVICE_KINDS, planWalls, type Backdrop, type DeviceKind, type OpeningKind, type Plan } from '../plan.ts';
import { ICONS } from '../symbols.ts';
import { apply, compose, scaleOf, IDENTITY, type Matrix } from '../transform.ts';
import { initialPlacement, loadPicture, pictureCorners, pictureKey, pictureMatrix, savePicture, deletePicture, scaleByLine, transformAbout, type Size } from './backdrop.ts';
import { ViewController } from '../view.ts';
import {
  History,
  addSpace,
  deleteHeater,
  deleteOpening,
  deleteSpace,
  insertVertex,
  moveDevice,
  moveHeater,
  moveOpening,
  placeDevice,
  problems,
  removeDevice,
  removeVertex,
  resizeHeater,
  resizeOpening,
  setBackdrop,
  setContact,
  setHeaterEntity,
  setHeaterLabel,
  setSwing,
  updateSpace,
  type SpaceKind,
} from './model.ts';
import { contactItems, entityItems, groupItems, unplacedCount, unplacedTotal, type EntityItem, type Registries } from './picker.ts';
import { snapPoint, type Snap } from './snap.ts';
import {
  HANDLE_PX,
  MIN_CM,
  SNAP_PX,
  deviceAt,
  dragEdge,
  dragHeaterEnd,
  dragVertex,
  clampHeaterLabel,
  draftSnap,
  draftTap,
  editorBounds,
  gridLines,
  heaterAt,
  heaterBody,
  heaterLabelAnchor,
  heaterSegment,
  metres,
  openingAt,
  openingSegment,
  placeHeater,
  placeOpening,
  rectangle,
  roomsBeside,
  scaleBar,
  setEdgeLength,
  sharedEdges,
  shiftToOrigin,
  spaceAt,
  visibleBounds,
} from './tools.ts';

/** Card configuration as the editor holds it; the plan may be invalid while it is drawn. */
export interface EditorConfig {
  type?: string;
  plan: Plan;
  [key: string]: unknown;
}

export type Tool = 'select' | 'room' | 'outdoor' | 'door' | 'window' | 'heater' | 'devices' | 'picture' | 'scale';
type Selection =
  | { type: 'space'; id: string; vertex?: number; edge?: number }
  | { type: 'opening'; index: number }
  | { type: 'heater'; index: number }
  | { type: 'device'; entity: string };
/** Screen size of a heater's chip handle, in px: the 44 px a finger needs. */
const CHIP_PX = 44;

type Action = 'draw' | 'opening' | 'vertex' | 'edge' | 'slide' | 'heater-end' | 'heater-slide' | 'heater-label' | 'device' | 'new-device' | 'place' | 'picture' | 'scale';

interface Claim {
  id: number;
  pointerType: string;
  action: Action;
  index: number;
  /** Heater end dragged: 0 its start, 1 its end. */
  end?: 0 | 1;
  entity?: string;
  kind?: DeviceKind;
  down: Point;
  last: Point;
  start: Point;
  moved: boolean;
  base: Plan;
}

const TOOLS: { tool: Tool; label: string; hint: string }[] = [
  { tool: 'select', label: 'Select', hint: 'Tap a room, an edge, an opening, a heater or a device; drag its handles.' },
  { tool: 'room', label: 'Room', hint: 'Drag a rectangle, or tap corner by corner and tap the first corner to close.' },
  { tool: 'outdoor', label: 'Outdoor', hint: 'Drag a rectangle, or tap corner by corner and tap the first corner to close.' },
  { tool: 'door', label: 'Door', hint: 'Tap a wall, or drag along it to set the width.' },
  { tool: 'window', label: 'Window', hint: 'Tap a wall, or drag along it to set the width.' },
  { tool: 'heater', label: 'Heater', hint: "Tap inside a room next to its wall; drag a heater to slide it, its ends to size it." },
  { tool: 'devices', label: 'Devices', hint: 'Drag an entity onto the plan, or tap it and then the spot.' },
  { tool: 'picture', label: 'Picture', hint: 'Drag the picture to move it; turn, size and fade it in the panel.' },
  { tool: 'scale', label: 'Scale', hint: 'Tap the two ends of a known length, then type the length.' },
];
/** Movement in px below which a pointer still taps. */
const TAP_SLOP = 6;
/** Distance in px of a length label from its edge. */
const LABEL_PX = 14;

const pts = (ps: readonly Point[]) => ps.map((p) => `${p[0]},${p[1]}`).join(' ');
const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const isText = (e: Event) => ['INPUT', 'SELECT', 'TEXTAREA'].includes((e.composedPath()[0] as Element)?.tagName ?? '');
const kindsFor = (entity: string) => (Object.keys(DEVICE_KINDS) as DeviceKind[]).filter((k) => (DEVICE_KINDS[k] as readonly string[]).includes(entity.split('.')[0]!));

export class HomePlanFullWindow extends LitElement {
  static override properties = {
    config: { attribute: false },
    hass: { attribute: false },
    openTool: { attribute: false },
    _tool: { state: true },
    _angle: { state: true },
    _selection: { state: true },
    _message: { state: true },
    _draft: { state: true },
    _tick: { state: true },
    _pending: { state: true },
    _filter: { state: true },
    _picture: { state: true },
    _locked: { state: true },
    _line: { state: true },
  };

  declare config?: EditorConfig;
  declare hass?: HomeAssistant;
  /** Tool chosen when this property is set, so the dialog column can open the view at the Devices tool. */
  declare openTool?: Tool;
  declare _tool: Tool;
  declare _angle: boolean;
  declare _selection?: Selection;
  declare _message: string;
  declare _draft: Point[];
  declare _tick: number;
  /** Entity tapped in the list, placed by the next tap on the plan. */
  declare _pending?: EntityItem;
  declare _filter: { text: string; kind?: DeviceKind };
  /** The backdrop picture loaded in this browser: object URL and pixel size. */
  declare _picture?: { url: string; size: Size; name: string };
  declare _locked: boolean;
  /** Ends of the Scale tool's line, plan cm. */
  declare _line: Point[];

  private history?: History;
  /** Plan shown while a drag is under way, committed on release. */
  private preview?: Plan;
  private rect?: Point[];
  private cursor?: Snap;
  /** Client position of an entity dragged from the list. */
  private ghost?: { at: Point; kind: DeviceKind };
  private highlight: { points: Point[]; segments: Segment[] } = { points: [], segments: [] };
  private controller?: ViewController;
  private resizer?: ResizeObserver;
  private size = { width: 0, height: 0 };
  private matrix: Matrix = IDENTITY;
  private claim?: Claim;
  /** Pointers the ViewController has; one released without moving and alone is a tap. */
  private free = new Map<number, { down: Point; moved: boolean; multi: boolean }>();
  private forwarding = false;
  /** Area of the room selected last: its group leads the entity list. */
  private roomArea?: string;

  constructor() {
    super();
    this._tool = 'select';
    this._angle = true;
    this._message = '';
    this._draft = [];
    this._tick = 0;
    this._filter = { text: '' };
    this._locked = false;
    this._line = [];
  }

  get plan(): Plan {
    return this.preview ?? this.history?.plan ?? { rooms: [] };
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute('popover', 'manual');
    // Focus inside the view, so its keys (undo, redo, Backspace, Escape) reach it and not the dialog.
    this.setAttribute('tabindex', '-1');
    // Two fingers on the view never zoom the page (Safari's gesture events, multi-touch moves).
    this.addEventListener('gesturestart', prevent);
    this.addEventListener('gesturechange', prevent);
    this.addEventListener('touchmove', this.onTouchMove, { passive: false });
    this.addEventListener('keydown', this.onKey);
    window.addEventListener('pointermove', this.onFreeMove);
    window.addEventListener('pointerup', this.onFreeUp);
    window.addEventListener('pointercancel', this.onFreeUp);
  }

  override disconnectedCallback(): void {
    this.removeEventListener('gesturestart', prevent);
    this.removeEventListener('gesturechange', prevent);
    this.removeEventListener('touchmove', this.onTouchMove);
    this.removeEventListener('keydown', this.onKey);
    window.removeEventListener('pointermove', this.onFreeMove);
    window.removeEventListener('pointerup', this.onFreeUp);
    window.removeEventListener('pointercancel', this.onFreeUp);
    this.release();
    this.controller?.destroy();
    this.controller = undefined;
    this.resizer?.disconnect();
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('openTool') && this.openTool) this.setTool(this.openTool);
    // A plan coming back from Home Assistant as sent keeps the history; any other starts a new one.
    const plan = this.config?.plan;
    if (changed.has('config') && plan && plan !== this.history?.plan && JSON.stringify(plan) !== JSON.stringify(this.history?.plan)) {
      this.history = new History(plan);
      this._selection = undefined;
    }
  }

  protected override firstUpdated(): void {
    if (!this.matches(':popover-open')) this.showPopover();
    this.focus({ preventScroll: true });
    const viewport = this.renderRoot.querySelector<HTMLElement>('.viewport')!;
    const world = this.renderRoot.querySelector<HTMLElement>('.world')!;
    // The extent is fixed while the view is open, so drawing never refits the view.
    this.controller = new ViewController(viewport, world, editorBounds(this.plan));
    this.controller.onChange = this.controller.onSettle = () => {
      this.matrix = this.controller!.matrix();
      this._tick++;
    };
    this.resizer = new ResizeObserver(([entry]) => {
      this.size = { width: entry!.contentRect.width, height: entry!.contentRect.height };
      this.controller?.resize(this.size);
    });
    this.resizer.observe(viewport);
    void loadPicture(pictureKey()).then((p) => {
      if (p && !this._picture) this._picture = { url: URL.createObjectURL(p.blob), size: { width: p.width, height: p.height }, name: p.name };
    });
  }

  protected override updated(): void {
    // A focused panel button removed by its own change (Delete) drops focus to the page; the view takes it back, so undo keys still reach it.
    if (this.matches(':popover-open') && (!document.activeElement || document.activeElement === document.body)) this.focus({ preventScroll: true });
  }

  // ---- coordinates

  private get cmPerPx(): number {
    return 1 / (scaleOf(this.matrix) || 1);
  }

  private get reach(): number {
    return (HANDLE_PX / 2) * this.cmPerPx;
  }

  private planAt(clientX: number, clientY: number): Point {
    return this.controller?.planPoint(clientX, clientY) ?? [clientX, clientY];
  }

  private screen = (p: Point): Point => apply(this.matrix, p);

  private overPlan(client: Point): boolean {
    const r = this.renderRoot.querySelector('.viewport')!.getBoundingClientRect();
    return client[0] >= r.left && client[0] <= r.right && client[1] >= r.top && client[1] <= r.bottom;
  }

  // ---- changes

  private commit(next: Plan): void {
    this.history?.apply(next);
    this.emit();
  }

  private emit(): void {
    if (!this.history) return;
    const plan = this.history.plan;
    const s = this._selection;
    if (s?.type === 'space') {
      const space = [...plan.rooms, ...(plan.outdoor ?? [])].find((x) => x.id === s.id);
      if (!space) this._selection = undefined;
      else if ((s.edge ?? -1) >= space.polygon.length || (s.vertex ?? -1) >= space.polygon.length) this._selection = { type: 'space', id: s.id };
    }
    if (s?.type === 'opening' && !plan.openings?.[s.index]) this._selection = undefined;
    if (s?.type === 'heater' && !plan.heaters?.[s.index]) this._selection = undefined;
    if (s?.type === 'device' && !plan.devices?.some((d) => d.entity === s.entity)) this._selection = undefined;
    this.dispatchEvent(new CustomEvent('plan-change', { detail: plan }));
    this.requestUpdate();
  }

  undo(): void {
    this.history?.undo();
    this.emit();
  }

  redo(): void {
    this.history?.redo();
    this.emit();
  }

  private setTool(tool: Tool): void {
    this._tool = tool;
    this._draft = [];
    this.cursor = undefined;
    this._message = '';
    if (tool !== 'devices') this._pending = undefined;
    if (tool !== 'scale') this._line = [];
    if (tool === 'picture' && !this._picture) this.renderRoot.querySelector<HTMLInputElement>('input.picture-file')?.click();
  }

  /** A chosen file becomes the backdrop: kept in this browser, placed fitted when the plan has no placement yet, else where the placement says. */
  private async loadFile(file: File | undefined): Promise<void> {
    if (!file) return;
    const size = await new Promise<Size>((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
        URL.revokeObjectURL(url);
      };
      img.onerror = () => reject(new Error('not a picture'));
      img.src = url;
    }).catch(() => undefined);
    if (!size) {
      this._message = 'That file is not a PNG, JPEG or WebP picture';
      return;
    }
    const kept = await savePicture(pictureKey(), { blob: file, name: file.name, ...size });
    if (this._picture) URL.revokeObjectURL(this._picture.url);
    this._picture = { url: URL.createObjectURL(file), size, name: file.name };
    this._message = kept ? '' : 'This browser keeps no pictures; it lasts until the page closes';
    if (!this.plan.backdrop) this.commit(setBackdrop(this.plan, initialPlacement(size, this.controller ? this.viewExtent() : { x0: 0, y0: 0, x1: 1000, y1: 800 })));
  }

  private viewExtent() {
    const tl = this.planAt(...this.clientOf([0, 0]));
    const br = this.planAt(...this.clientOf([this.size.width, this.size.height]));
    return { x0: Math.min(tl[0], br[0]), y0: Math.min(tl[1], br[1]), x1: Math.max(tl[0], br[0]), y1: Math.max(tl[1], br[1]) };
  }

  private clientOf(local: Point): [number, number] {
    const r = this.renderRoot.querySelector('.viewport')!.getBoundingClientRect();
    return [local[0] + r.left, local[1] + r.top];
  }

  private placeBackdrop(change: (b: Backdrop) => Backdrop): void {
    const b = this.plan.backdrop;
    if (b) this.commit(setBackdrop(this.plan, change(b)));
  }

  private removePicture(): void {
    void deletePicture(pictureKey());
    if (this._picture) URL.revokeObjectURL(this._picture.url);
    this._picture = undefined;
    this.commit(setBackdrop(this.plan, undefined));
  }

  /** The Scale tool's typed length: the line gets it, and the backdrop or the whole plan with it. */
  private setLineLength(metresValue: number): void {
    const [a, b] = this._line;
    const r = a && b ? scaleByLine(this.plan, a, b, Math.round(metresValue * 1000) / 10) : undefined;
    if (!r) {
      this._message = 'Scaling needs a picture or a drawn room';
      return;
    }
    this.commit(r.plan);
    this._line = [r.a, r.b];
    this.refit();
  }

  /** Fits the view to the plan and the picture together, as after a scaling, which can move both out of view. */
  private refit(): void {
    const plan = this.plan;
    const pts = [...plan.rooms, ...(plan.outdoor ?? [])].flatMap((s) => s.polygon);
    if (plan.backdrop && this._picture) pts.push(...pictureCorners(plan.backdrop, this._picture.size));
    if (!pts.length || !this.controller) return;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    this.controller.setPlan({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    this.controller.reset();
  }

  /** Takes back the last corner of the shape being drawn. */
  private back(): void {
    this._draft = this._draft.slice(0, -1);
    this.cursor = undefined;
  }

  private select(s: Selection | undefined): void {
    this._selection = s;
    if (s?.type === 'space') {
      const room = [...this.plan.rooms, ...(this.plan.outdoor ?? [])].find((x) => x.id === s.id);
      if (room?.area) this.roomArea = room.area;
    }
  }

  // ---- pointers

  private readonly onDown = (e: PointerEvent): void => {
    if (this.forwarding || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (!this.matches(':focus-within')) this.focus({ preventScroll: true });
    if (this.claim) {
      // A second finger: the tool lets go and both fingers pinch, rotate and pan the view.
      this.handOver();
      return;
    }
    if (this.free.size > 0) {
      for (const f of this.free.values()) f.multi = true;
      this.free.set(e.pointerId, { down: [e.clientX, e.clientY], moved: false, multi: true });
      return;
    }
    const at = this.planAt(e.clientX, e.clientY);
    let action: Action | undefined;
    let index = 0;
    let entity: string | undefined;
    let end: 0 | 1 | undefined;
    const chip = this._tool === 'heater' || this._tool === 'select' ? this.heaterLabelAt([e.clientX, e.clientY]) : undefined;
    const heaterEnd = this._tool === 'heater' || this._tool === 'select' ? this.heaterEndAt([e.clientX, e.clientY]) : undefined;
    if (chip !== undefined) [action, index] = ['heater-label', chip];
    else if (heaterEnd) [action, index, end] = ['heater-end', heaterEnd[0], heaterEnd[1]];
    else if (this._tool === 'heater') {
      // On a heater: slide it (a tap selects it); elsewhere the pointer stays free, so a tap places and a drag pans.
      const hit = heaterAt(this.plan, at, this.reach);
      if (hit !== undefined) [action, index] = ['heater-slide', hit];
    } else if (this._tool === 'room' || this._tool === 'outdoor') action = 'draw';
    else if (this._tool === 'door' || this._tool === 'window') action = 'opening';
    else if (this._tool === 'devices' && this._pending) action = 'place';
    else if (this._tool === 'picture') action = this.plan.backdrop && !this._locked ? 'picture' : undefined;
    else if (this._tool === 'scale') action = 'scale';
    else {
      const handle = this._tool === 'select' ? this.handleAt([e.clientX, e.clientY]) : undefined;
      const sel = this._selection;
      if (handle) [action, index] = handle;
      else if (this._tool === 'select' && sel?.type === 'opening' && openingAt(this.plan, at, this.reach) === sel.index) [action, index] = ['slide', sel.index];
      else if (this._tool === 'select' && sel?.type === 'heater' && heaterAt(this.plan, at, this.reach) === sel.index) [action, index] = ['heater-slide', sel.index];
      else if ((entity = deviceAt(this.plan, at, this.reach))) action = 'device';
    }
    if (!action) {
      this.free.set(e.pointerId, { down: [e.clientX, e.clientY], moved: false, multi: false });
      return;
    }
    e.stopPropagation();
    e.preventDefault();
    this.startClaim(e, action, index, at, entity, undefined, end);
  };

  private startClaim(e: PointerEvent, action: Action, index: number, at: Point, entity?: string, kind?: DeviceKind, end?: 0 | 1): void {
    this._message = '';
    this.claim = { id: e.pointerId, pointerType: e.pointerType, action, index, end, entity, kind, down: [e.clientX, e.clientY], last: [e.clientX, e.clientY], start: at, moved: false, base: this.plan };
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointercancel', this.onCancel);
  }

  /** A pointer on an entity of the list: a drag onto the plan places it there, a tap picks it for the next tap on the plan. */
  private itemDown(e: PointerEvent, item: EntityItem): void {
    if (this.claim || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    this.startClaim(e, 'new-device', 0, [0, 0], item.entity, item.kind);
  }

  private readonly onMove = (e: PointerEvent): void => {
    const c = this.claim;
    if (!c || e.pointerId !== c.id) return;
    c.last = [e.clientX, e.clientY];
    if (!c.moved && distance(c.down, c.last) > TAP_SLOP) c.moved = true;
    this.track(c, this.planAt(e.clientX, e.clientY));
  };

  private readonly onUp = (e: PointerEvent): void => {
    const c = this.claim;
    if (!c || e.pointerId !== c.id) return;
    this.release();
    this.finish(c, this.planAt(e.clientX, e.clientY));
  };

  private readonly onCancel = (e: PointerEvent): void => {
    if (this.claim && e.pointerId === this.claim.id) this.release();
  };

  /** Hover with a mouse while drawing corner by corner shows where the next corner goes. */
  private readonly onHover = (e: PointerEvent): void => {
    if (this.claim || e.pointerType !== 'mouse' || !this._draft.length) return;
    this.cursor = draftSnap(this.plan, this._draft, this.planAt(e.clientX, e.clientY), SNAP_PX * this.cmPerPx, this._angle);
    this._tick++;
  };

  private release(): void {
    this.claim = undefined;
    this.preview = undefined;
    this.rect = undefined;
    this.ghost = undefined;
    this.highlight = { points: [], segments: [] };
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('pointercancel', this.onCancel);
    this._tick++;
  }

  private handOver(): void {
    const c = this.claim!;
    if (c.action === 'new-device') return;
    this.release();
    this.cursor = undefined;
    this.free.set(c.id, { down: c.down, moved: true, multi: true });
    this.forwarding = true;
    try {
      this.renderRoot.querySelector('.viewport')!.dispatchEvent(
        new PointerEvent('pointerdown', { pointerId: c.id, pointerType: c.pointerType, clientX: c.last[0], clientY: c.last[1], button: 0, isPrimary: true, bubbles: true, composed: true }),
      );
    } finally {
      this.forwarding = false;
    }
  }

  private readonly onFreeMove = (e: PointerEvent): void => {
    const f = this.free.get(e.pointerId);
    if (f && !f.moved && distance(f.down, [e.clientX, e.clientY]) > TAP_SLOP) f.moved = true;
  };

  private readonly onFreeUp = (e: PointerEvent): void => {
    const f = this.free.get(e.pointerId);
    if (!f) return;
    this.free.delete(e.pointerId);
    if (e.type === 'pointerup' && !f.moved && !f.multi) this.tap(this.planAt(e.clientX, e.clientY));
  };

  /** A tap on no handle: with the Heater tool a new heater; else a device, an opening or a heater within reach, else the smallest space under it, else nothing. */
  private tap(p: Point): void {
    if (this._tool === 'heater') {
      const r = placeHeater(this.plan, p, this.reach);
      if ('error' in r) this._message = r.error;
      else {
        this.commit(r.plan);
        this.select({ type: 'heater', index: r.index });
      }
      return;
    }
    const device = deviceAt(this.plan, p, this.reach);
    const opening = openingAt(this.plan, p, this.reach);
    const heater = heaterAt(this.plan, p, this.reach);
    if (device) this.select({ type: 'device', entity: device });
    else if (opening !== undefined && this._tool === 'select') this.select({ type: 'opening', index: opening });
    else if (heater !== undefined && this._tool === 'select') this.select({ type: 'heater', index: heater });
    else {
      const id = this._tool === 'select' ? spaceAt(this.plan, p) : undefined;
      this.select(id ? { type: 'space', id } : undefined);
    }
  }

  /** Corner or edge-midpoint handle of the selected space under a client position, corners first. */
  private handleAt(client: Point): [Action, number] | undefined {
    const s = this._selection;
    if (s?.type !== 'space') return undefined;
    const space = [...this.plan.rooms, ...(this.plan.outdoor ?? [])].find((x) => x.id === s.id);
    if (!space) return undefined;
    const r = this.renderRoot.querySelector('.viewport')!.getBoundingClientRect();
    const local: Point = [client[0] - r.left, client[1] - r.top];
    const reach = HANDLE_PX / 2;
    const near = (ps: Point[]) => {
      let best: { d: number; i: number } | undefined;
      ps.forEach((p, i) => {
        const d = distance(this.screen(p), local);
        if (d <= reach && (!best || d < best.d)) best = { d, i };
      });
      return best?.i;
    };
    const corner = near(space.polygon);
    if (corner !== undefined) return ['vertex', corner];
    const edge = near(edges(space.polygon).map((e) => mid(e.from, e.to)));
    return edge === undefined ? undefined : ['edge', edge];
  }

  /** Chip handle of a heater with a thermostat under a client position: its index. [impl->dsn~heaters-on-walls~3] */
  private heaterLabelAt(client: Point): number | undefined {
    const r = this.renderRoot.querySelector('.viewport')?.getBoundingClientRect();
    const local: Point = r ? [client[0] - r.left, client[1] - r.top] : client;
    const reach = CHIP_PX / 2;
    for (let i = 0; i < (this.plan.heaters?.length ?? 0); i++) {
      if (!this.plan.heaters![i]!.entity) continue;
      const a = heaterLabelAnchor(this.plan, i);
      if (a && distance(this.screen(a), local) <= reach) return i;
    }
    return undefined;
  }

  /** End handle of the selected heater under a client position: [heater, end]. */
  private heaterEndAt(client: Point): [number, 0 | 1] | undefined {
    const s = this._selection;
    const seg = s?.type === 'heater' ? heaterSegment(this.plan, s.index) : undefined;
    if (!seg || s?.type !== 'heater') return undefined;
    const r = this.renderRoot.querySelector('.viewport')!.getBoundingClientRect();
    const local: Point = [client[0] - r.left, client[1] - r.top];
    const [d0, d1] = [distance(this.screen(seg.from), local), distance(this.screen(seg.to), local)];
    if (Math.min(d0, d1) > HANDLE_PX / 2) return undefined;
    return [s.index, d0 <= d1 ? 0 : 1];
  }

  /** The heater moved along its edge by the pointer's movement since it went down. */
  private slideHeater(c: Claim, p: Point): Plan {
    const h = c.base.heaters![c.index]!;
    return moveHeater(c.base, c.index, [Math.round(h.at[0] + p[0] - c.start[0]), Math.round(h.at[1] + p[1] - c.start[1])], this.reach);
  }

  private track(c: Claim, p: Point): void {
    const radius = SNAP_PX * this.cmPerPx;
    const sel = this._selection;
    this.highlight = { points: [], segments: [] };
    if (c.action === 'draw') {
      if (!this._draft.length && c.moved) {
        this.rect = rectangle(c.base, c.start, p, radius);
        this.highlight.segments = this.rect ? sharedEdges(c.base, this.rect) : [];
      } else if (this._draft.length) {
        this.cursor = draftSnap(c.base, this._draft, p, radius, this._angle);
      }
    } else if (c.action === 'opening' && c.moved) {
      const r = placeOpening(c.base, this._tool as OpeningKind, c.start, p, this.reach);
      this.preview = 'error' in r ? undefined : r.plan;
    } else if (c.action === 'vertex' && c.moved && sel?.type === 'space') {
      const r = dragVertex(c.base, sel.id, c.index, p, radius);
      this.preview = r.plan;
      if (r.snap.kind !== 'none') this.highlight.points = [r.snap.point];
    } else if (c.action === 'edge' && c.moved && sel?.type === 'space') {
      const r = dragEdge(c.base, sel.id, c.index, [p[0] - c.start[0], p[1] - c.start[1]], radius);
      this.preview = r.plan;
      if (r.target) this.highlight.segments = [r.target];
    } else if (c.action === 'slide' && c.moved) {
      this.preview = this.slide(c, p);
    } else if (c.action === 'heater-end' && c.moved) {
      this.preview = dragHeaterEnd(c.base, c.index, c.end ?? 1, p, this.reach);
    } else if (c.action === 'heater-slide' && c.moved) {
      this.preview = this.slideHeater(c, p);
    } else if (c.action === 'heater-label' && c.moved) {
      this.preview = setHeaterLabel(c.base, c.index, clampHeaterLabel(c.base, c.index, p));
    } else if (c.action === 'device' && c.moved) {
      this.preview = moveDevice(c.base, c.entity!, [Math.round(p[0]), Math.round(p[1])]);
    } else if (c.action === 'new-device' && c.moved) {
      this.ghost = { at: c.last, kind: c.kind! };
    } else if (c.action === 'picture' && c.moved && c.base.backdrop) {
      const b = c.base.backdrop;
      this.preview = setBackdrop(c.base, { ...b, at: [b.at[0] + p[0] - c.start[0], b.at[1] + p[1] - c.start[1]] });
    }
    this._tick++;
  }

  /** The opening moved along its wall by the pointer's movement since it went down. */
  private slide(c: Claim, p: Point): Plan {
    const o = c.base.openings![c.index]!;
    const at: Point = [Math.round(o.at[0] + p[0] - c.start[0]), Math.round(o.at[1] + p[1] - c.start[1])];
    return moveOpening(c.base, c.index, at, this.reach);
  }

  private finish(c: Claim, p: Point): void {
    const radius = SNAP_PX * this.cmPerPx;
    const sel = this._selection;
    const at: Point = [Math.round(p[0]), Math.round(p[1])];
    if (c.action === 'draw') {
      const kind = this._tool as SpaceKind;
      if (!this._draft.length && c.moved) {
        const r = rectangle(c.base, c.start, p, radius);
        if (r) this.addSpace(kind, r);
        else this._message = `Too small: each side needs ${MIN_CM} cm`;
        return;
      }
      const step = draftTap(c.base, this._draft, p, radius, this._angle);
      this.cursor = undefined;
      if (step.closed) this.addSpace(kind, step.draft);
      else this._draft = step.draft;
    } else if (c.action === 'opening') {
      const r = placeOpening(c.base, this._tool as OpeningKind, c.start, c.moved ? p : undefined, this.reach);
      if ('error' in r) this._message = r.error;
      else {
        this.commit(r.plan);
        this.select({ type: 'opening', index: r.index });
      }
    } else if (c.action === 'vertex' && sel?.type === 'space') {
      if (c.moved) this.commit(dragVertex(c.base, sel.id, c.index, p, radius).plan);
      else this.select({ type: 'space', id: sel.id, vertex: c.index });
    } else if (c.action === 'edge' && sel?.type === 'space') {
      if (c.moved) this.commit(dragEdge(c.base, sel.id, c.index, [p[0] - c.start[0], p[1] - c.start[1]], radius).plan);
      else {
        // An edge handle tapped: the opening on it when there is one, else the edge.
        const opening = openingAt(this.plan, p, this.reach);
        this.select(opening !== undefined ? { type: 'opening', index: opening } : { type: 'space', id: sel.id, edge: c.index });
      }
    } else if (c.action === 'slide') {
      if (c.moved) this.commit(this.slide(c, p));
    } else if (c.action === 'heater-label') {
      if (c.moved) this.commit(setHeaterLabel(c.base, c.index, clampHeaterLabel(c.base, c.index, p)));
      this.select({ type: 'heater', index: c.index });
    } else if (c.action === 'heater-end' || c.action === 'heater-slide') {
      if (c.moved) this.commit(c.action === 'heater-end' ? dragHeaterEnd(c.base, c.index, c.end ?? 1, p, this.reach) : this.slideHeater(c, p));
      this.select({ type: 'heater', index: c.index });
    } else if (c.action === 'device') {
      if (c.moved) this.commit(moveDevice(c.base, c.entity!, at));
      this.select({ type: 'device', entity: c.entity! });
    } else if (c.action === 'place' && this._pending) {
      this.commit(placeDevice(this.plan, this._pending.entity, this._pending.kind, at));
      this.select({ type: 'device', entity: this._pending.entity });
      this._pending = undefined;
    } else if (c.action === 'picture') {
      if (c.moved && c.base.backdrop) {
        const b = c.base.backdrop;
        this.commit(setBackdrop(c.base, { ...b, at: [b.at[0] + p[0] - c.start[0], b.at[1] + p[1] - c.start[1]] }));
      }
    } else if (c.action === 'scale') {
      // Ends snap to the plan's corners and edges; on the picture alone they stay where tapped.
      const end = snapPoint(c.base, p, { radius, angle: false }).point;
      this._line = this._line.length >= 2 ? [end] : [...this._line, end];
    } else if (c.action === 'new-device') {
      if (!c.moved) {
        this._tool = 'devices';
        this._pending = this.items().find((i) => i.entity === c.entity);
      } else if (this.overPlan(c.last)) {
        this.commit(placeDevice(this.plan, c.entity!, c.kind!, at));
        this.select({ type: 'device', entity: c.entity! });
      }
    }
  }

  private addSpace(kind: SpaceKind, polygon: Point[]): void {
    const r = addSpace(this.plan, kind, polygon);
    this._draft = [];
    this.commit(r.plan);
    this.select({ type: 'space', id: r.id });
  }

  private items(): EntityItem[] {
    return this.hass ? entityItems(this.hass as unknown as Registries, this.plan) : [];
  }

  // ---- keys and touch

  private readonly onTouchMove = (e: TouchEvent): void => {
    if (e.touches.length > 1) e.preventDefault();
  };

  private readonly onKey = (e: KeyboardEvent): void => {
    e.stopPropagation();
    if (isText(e)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
    } else if (e.key === 'Backspace' && this._draft.length) {
      e.preventDefault();
      this.back();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (this._draft.length) {
        this._draft = [];
        this.cursor = undefined;
      } else this.done();
    }
  };

  private done(): void {
    // The plan format takes no coordinate below 0; a plan drawn there moves before it leaves the view.
    const shifted = shiftToOrigin(this.plan);
    if (shifted !== this.plan) this.commit(shifted);
    this.dispatchEvent(new CustomEvent('done'));
  }

  // ---- rendering

  private placeDevices() {
    return this.hass ? html`<button class="place-devices" @click=${() => this.setTool('devices')}>Place devices</button>` : nothing;
  }

  /** Hint under the plan once rooms exist and no device is placed: the entity list is under the Devices tool. */
  private hintDevices(plan: Plan) {
    const shown = [...plan.rooms, ...(plan.outdoor ?? [])].length && !plan.devices?.length && !this._draft.length && !this.rect && this._tool !== 'devices' && this.hass;
    return shown ? html`<p class="start start-devices">Place your devices from Home Assistant's list</p>${this.placeDevices()}` : nothing;
  }

  override render() {
    const plan = this.plan;
    const h = this.history;
    const badge = this.hass ? unplacedTotal(this.hass as unknown as Registries, plan) : 0;
    const hint = this._pending ? `Tap the spot for ${this._pending.name}.` : TOOLS.find((t) => t.tool === this._tool)!.hint;
    return html`<header>
        <div class="tools" role="toolbar">
          ${TOOLS.map(
            (t) => html`<button class="tool ${this._tool === t.tool ? 'on' : ''}" data-tool=${t.tool} aria-pressed=${this._tool === t.tool} @click=${() => this.setTool(t.tool)}>${t.label}${t.tool === 'devices' && badge ? html`<span class="badge">${badge}</span>` : nothing}</button>`,
          )}
          ${this._draft.length ? html`<button class="tool" data-action="back" @click=${() => this.back()}>Back</button>` : nothing}
          <button class="tool" data-action="undo" ?disabled=${!h?.canUndo} @click=${() => this.undo()}>Undo</button>
          <button class="tool" data-action="redo" ?disabled=${!h?.canRedo} @click=${() => this.redo()}>Redo</button>
          <button class="tool ${this._angle ? 'on' : ''}" data-action="angle" aria-pressed=${this._angle} @click=${() => (this._angle = !this._angle)}>
            90° ${this._angle ? 'on' : 'off'}
          </button>
        </div>
        <span class="message" role="status">${this._message || hint}</span>
        <button class="done" @click=${() => this.done()}>Done</button>
        <input class="picture-file" type="file" accept="image/png,image/jpeg,image/webp" hidden @change=${(e: Event) => {
          const input = e.target as HTMLInputElement;
          void this.loadFile(input.files?.[0]).finally(() => (input.value = ''));
        }} />
      </header>
      <main>
        <div class="surface" @pointerdown=${{ handleEvent: this.onDown, capture: true }} @pointermove=${this.onHover}>
          <div class="viewport">
            <div class="world"></div>
            ${this.drawing(plan)} ${this.markers(plan)}
            ${plan.backdrop && !this._picture
              ? html`<button class="load-prompt" @click=${() => this.renderRoot.querySelector<HTMLInputElement>('input.picture-file')?.click()}>Load picture</button>`
              : [...plan.rooms, ...(plan.outdoor ?? [])].length || this._draft.length || this.rect || plan.backdrop
                ? nothing
                : html`<p class="start">Choose Room and drag a rectangle</p>${this.placeDevices()}`}
            ${this.hintDevices(plan)}
          </div>
        </div>
        <aside>${this.panel(plan)}</aside>
      </main>`;
  }

  /** Length labels in metres beside each edge of a polygon, on the side away from its middle. */
  private lengths(polygon: readonly Point[], closed: boolean) {
    if (polygon.length < 2) return nothing;
    const P = this.screen;
    const c = P(centroid(polygon.length >= 3 ? polygon : [...polygon, polygon[0]!]));
    const list = closed ? edges(polygon) : polygon.slice(1).map((p, i): Segment => ({ from: polygon[i]!, to: p }));
    return list.map((e) => {
      const len = distance(e.from, e.to);
      if (len === 0) return nothing;
      const [a, b] = [P(e.from), P(e.to)];
      const m = mid(a, b);
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      let n: Point = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
      if (Number.isFinite(c[0]) && (m[0] - c[0]) * n[0] + (m[1] - c[1]) * n[1] < 0) n = [-n[0], -n[1]];
      // Kept inside the view: 30 px from the sides (half a label), 10 px from top and bottom.
      const x = Math.min(Math.max(m[0] + n[0] * LABEL_PX, 30), Math.max(30, this.size.width - 30));
      const y = Math.min(Math.max(m[1] + n[1] * LABEL_PX, 10), Math.max(10, this.size.height - 10));
      return svg`<text class="length" x=${x} y=${y}>${metres(len)}</text>`;
    });
  }

  private drawing(plan: Plan) {
    const P = this.screen;
    const sel = this._selection;
    const spaces = [...plan.rooms.map((s) => ({ s, outdoor: false })), ...(plan.outdoor ?? []).map((s) => ({ s, outdoor: true }))];
    const selected = sel?.type === 'space' ? spaces.find((x) => x.s.id === sel.id)?.s : undefined;
    const line = (s: Segment, cls: string) => {
      const [a, b] = [P(s.from), P(s.to)];
      return svg`<line class=${cls} x1=${a[0]} y1=${a[1]} x2=${b[0]} y2=${b[1]}></line>`;
    };
    // All walls as one path, so pieces meeting along an edge draw as one stroke.
    const walls = planWalls(plan)
      .map((w) => {
        const [a, b] = [P(w.from), P(w.to)];
        return `M${a[0]},${a[1]}L${b[0]},${b[1]}`;
      })
      .join('');
    const pxPerCm = scaleOf(this.matrix);
    const grid = gridLines(visibleBounds(this.matrix, this.size.width, this.size.height), pxPerCm * 100);
    const bar = scaleBar(pxPerCm);
    const draft = this._draft.map(P);
    const cursor = this.cursor && this._draft.length ? P(this.cursor.point) : undefined;
    const dragging = this.preview && this.claim && (this.claim.action === 'vertex' || this.claim.action === 'edge');
    const edge = sel?.type === 'space' && selected && sel.edge !== undefined ? edges(selected.polygon)[sel.edge] : undefined;
    const bd = plan.backdrop;
    const pic = this._picture;
    const picM = bd ? compose(this.matrix, pictureMatrix(bd)) : undefined;
    const corner = bd && !pic && picM ? [apply(picM, [0, 0]), apply(compose(this.matrix, pictureMatrix({ ...bd, cmPerPx: 1 })), [60 / pxPerCm, 0]), apply(compose(this.matrix, pictureMatrix({ ...bd, cmPerPx: 1 })), [0, 60 / pxPerCm])] : undefined;
    const ends = this._line.map(P);
    return html`<svg class="plan ${bd && pic ? 'traced' : ''}">
      <g class="grid" style="opacity:${Math.min(1, Math.max(0.25, (pxPerCm * 100 - 8) / 40))}">${grid.map((g) => line(g, 'grid'))}</g>
      ${bd && pic && picM ? svg`<image class="backdrop" href=${pic.url} width=${pic.size.width} height=${pic.size.height} opacity=${bd.opacity} transform="matrix(${picM.join(' ')})" preserveAspectRatio="none"></image>` : nothing}
      ${corner
        ? svg`<g class="placement"><polyline points=${pts([corner[2]!, corner[0]!, corner[1]!])}></polyline><text x=${corner[0]![0] + 6} y=${corner[0]![1] - 8}>Picture placement</text></g>`
        : nothing}
      ${spaces.map(({ s, outdoor }) => svg`<polygon class="space ${outdoor ? 'outdoor' : 'room'} ${s === selected ? 'selected' : ''}" points=${pts(s.polygon.map(P))}></polygon>`)}
      <path class="wall" d=${walls}></path>
      ${(plan.openings ?? []).map((o, i) => {
        const s = openingSegment(plan, i);
        if (!s) return nothing;
        const on = sel?.type === 'opening' && sel.index === i;
        return svg`<g class="opening ${o.kind} ${on ? 'selected' : ''}">${line(s, 'gap')}${line(s, 'leaf')}${o.swing ? svg`<circle class="hinge" r="4" cx=${P(o.swing.hinge === 'start' ? s.from : s.to)[0]} cy=${P(o.swing.hinge === 'start' ? s.from : s.to)[1]}></circle>` : nothing}</g>`;
      })}
      ${(plan.heaters ?? []).map((_, i) => {
        const body = heaterBody(plan, i);
        const on = sel?.type === 'heater' && sel.index === i;
        return body
          ? svg`<g class="heater ${on ? 'selected' : ''}" data-heater=${i}><polygon points=${pts(body.map(P))}></polygon>${heaterFins(body).map(([f, t]) => line({ from: f, to: t }, 'fin'))}</g>`
          : nothing;
      })}
      ${spaces.map(({ s }) => {
        const c = P(centroid(s.polygon));
        return Number.isFinite(c[0]) ? svg`<text class="name" x=${c[0]} y=${c[1]}>${s.name}</text>` : nothing;
      })}
      ${edge ? line(edge, 'edge-on') : nothing}
      ${selected && this._tool === 'select' ? this.lengths(selected.polygon, true) : nothing}
      ${this.rect ? svg`<polygon class="draft" points=${pts(this.rect.map(P))}></polygon>${this.lengths(this.rect, true)}` : nothing}
      ${draft.length ? svg`<polyline class="draft" points=${pts(cursor ? [...draft, cursor] : draft)}></polyline>${this.lengths(this.cursor ? [...this._draft, this.cursor.point] : this._draft, false)}` : nothing}
      ${draft.map((p, i) => svg`<circle class="draft-corner ${i === 0 ? 'first' : ''}" r=${i === 0 ? 9 : 5} cx=${p[0]} cy=${p[1]}></circle>`)}
      ${cursor && this.cursor!.kind !== 'none' ? svg`<circle class="snap" r="7" cx=${cursor[0]} cy=${cursor[1]}></circle>` : nothing}
      ${this.highlight.segments.map((s) => line(s, 'snap'))}
      ${this.highlight.points.map((p) => svg`<circle class="snap" r="9" cx=${P(p)[0]} cy=${P(p)[1]}></circle>`)}
      ${selected && this._tool === 'select' && !dragging ? this.handles(selected.polygon, sel?.type === 'space' ? sel.vertex : undefined) : nothing}
      ${sel?.type === 'heater' && (this._tool === 'select' || this._tool === 'heater') ? this.heaterHandles(plan, sel.index) : nothing}
      ${this._tool === 'select' || this._tool === 'heater' ? this.chipHandles(plan) : nothing}
      ${problems(plan)
        .filter((p) => p.at)
        .map((p) => svg`<g class="problem"><circle r="11" cx=${P(p.at!)[0]} cy=${P(p.at!)[1]}></circle><text x=${P(p.at!)[0]} y=${P(p.at!)[1]}>!</text></g>`)}
      ${ends.length ? svg`<g class="scale-line">${ends.length === 2 ? svg`<line x1=${ends[0]![0]} y1=${ends[0]![1]} x2=${ends[1]![0]} y2=${ends[1]![1]}></line>` : nothing}${ends.map((e) => svg`<circle r="6" cx=${e[0]} cy=${e[1]}></circle>`)}</g>${this._line.length === 2 ? this.lengths(this._line, false) : nothing}` : nothing}
      <g class="scale-bar" transform="translate(16, ${Math.max(0, this.size.height - 20)})">
        <line x1="0" y1="0" x2=${bar.px} y2="0"></line><line x1="0" y1="-5" x2="0" y2="5"></line><line x1=${bar.px} y1="-5" x2=${bar.px} y2="5"></line>
        <text x=${bar.px / 2} y="-8">${bar.label}</text>
      </g>
    </svg>`;
  }

  private markers(plan: Plan) {
    const sel = this._selection;
    const ghost = this.ghost;
    const r = ghost ? this.renderRoot.querySelector('.viewport')?.getBoundingClientRect() : undefined;
    return html`<div class="devices">
      ${(plan.devices ?? []).map((d) => {
        const [x, y] = this.screen(d.position);
        const on = sel?.type === 'device' && sel.entity === d.entity;
        return html`<div class="device ${on ? 'on' : ''}" data-entity=${d.entity} style="left:${x}px;top:${y}px;transform:translate(-50%,-50%) rotate(${d.rotation ?? 0}deg)">
          <ha-icon icon=${ICONS[d.kind][0]}></ha-icon>
        </div>`;
      })}
      ${ghost && r
        ? html`<div class="device ghost" style="left:${ghost.at[0] - r.left}px;top:${ghost.at[1] - r.top}px;transform:translate(-50%,-50%)"><ha-icon icon=${ICONS[ghost.kind][0]}></ha-icon></div>`
        : nothing}
    </div>`;
  }

  private heaterHandles(plan: Plan, index: number) {
    const s = heaterSegment(plan, index);
    if (!s) return nothing;
    const r = HANDLE_PX / 2;
    return svg`${[s.from, s.to].map((p, end) => {
      const q = this.screen(p);
      return svg`<g class="handle heater-end" data-end=${end}><circle class="reach" r=${r} cx=${q[0]} cy=${q[1]}></circle><rect x=${q[0] - 6} y=${q[1] - 6} width="12" height="12"></rect></g>`;
    })}`;
  }

  /**
   * Chip handle of every heater carrying a thermostat: a pill at its label or the shape's centre,
   * dashed leader to the heater, CHIP_PX across so a finger takes it. [impl->dsn~heaters-on-walls~3]
   */
  private chipHandles(plan: Plan) {
    return (plan.heaters ?? []).map((h, i) => {
      if (!h.entity) return nothing;
      const a = heaterLabelAnchor(plan, i);
      const body = heaterBody(plan, i);
      if (!a || !body) return nothing;
      const [x, y] = this.screen(a);
      const [bx, by] = this.screen(centroid(body));
      const now = this.hass?.states[h.entity]?.attributes.current_temperature;
      const text = typeof now === 'number' && Number.isFinite(now) ? `${now.toFixed(1)}°` : '–°';
      const on = this._selection?.type === 'heater' && this._selection.index === i;
      return svg`<g class="handle heater-chip ${on ? 'on' : ''}" data-chip=${i}>
        <line class="chip-leader" x1=${x} y1=${y} x2=${bx} y2=${by}></line>
        <circle class="reach" r=${CHIP_PX / 2} cx=${x} cy=${y}></circle>
        <rect x=${x - CHIP_PX / 2} y=${y - 10} width=${CHIP_PX} height="20" rx="10"></rect>
        <text x=${x} y=${y}>${text}</text>
      </g>`;
    });
  }

  private handles(polygon: readonly Point[], vertex: number | undefined) {
    const P = this.screen;
    const r = HANDLE_PX / 2;
    return svg`${edges(polygon).map((e, i) => {
      const m = P(mid(e.from, e.to));
      return svg`<g class="handle edge" data-edge=${i}><circle class="reach" r=${r} cx=${m[0]} cy=${m[1]}></circle><rect x=${m[0] - 6} y=${m[1] - 6} width="12" height="12"></rect></g>`;
    })}
    ${polygon.map((p, i) => {
      const s = P(p);
      return svg`<g class="handle corner ${i === vertex ? 'on' : ''}" data-vertex=${i}><circle class="reach" r=${r} cx=${s[0]} cy=${s[1]}></circle><circle r="8" cx=${s[0]} cy=${s[1]}></circle></g>`;
    })}`;
  }

  private panel(plan: Plan) {
    const sel = this._selection;
    const issues = problems(plan);
    const list = issues.length
      ? html`<h2>Problems</h2>
          <ul class="problems">
            ${issues.map((p) => html`<li>${p.message || p.path}</li>`)}
          </ul>`
      : nothing;
    const picker = this._tool === 'devices' ? this.picker() : nothing;
    if (this._tool === 'picture') return html`${this.picturePanel(plan)}${list}`;
    if (this._tool === 'scale') return html`${this.scalePanel(plan)}${list}`;
    if (this._tool === 'devices') {
      const d = sel?.type === 'device' ? plan.devices?.find((x) => x.entity === sel.entity) : undefined;
      return html`${d ? this.devicePanel(d) : nothing}${picker}${list}`;
    }
    if (sel?.type === 'space') {
      const space = [...plan.rooms, ...(plan.outdoor ?? [])].find((s) => s.id === sel.id);
      if (space) return html`${this.spacePanel(plan, space, sel)}${list}`;
    }
    if (sel?.type === 'opening') {
      const o = plan.openings?.[sel.index];
      if (o) return html`${this.openingPanel(plan, sel.index)}${list}`;
    }
    if (sel?.type === 'device') {
      const d = plan.devices?.find((x) => x.entity === sel.entity);
      if (d) return html`${this.devicePanel(d)}${picker}${list}`;
    }
    if (sel?.type === 'heater' && plan.heaters?.[sel.index]) return html`${this.heaterPanel(plan, sel.index)}${list}`;
    if (this._tool === 'heater') return html`<h2>Heater</h2><p class="note">Tap inside a room next to the wall the heater stands on; it starts 1 m wide.</p>${list}`;
    return html`<h2>Plan</h2>
      <p class="note">${plan.rooms.length} rooms, ${plan.outdoor?.length ?? 0} outdoor areas, ${plan.openings?.length ?? 0} doors and windows, ${plan.heaters?.length ?? 0} heaters, ${plan.devices?.length ?? 0} devices</p>
      ${list || html`<p class="note">No problems.</p>`}`;
  }

  private spacePanel(plan: Plan, space: Plan['rooms'][number], sel: { id: string; vertex?: number; edge?: number }) {
    const areas = Object.values((this.hass as Registries | undefined)?.areas ?? {});
    const outdoor = !plan.rooms.includes(space);
    const edge = sel.edge !== undefined ? edges(space.polygon)[sel.edge] : undefined;
    return html`<h2>${outdoor ? 'Outdoor area' : 'Room'}</h2>
      <label>Name<input class="name" .value=${space.name} @change=${(e: Event) => this.commit(updateSpace(this.plan, space.id, { name: (e.target as HTMLInputElement).value }))} /></label>
      <label
        >Home Assistant area
        <select class="area" @change=${(e: Event) => this.commit(updateSpace(this.plan, space.id, { area: (e.target as HTMLSelectElement).value || undefined }))}>
          <option value="" ?selected=${!space.area}>none</option>
          ${areas.map((a) => html`<option value=${a.area_id} ?selected=${space.area === a.area_id}>${a.name}</option>`)}
        </select></label
      >
      ${edge
        ? html`<h2>Edge ${sel.edge! + 1}</h2>
            <label
              >Length (m)<input
                class="length"
                type="number"
                min="0.3"
                step="0.01"
                .value=${(distance(edge.from, edge.to) / 100).toFixed(2)}
                @change=${(e: Event) => this.commit(setEdgeLength(this.plan, space.id, sel.edge!, Number((e.target as HTMLInputElement).value) * 100))}
            /></label>
            <button class="add-corner" @click=${() => this.addCorner(space.id, sel.edge!, mid(edge.from, edge.to))}>Add corner</button>`
        : html`<p class="note">${space.polygon.length} corners; tap a corner or an edge's middle to choose it</p>`}
      <button class="remove-corner" ?disabled=${sel.vertex === undefined || space.polygon.length <= 3} @click=${() => this.removeCorner(space.id, sel.vertex!)}>Remove corner</button>
      <button class="delete" @click=${() => this.commit(deleteSpace(this.plan, space.id))}>Delete ${outdoor ? 'outdoor area' : 'room'}</button>`;
  }

  private openingPanel(plan: Plan, i: number) {
    const o = plan.openings![i]!;
    const beside = roomsBeside(plan, o.at);
    const name = (id: string) => plan.rooms.find((r) => r.id === id)?.name ?? id;
    const hass = this.hass as Registries | undefined;
    const contacts = hass ? groupItems(hass, contactItems(hass), { firstArea: this.roomArea }) : [];
    const label = (e: string) => (hass?.states[e]?.attributes.friendly_name as string | undefined) ?? e;
    return html`<h2>${o.kind === 'door' ? 'Door' : 'Window'}</h2>
      <label>Width (cm)<input class="width" type="number" min=${MIN_CM} step="1" .value=${String(o.width)} @change=${(e: Event) => this.setWidth(i, Number((e.target as HTMLInputElement).value))} /></label>
      ${o.kind === 'door'
        ? html`<label
              >Hinge
              <select class="hinge" @change=${(e: Event) => this.setHinge(i, (e.target as HTMLSelectElement).value, beside)}>
                <option value="" ?selected=${!o.swing}>no swing</option>
                <option value="start" ?selected=${o.swing?.hinge === 'start'}>start</option>
                <option value="end" ?selected=${o.swing?.hinge === 'end'}>end</option>
              </select></label
            >
            <label
              >Opens into
              <select class="into" ?disabled=${!o.swing} @change=${(e: Event) => o.swing && this.commit(setSwing(this.plan, i, { hinge: o.swing.hinge, into: (e.target as HTMLSelectElement).value }))}>
                ${beside.map((id) => html`<option value=${id} ?selected=${o.swing?.into === id}>${name(id)}</option>`)}
              </select></label
            >`
        : nothing}
      <h2>Contact</h2>
      <p class="note contact-now">${o.contact ? label(o.contact) : 'none'}</p>
      ${o.contact ? html`<button class="contact-none" @click=${() => this.commit(setContact(this.plan, i, undefined))}>No contact</button>` : nothing}
      <div class="list contacts">
        ${contacts.map(
          (g) => html`<h3>${g.name}</h3>
            ${g.items.map(
              (c) => html`<button class="item ${c.entity === o.contact ? 'on' : ''}" data-entity=${c.entity} @click=${() => this.commit(setContact(this.plan, i, c.entity))}>
                <ha-icon icon="mdi:door"></ha-icon><span>${c.name}</span>
              </button>`,
            )}`,
        )}
        ${contacts.length ? nothing : html`<p class="note">No door, window or opening sensors in Home Assistant.</p>`}
      </div>
      <button class="delete" @click=${() => this.commit(deleteOpening(this.plan, i))}>Delete ${o.kind}</button>`;
  }

  private heaterPanel(plan: Plan, i: number) {
    const h = plan.heaters![i]!;
    const hass = this.hass as Registries | undefined;
    const room = plan.rooms.find((r) => r.id === h.room);
    const label = (e: string) => (hass?.states[e]?.attributes.friendly_name as string | undefined) ?? e;
    const climates = hass ? groupItems(hass, this.items(), { kind: 'climate', text: this._filter.text, firstArea: room?.area ?? this.roomArea }) : [];
    return html`<h2>Heater</h2>
      <p class="note">${room?.name ?? h.room}</p>
      <label>Width (cm)<input class="heater-width" type="number" min=${MIN_CM} step="1" .value=${String(h.width)} @change=${(e: Event) => this.setHeaterWidth(i, Number((e.target as HTMLInputElement).value))} /></label>
      <label
        >Climate entity<input
          class="heater-entity"
          placeholder="none"
          .value=${h.entity ?? ''}
          @change=${(e: Event) => this.setHeaterEntityText(i, (e.target as HTMLInputElement).value)}
      /></label>
      <p class="note heater-entity-now">${h.entity ? label(h.entity) : 'No entity: the heater is drawn only.'}</p>
      <input class="search" placeholder="Search" .value=${this._filter.text} @input=${(e: Event) => (this._filter = { ...this._filter, text: (e.target as HTMLInputElement).value })} />
      <div class="list climates">
        ${climates.map(
          (g) => html`<h3>${g.name}</h3>
            ${g.items.map(
              (c) => html`<button class="item ${c.entity === h.entity ? 'on' : ''}" data-entity=${c.entity} @click=${() => this.commit(setHeaterEntity(this.plan, i, c.entity))}>
                <ha-icon icon=${ICONS.climate[0]}></ha-icon><span>${c.name}</span>${c.placed && c.entity !== h.entity ? html`<span class="mark">placed</span>` : nothing}
              </button>`,
            )}`,
        )}
        ${climates.length ? nothing : html`<p class="note">No climate entities in Home Assistant.</p>`}
      </div>
      ${h.entity
        ? html`<button class="reset-chip" ?disabled=${!h.label} @click=${() => this.commit(setHeaterLabel(this.plan, i, undefined))}>Reset position</button>`
        : nothing}
      <button class="delete" @click=${() => this.commit(deleteHeater(this.plan, i))}>Delete heater</button>`;
  }

  private setHeaterWidth(index: number, width: number): void {
    if (Number.isFinite(width) && width >= MIN_CM) this.commit(resizeHeater(this.plan, index, Math.round(width)));
    else this.requestUpdate();
  }

  /** The typed entity: empty means none; anything else must be a climate entity. */
  private setHeaterEntityText(index: number, text: string): void {
    const entity = text.trim();
    if (entity && !/^climate\.[a-z0-9_]+$/.test(entity)) {
      this._message = 'A heater takes a climate entity';
      this.requestUpdate();
      return;
    }
    this._message = '';
    this.commit(setHeaterEntity(this.plan, index, entity || undefined));
  }

  private devicePanel(d: NonNullable<Plan['devices']>[number]) {
    const label = ((this.hass as Registries | undefined)?.states[d.entity]?.attributes.friendly_name as string | undefined) ?? d.entity;
    return html`<h2>Device</h2>
      <p class="note">${label}<br />${d.entity}</p>
      <label
        >Kind
        <select class="kind" @change=${(e: Event) => this.commit(placeDevice(this.plan, d.entity, (e.target as HTMLSelectElement).value as DeviceKind, d.position, d.rotation))}>
          ${kindsFor(d.entity).map((k) => html`<option value=${k} ?selected=${d.kind === k}>${k}</option>`)}
        </select></label
      >
      <label
        >Rotation (°)<input
          class="rotation"
          type="number"
          step="15"
          .value=${String(d.rotation ?? 0)}
          @change=${(e: Event) => {
            const v = Number((e.target as HTMLInputElement).value);
            if (Number.isFinite(v)) this.commit(placeDevice(this.plan, d.entity, d.kind, d.position, ((v % 360) + 360) % 360 || undefined));
          }}
      /></label>
      <button class="delete" @click=${() => this.commit(removeDevice(this.plan, d.entity))}>Remove device</button>`;
  }

  private picker() {
    const hass = this.hass as Registries | undefined;
    if (!hass) return nothing;
    const items = this.items();
    const groups = groupItems(hass, items, { text: this._filter.text, kind: this._filter.kind, firstArea: this.roomArea });
    return html`<h2 class="entities">Entities <span class="count">${unplacedCount(items)} unplaced</span></h2>
      <input class="search" placeholder="Search" .value=${this._filter.text} @input=${(e: Event) => (this._filter = { ...this._filter, text: (e.target as HTMLInputElement).value })} />
      <select class="kind-filter" @change=${(e: Event) => (this._filter = { ...this._filter, kind: ((e.target as HTMLSelectElement).value || undefined) as DeviceKind | undefined })}>
        <option value="">all kinds</option>
        ${(Object.keys(DEVICE_KINDS) as DeviceKind[]).map((k) => html`<option value=${k} ?selected=${this._filter.kind === k}>${k}</option>`)}
      </select>
      <div class="list">
        ${groups.map(
          (g) => html`<h3>${g.name}</h3>
            ${g.items.map(
              (it) => html`<div
                class="item ${it.placed ? 'placed' : ''} ${this._pending?.entity === it.entity ? 'on' : ''}"
                data-entity=${it.entity}
                @pointerdown=${(e: PointerEvent) => this.itemDown(e, it)}
              >
                <ha-icon icon=${ICONS[it.kind][0]}></ha-icon><span>${it.name}</span>${it.placed ? html`<span class="mark">placed</span>` : nothing}
              </div>`,
            )}`,
        )}
      </div>`;
  }

  private picturePanel(plan: Plan) {
    const b = plan.backdrop;
    const pic = this._picture;
    const choose = () => this.renderRoot.querySelector<HTMLInputElement>('input.picture-file')?.click();
    if (!b) return html`<h2>Picture</h2><p class="note">A picture of the home, such as a robot vacuum's map, under the plan. It stays in this browser.</p><button class="load" @click=${choose}>Load picture</button>`;
    const widthM = pic ? (pic.size.width * b.cmPerPx) / 100 : undefined;
    return html`<h2>Picture</h2>
      <p class="note">${pic ? pic.name : 'Not in this browser: load the same picture to put it in place.'}</p>
      <button class="load" @click=${choose}>${pic ? 'Replace picture' : 'Load picture'}</button>
      <label
        >Opacity ${Math.round(b.opacity * 100)} %<input
          class="opacity"
          type="range"
          min="0"
          max="100"
          .value=${String(Math.round(b.opacity * 100))}
          @change=${(e: Event) => this.placeBackdrop((x) => ({ ...x, opacity: Number((e.target as HTMLInputElement).value) / 100 }))}
      /></label>
      <div class="row">
        <button class="turn-left" ?disabled=${this._locked} @click=${() => this.placeBackdrop((x) => transformAbout(x, pic?.size, -15))}>⟲ 15°</button>
        <button class="turn-right" ?disabled=${this._locked} @click=${() => this.placeBackdrop((x) => transformAbout(x, pic?.size, 15))}>⟳ 15°</button>
      </div>
      <label
        >Turn (°)<input
          class="rotation"
          type="number"
          step="0.5"
          ?disabled=${this._locked}
          .value=${String(Math.round(b.rotation * 10) / 10)}
          @change=${(e: Event) => {
            const v = Number((e.target as HTMLInputElement).value);
            if (Number.isFinite(v)) this.placeBackdrop((x) => transformAbout(x, pic?.size, v - x.rotation));
          }}
      /></label>
      ${widthM !== undefined
        ? html`<label
            >Width (m)<input
              class="picture-width"
              type="number"
              step="0.01"
              min="0.1"
              ?disabled=${this._locked}
              .value=${widthM.toFixed(2)}
              @change=${(e: Event) => {
                const v = Number((e.target as HTMLInputElement).value);
                if (v > 0) this.placeBackdrop((x) => transformAbout(x, pic?.size, 0, v / widthM));
              }}
          /></label>`
        : nothing}
      <label class="check"><input class="lock" type="checkbox" .checked=${this._locked} @change=${(e: Event) => (this._locked = (e.target as HTMLInputElement).checked)} />Lock in place</label>
      <button class="delete" @click=${() => this.removePicture()}>Remove picture</button>`;
  }

  private scalePanel(plan: Plan) {
    const [a, b] = this._line;
    const target = plan.rooms.length || plan.outdoor?.length ? 'the whole plan, picture included' : 'the picture';
    return html`<h2>Scale</h2>
      <p class="note">Tap the two ends of a length you know; typing its length scales ${target}.</p>
      ${a && b
        ? html`<label
            >Length (m)<input
              class="line-length"
              type="number"
              step="0.01"
              min="0.01"
              .value=${(distance(a, b) / 100).toFixed(2)}
              @change=${(e: Event) => this.setLineLength(Number((e.target as HTMLInputElement).value))}
          /></label>`
        : html`<p class="note">${a ? 'Tap the second end.' : 'Tap the first end.'}</p>`}`;
  }

  private addCorner(id: string, edge: number, at: Point): void {
    this.commit(insertVertex(this.plan, id, edge, [Math.round(at[0]), Math.round(at[1])]));
    this.select({ type: 'space', id, vertex: edge + 1 });
  }

  private removeCorner(id: string, vertex: number): void {
    this.commit(removeVertex(this.plan, id, vertex));
    this.select({ type: 'space', id });
  }

  private setWidth(index: number, width: number): void {
    if (Number.isFinite(width) && width >= MIN_CM) this.commit(resizeOpening(this.plan, index, width));
    else this.requestUpdate();
  }

  private setHinge(index: number, hinge: string, beside: string[]): void {
    const o = this.plan.openings![index]!;
    if (hinge !== 'start' && hinge !== 'end') this.commit(setSwing(this.plan, index, undefined));
    else this.commit(setSwing(this.plan, index, { hinge, into: o.swing?.into ?? beside[0] ?? '' }));
  }

  static override styles = css`
    :host {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100dvh;
      max-width: none;
      max-height: none;
      margin: 0;
      padding: 0;
      border: 0;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      background: var(--primary-background-color, #fafafa);
      color: var(--primary-text-color, #212121);
      font-family: var(--ha-font-family-body, Roboto, sans-serif);
      overscroll-behavior: contain;
    }
    :host(:focus) {
      outline: none;
    }
    :host(:not(:popover-open)) {
      display: none;
    }
    header {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 56px;
      padding: 4px 12px;
      border-bottom: 1px solid var(--divider-color, #e0e0e0);
      background: var(--card-background-color, #fff);
    }
    .tools {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    button {
      min-height: 44px;
      min-width: 44px;
      padding: 0 12px;
      border: 1px solid var(--divider-color, #e0e0e0);
      border-radius: 8px;
      background: var(--card-background-color, #fff);
      color: inherit;
      font: inherit;
      font-size: 14px;
      cursor: pointer;
    }
    button:disabled {
      opacity: 0.4;
      cursor: default;
    }
    button.tool.on {
      background: var(--primary-color, #03a9f4);
      border-color: var(--primary-color, #03a9f4);
      color: var(--text-primary-color, #fff);
    }
    .message {
      flex: 1;
      min-width: 0;
      font-size: 13px;
      color: var(--secondary-text-color, #727272);
    }
    button.done {
      min-width: 88px;
      border: 0;
      border-radius: 22px;
      background: var(--primary-color, #03a9f4);
      color: var(--text-primary-color, #fff);
      font-weight: 500;
    }
    main {
      flex: 1;
      min-height: 0;
      display: flex;
    }
    .surface {
      flex: 1;
      min-width: 0;
      position: relative;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
    }
    .viewport {
      position: absolute;
      inset: 0;
      overflow: hidden;
    }
    .world {
      display: none;
    }
    svg.plan {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
    }
    .space {
      fill: var(--card-background-color, #fff);
      stroke: var(--divider-color, #bdbdbd);
      stroke-width: 1;
    }
    .space.outdoor {
      fill: rgba(76, 175, 80, 0.12);
      stroke: #66bb6a;
      stroke-dasharray: 6 4;
    }
    .space.selected {
      fill: rgba(3, 169, 244, 0.12);
    }
    .wall {
      fill: none;
      stroke: var(--primary-text-color, #212121);
      stroke-width: 4;
      stroke-linecap: square;
    }
    .grid {
      stroke: var(--divider-color, #e0e0e0);
      stroke-width: 1;
    }
    .traced .space {
      fill-opacity: 0.35;
    }
    .placement polyline {
      fill: none;
      stroke: #ff9800;
      stroke-width: 3;
      stroke-dasharray: 6 4;
    }
    .placement text {
      font-size: 12px;
      fill: #ef6c00;
    }
    .scale-line line {
      stroke: #e91e63;
      stroke-width: 3;
    }
    .scale-line circle {
      fill: #e91e63;
    }
    .load-prompt {
      position: absolute;
      left: 50%;
      top: 50%;
      transform: translate(-50%, -50%);
      background: var(--primary-color, #03a9f4);
      border: 0;
      color: var(--text-primary-color, #fff);
      font-weight: 500;
      padding: 0 24px;
    }
    .row {
      display: flex;
      gap: 8px;
    }
    .row button {
      flex: 1;
    }
    label.check {
      flex-direction: row;
      align-items: center;
      gap: 8px;
      min-height: 44px;
      font-size: 14px;
      color: var(--primary-text-color, #212121);
    }
    label.check input {
      min-height: 0;
      width: 20px;
      height: 20px;
    }
    text.length {
      font-size: 12px;
      font-weight: 500;
      text-anchor: middle;
      dominant-baseline: middle;
      fill: var(--primary-color, #0288d1);
      paint-order: stroke;
      stroke: var(--primary-background-color, #fafafa);
      stroke-width: 3px;
      pointer-events: none;
    }
    .edge-on {
      stroke: var(--primary-color, #03a9f4);
      stroke-width: 6;
    }
    .scale-bar line {
      stroke: var(--primary-text-color, #212121);
      stroke-width: 2;
    }
    .scale-bar text {
      font-size: 12px;
      text-anchor: middle;
      fill: var(--primary-text-color, #212121);
    }
    .start {
      position: absolute;
      inset: 0;
      margin: auto;
      height: 1.5em;
      text-align: center;
      font-size: 16px;
      color: var(--secondary-text-color, #727272);
      pointer-events: none;
    }
    .start-devices {
      inset: auto 0 72px;
    }
    .place-devices {
      position: absolute;
      left: 50%;
      bottom: 24px;
      transform: translateX(-50%);
      min-height: 44px;
      padding: 0 24px;
      border: 0;
      border-radius: 22px;
      background: var(--primary-color, #03a9f4);
      color: var(--text-primary-color, #fff);
      font: inherit;
      font-weight: 500;
      cursor: pointer;
    }
    .badge {
      margin-left: 6px;
      min-width: 18px;
      padding: 0 5px;
      border-radius: 9px;
      background: var(--primary-color, #03a9f4);
      color: var(--text-primary-color, #fff);
      font-size: 12px;
      line-height: 18px;
      display: inline-block;
      text-align: center;
    }
    button.tool.on .badge {
      background: var(--text-primary-color, #fff);
      color: var(--primary-color, #03a9f4);
    }
    .devices {
      position: absolute;
      inset: 0;
      pointer-events: none;
    }
    .device {
      position: absolute;
      width: 28px;
      height: 28px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 50%;
      background: var(--card-background-color, #fff);
      border: 2px solid var(--secondary-text-color, #727272);
      --mdc-icon-size: 18px;
    }
    .device.on {
      border-color: var(--primary-color, #03a9f4);
      box-shadow: 0 0 0 3px rgba(3, 169, 244, 0.3);
    }
    .device.ghost {
      opacity: 0.7;
      border-style: dashed;
    }
    h3 {
      font-size: 12px;
      font-weight: 500;
      margin: 8px 0 2px;
      color: var(--secondary-text-color, #727272);
    }
    .count {
      font-weight: 400;
      font-size: 12px;
      color: var(--secondary-text-color, #727272);
    }
    .list {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .item {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 44px;
      padding: 0 8px;
      border: 1px solid transparent;
      border-radius: 6px;
      font-size: 13px;
      text-align: left;
      cursor: grab;
      touch-action: pan-y;
      --mdc-icon-size: 20px;
    }
    .item span:first-of-type {
      flex: 1;
    }
    .item.placed {
      color: var(--secondary-text-color, #727272);
    }
    .item.on {
      border-color: var(--primary-color, #03a9f4);
      background: rgba(3, 169, 244, 0.1);
    }
    .mark {
      font-size: 11px;
    }
    .heater polygon {
      fill: var(--card-background-color, #fff);
      stroke: var(--primary-text-color, #212121);
      stroke-width: 1.5;
    }
    .heater .fin {
      stroke: var(--primary-text-color, #212121);
      stroke-width: 1;
    }
    .heater.selected polygon,
    .heater.selected .fin {
      stroke: var(--primary-color, #03a9f4);
    }
    .opening .gap {
      stroke: var(--primary-background-color, #fafafa);
      stroke-width: 6;
    }
    .opening .leaf {
      stroke: #8d6e63;
      stroke-width: 2;
    }
    .opening.window .leaf {
      stroke: #29b6f6;
      stroke-width: 3;
    }
    .opening.selected .leaf {
      stroke: var(--primary-color, #03a9f4);
      stroke-width: 6;
    }
    .hinge {
      fill: #8d6e63;
    }
    text.name {
      font-size: 13px;
      text-anchor: middle;
      dominant-baseline: middle;
      fill: var(--secondary-text-color, #727272);
      pointer-events: none;
    }
    .draft {
      fill: rgba(3, 169, 244, 0.1);
      stroke: var(--primary-color, #03a9f4);
      stroke-width: 2;
      stroke-dasharray: 6 4;
    }
    polyline.draft {
      fill: none;
    }
    .draft-corner {
      fill: var(--primary-color, #03a9f4);
    }
    .draft-corner.first {
      fill: none;
      stroke: var(--primary-color, #03a9f4);
      stroke-width: 2;
    }
    .snap {
      fill: none;
      stroke: #ff9800;
      stroke-width: 3;
    }
    .handle .reach {
      fill: transparent;
    }
    .handle circle:not(.reach),
    .handle rect {
      fill: var(--card-background-color, #fff);
      stroke: var(--primary-color, #03a9f4);
      stroke-width: 2;
    }
    .handle.corner.on circle:not(.reach) {
      fill: var(--primary-color, #03a9f4);
    }
    /* A heater's thermostat chip: a pill at its anchor, its leader dashed to the heater. */
    .handle.heater-chip text {
      font-size: 11px;
      fill: var(--primary-text-color, #212121);
      text-anchor: middle;
      dominant-baseline: central;
      pointer-events: none;
    }
    .handle.heater-chip.on rect {
      fill: var(--primary-color, #03a9f4);
    }
    .handle.heater-chip.on text {
      fill: var(--card-background-color, #fff);
    }
    .chip-leader {
      stroke: var(--primary-color, #03a9f4);
      stroke-width: 1.5;
      stroke-dasharray: 5 4;
      opacity: 0.7;
      pointer-events: none;
    }
    .problem circle {
      fill: var(--error-color, #db4437);
    }
    .problem text {
      fill: #fff;
      font-size: 14px;
      font-weight: 700;
      text-anchor: middle;
      dominant-baseline: central;
    }
    aside {
      width: 260px;
      overflow-y: auto;
      padding: 8px 16px;
      border-left: 1px solid var(--divider-color, #e0e0e0);
      background: var(--card-background-color, #fff);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    h2 {
      font-size: 15px;
      font-weight: 500;
      margin: 8px 0 0;
    }
    label {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12px;
      color: var(--secondary-text-color, #727272);
    }
    input,
    select {
      min-height: 44px;
      padding: 0 8px;
      font: inherit;
      font-size: 14px;
      color: var(--primary-text-color, #212121);
      background: var(--secondary-background-color, #f5f5f5);
      border: 1px solid var(--divider-color, #e0e0e0);
      border-radius: 4px;
    }
    .note {
      margin: 0;
      font-size: 13px;
      color: var(--secondary-text-color, #727272);
    }
    .problems {
      margin: 0;
      padding-left: 18px;
      font-size: 13px;
      color: var(--error-color, #db4437);
    }
  `;
}

const prevent = (e: Event) => e.preventDefault();

if (!customElements.get('home-plan-full-window')) customElements.define('home-plan-full-window', HomePlanFullWindow);
