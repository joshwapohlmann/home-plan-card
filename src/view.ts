/**
 * Pan, zoom and rotate of the plan, from Pointer Events: one pointer pans; two pointers pinch,
 * turn and pan together, so the plan point under each finger stays under it; the mouse wheel zooms
 * around the pointer; a double tap resets the view.
 * This is the own pointer-event code the decision names as fallback: interact.js 1.10.28 failed
 * its touch acceptance test (two touches became two one-pointer interactions, no gesture).
 * [impl->dsn~gestures-pointer-events~3]
 */
import type { Point } from './geometry.ts';
import {
  IDENTITY,
  angleOf,
  apply,
  bestTurn,
  compose,
  fitMatrix,
  gestureDelta,
  invert,
  scaleOf,
  translate,
  type Bounds,
  type Matrix,
  type Size,
  type Turn,
} from './transform.ts';

/** Space kept free around the fitted plan, in px. */
const PADDING = 24;
/** Zoom range relative to the fitted plan. */
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 12;
/** Memory the plan's layer may need rendered whole at the screen's pixel density, in bytes (4 per pixel). */
const LAYER_BYTES = 256e6;

/**
 * Largest zoom relative to the fit: 12, or less when the plan's layer, rendered whole at `dpr`, would
 * need more than LAYER_BYTES. The layer holds W x H cm at s CSS px per cm and dpr device px per CSS px,
 * so 4 (s dpr)^2 W H <= LAYER_BYTES gives s <= sMax = sqrt(LAYER_BYTES / 4 / (W H)) / dpr. The cap
 * never goes below 1: the fit itself is always allowed. [impl->dsn~gestures-pointer-events~3]
 */
export function maxZoom(extent: Size, fitScale: number, dpr: number): number {
  const sMax = Math.sqrt(LAYER_BYTES / 4 / (extent.width * extent.height)) / dpr;
  return Math.max(1, Math.min(MAX_ZOOM, sMax / fitScale));
}
/** Movement below this many px still counts as a tap. */
export const TAP_SLOP = 6;
/** Two taps within this many ms and px make a double tap. */
export const DOUBLE_TAP_MS = 350;
export const DOUBLE_TAP_PX = 30;
/** Free margin, in px, between a marker and the card's edge at the fit. */
const MARGIN = 4;
/** Height in px of the strip at the card's top that the view tabs cover. */
const TOP_STRIP = 52;

/** A marker the fit keeps inside the card: plan anchor, screen offset and size in px. */
export interface FitMarker {
  at: Point;
  dx: number;
  width: number;
  height: number;
}

export class ViewController {
  private readonly viewport: HTMLElement;
  private readonly world: HTMLElement;
  private bounds: Bounds;
  private preferred?: Turn;
  private size: Size = { width: 0, height: 0 };
  private turn: Turn = 0;
  private fit: Matrix = IDENTITY;
  /** Viewer's pan, zoom and rotation, in screen space centred on the view. */
  private gesture: Matrix = IDENTITY;
  private turnedByViewer = false;
  /** True while a gesture or the wheel moves the plan. */
  private moving = false;
  /** Released, with the markers' restyle and onSettle still to come in a later frame. */
  private settling = false;
  private settleToken = 0;
  private markers: readonly FitMarker[] = [];
  /** Active pointers in viewport-local px, in the order they went down. */
  private readonly pointers = new Map<number, Point>();
  private downAt?: Point;
  private lastTap?: { at: Point; time: number };
  /** True once the pointer moved the plan since it went down; taps check it. */
  moved = false;
  /** Decides whether a pointer-up lies on an item; a double tap on an item does not reset the view. */
  onItem?: (e: PointerEvent) => boolean;
  /** Called when the view comes to rest: after a fit or reset, a gesture's end, the wheel's last step. */
  onSettle?: () => void;
  /** Called on every change of the view by gesture or wheel. */
  onChange?: () => void;
  private wheelTimer?: ReturnType<typeof setTimeout>;

  constructor(viewport: HTMLElement, world: HTMLElement, bounds: Bounds, preferred?: Turn) {
    this.viewport = viewport;
    this.world = world;
    this.bounds = bounds;
    this.preferred = preferred;
    // The plan keeps its own compositor layer for the card's lifetime: creating it when a gesture
    // starts cost WebKit a full rasterisation in the gesture's first frame. Both WebKit and Chrome
    // repaint the layer sharp at its new scale when the plan comes to rest.
    world.style.willChange = 'transform';
    viewport.addEventListener('pointerdown', this.onDown);
    viewport.addEventListener('wheel', this.onWheel, { passive: false });
    // Safari's own trackpad pinch would zoom the page.
    viewport.addEventListener('gesturestart', prevent);
    viewport.addEventListener('gesturechange', prevent);
  }

  destroy(): void {
    this.viewport.removeEventListener('pointerdown', this.onDown);
    this.viewport.removeEventListener('wheel', this.onWheel);
    this.viewport.removeEventListener('gesturestart', prevent);
    this.viewport.removeEventListener('gesturechange', prevent);
    this.release();
    clearTimeout(this.wheelTimer);
  }

  /** True while a gesture or the wheel moves the plan, and until its rest work has run. */
  get isMoving(): boolean {
    return this.moving || this.settling;
  }

  /** Plan to viewport-local transform. */
  matrix(): Matrix {
    const c = this.centre();
    return compose(translate(c[0], c[1]), this.gesture, translate(-c[0], -c[1]), this.fit);
  }

  /** Plan point under a client (page viewport) position. */
  planPoint(clientX: number, clientY: number): Point {
    return apply(invert(this.matrix()), this.local(clientX, clientY));
  }

  /** Client position of a plan point. */
  clientPoint(p: Point): Point {
    const r = this.viewport.getBoundingClientRect();
    const [x, y] = apply(this.matrix(), p);
    return [x + r.left, y + r.top];
  }

  /** Markers drawn at constant screen size; the fit leaves room for them inside the card. */
  setMarkers(markers: readonly FitMarker[]): void {
    this.markers = markers;
    this.refit();
  }

  setPlan(bounds: Bounds, preferred?: Turn): void {
    this.bounds = bounds;
    this.preferred = preferred;
    this.refit();
  }

  /** Card size changed: fit again; a turn made by the viewer holds. */
  resize(size: Size): void {
    this.size = size;
    this.refit();
  }

  /** Back to the best fit, dropping the viewer's pan, zoom and turn. */
  reset(): void {
    this.gesture = IDENTITY;
    this.turnedByViewer = false;
    this.refit();
  }

  private refit(): void {
    if (this.size.width <= 0 || this.size.height <= 0) return;
    // The plan fits below the strip the card's tabs take.
    const area = { width: this.size.width, height: Math.max(1, this.size.height - TOP_STRIP) };
    if (!this.turnedByViewer) this.turn = bestTurn(this.bounds, area, PADDING, this.preferred);
    // Grow the padding until every marker, at its screen size, lies inside the card.
    let padding = PADDING;
    for (let i = 0; i < 6; i++) {
      this.fit = compose(translate(0, TOP_STRIP), fitMatrix(this.bounds, area, this.turn, padding));
      const over = this.overflow(this.fit);
      if (over <= 0.5) break;
      padding += over;
    }
    this.write();
    this.onSettle?.();
  }

  /** Largest distance, in px, by which a marker reaches past the free area's margin under matrix m. */
  private overflow(m: Matrix): number {
    let over = 0;
    const { width, height } = this.size;
    for (const k of this.markers) {
      const [x0, y] = apply(m, k.at);
      const x = x0 + k.dx;
      over = Math.max(over, MARGIN - (x - k.width / 2), x + k.width / 2 - (width - MARGIN), TOP_STRIP + MARGIN - (y - k.height / 2), y + k.height / 2 - (height - MARGIN));
    }
    return over;
  }

  private centre(): Point {
    return [this.size.width / 2, this.size.height / 2];
  }

  private local(clientX: number, clientY: number): Point {
    const r = this.viewport.getBoundingClientRect();
    return [clientX - r.left, clientY - r.top];
  }

  /** Applies a screen-space change: midpoint `from` to `to`, zoom by `factor`, turn by `degrees`. */
  private change(from: Point, to: Point, factor: number, degrees: number): void {
    const zoom = scaleOf(this.gesture);
    const extent = { width: this.bounds.x1 - this.bounds.x0, height: this.bounds.y1 - this.bounds.y0 };
    const max = maxZoom(extent, scaleOf(this.fit), window.devicePixelRatio || 1);
    const f = Math.min(Math.max(factor, MIN_ZOOM / zoom), Math.max(max / zoom, 1));
    if (degrees !== 0) this.turnedByViewer = true;
    const c = this.centre();
    this.gesture = compose(translate(-c[0], -c[1]), gestureDelta(from, to, f, degrees), translate(c[0], c[1]), this.gesture);
    this.startMoving();
    this.write();
    this.onChange?.();
  }

  private readonly onDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this.pointers.size === 0) {
      this.moved = false;
      this.downAt = this.local(e.clientX, e.clientY);
      window.addEventListener('pointermove', this.onMove);
      window.addEventListener('pointerup', this.onUp);
      window.addEventListener('pointercancel', this.onUp);
    }
    this.pointers.set(e.pointerId, this.local(e.clientX, e.clientY));
  };

  private readonly onMove = (e: PointerEvent): void => {
    const before = this.pointers.get(e.pointerId);
    if (!before) return;
    const now = this.local(e.clientX, e.clientY);
    const ids = [...this.pointers.keys()].slice(0, 2);
    if (!ids.includes(e.pointerId)) {
      this.pointers.set(e.pointerId, now);
      return;
    }
    if (!this.moved && this.downAt && Math.hypot(now[0] - this.downAt[0], now[1] - this.downAt[1]) > TAP_SLOP) this.moved = true;
    if (ids.length === 1) {
      this.change(before, now, 1, 0);
    } else {
      // The other finger stays where it was for this event; the pair's change is a similarity.
      const other = this.pointers.get(ids.find((id) => id !== e.pointerId)!)!;
      const [a0, b0, a1, b1] = ids[0] === e.pointerId ? [before, other, now, other] : [other, before, other, now];
      const d0 = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]);
      const d1 = Math.hypot(b1[0] - a1[0], b1[1] - a1[1]);
      if (d0 > 0 && d1 > 0) {
        const turn = (Math.atan2(b1[1] - a1[1], b1[0] - a1[0]) - Math.atan2(b0[1] - a0[1], b0[0] - a0[0])) * (180 / Math.PI);
        const mid = (p: Point, q: Point): Point => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        this.change(mid(a0, b0), mid(a1, b1), d1 / d0, turn);
      }
      this.moved = true;
    }
    this.pointers.set(e.pointerId, now);
  };

  private readonly onUp = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId)) return;
    if (this.pointers.size > 0) return;
    this.release();
    if (this.moved || this.moving) this.rest();
    if (this.moved || e.type === 'pointercancel') return;
    const at = this.local(e.clientX, e.clientY);
    const last = this.lastTap;
    // Every selectable item (devices, chips, cameras, doors, windows) keeps its double tap for switching.
    const onDevice = this.onItem ? this.onItem(e) : e.composedPath().some((n) => (n as Element).classList?.contains('device'));
    if (last && e.timeStamp - last.time < DOUBLE_TAP_MS && Math.hypot(at[0] - last.at[0], at[1] - last.at[1]) < DOUBLE_TAP_PX && !onDevice) {
      this.lastTap = undefined;
      this.reset();
    } else {
      this.lastTap = { at, time: e.timeStamp };
    }
  };

  private release(): void {
    this.pointers.clear();
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('pointercancel', this.onUp);
  }

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    // A trackpad pinch arrives as wheel events with ctrlKey and small deltas.
    const perUnit = e.ctrlKey ? 0.01 : e.deltaMode === 1 ? 0.05 : 0.002;
    const p = this.local(e.clientX, e.clientY);
    this.change(p, p, Math.exp(-e.deltaY * perUnit), 0);
    clearTimeout(this.wheelTimer);
    this.wheelTimer = setTimeout(() => this.rest(), 150);
  };

  /**
   * [impl->dsn~gesture-moves-one-layer~2]
   * Writes the plan's matrix. At rest it also writes the view's turn and inverse zoom, which keep
   * names and markers upright and at constant size; while a gesture moves the plan only the
   * matrix changes, so no marker's style is recalculated per frame (they scale and turn with the
   * plan) and the plan stays one compositor layer.
   */
  private write(): void {
    const m = this.matrix();
    const style = this.world.style;
    style.transform = `matrix(${m.join(',')})`;
    if (this.moving || this.settling) return;
    style.setProperty('--turn', `${angleOf(m)}deg`);
    style.setProperty('--inv-zoom', `${1 / scaleOf(m)}`);
  }

  /** A gesture or wheel turn starts moving the plan; rest work still pending is dropped. */
  private startMoving(): void {
    this.moving = true;
    this.settling = false;
    this.settleToken++;
  }

  /**
   * The plan comes to rest. The first frame after release only repaints the plan at its final
   * scale; the markers snap to constant size and upright (and onSettle runs) in the frame after,
   * so no single frame carries both: in WebKit each costs a repaint of the plan layer.
   */
  private rest(): void {
    if (!this.moving) {
      this.onSettle?.();
      return;
    }
    this.moving = false;
    this.settling = true;
    const token = ++this.settleToken;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (token !== this.settleToken) return;
        this.settling = false;
        this.write();
        this.onSettle?.();
      }),
    );
  }
}

const prevent = (e: Event) => e.preventDefault();
