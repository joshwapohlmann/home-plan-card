/**
 * Backdrop picture under the plan in the editor: its placement (the plan's `backdrop` key, top-left
 * corner in plan cm, cm per picture pixel, turn in degrees clockwise about that corner, opacity)
 * and the picture itself, kept in this browser's IndexedDB and never sent anywhere.
 * [impl->dsn~editor-backdrop~1]
 */
import type { Point } from '../geometry.ts';
import { distance } from '../geometry.ts';
import type { Backdrop, Plan } from '../plan.ts';
import { apply, compose, rotate, scale, translate, type Bounds, type Matrix } from '../transform.ts';
import { scalePlan, setBackdrop } from './model.ts';

export interface Size {
  width: number;
  height: number;
}

/** Picture pixel to plan cm. */
export const pictureMatrix = (b: Backdrop): Matrix => compose(translate(b.at[0], b.at[1]), rotate(b.rotation), scale(b.cmPerPx));

/** The picture's corners in plan cm, clockwise from its top-left. */
export function pictureCorners(b: Backdrop, size: Size): Point[] {
  const m = pictureMatrix(b);
  return ([[0, 0], [size.width, 0], [size.width, size.height], [0, size.height]] as Point[]).map((p) => apply(m, p));
}

/** A new picture fitted into 90 % of the extent, centred, upright, half transparent. */
export function initialPlacement(size: Size, extent: Bounds): Backdrop {
  const cmPerPx = Math.min((0.9 * (extent.x1 - extent.x0)) / size.width, (0.9 * (extent.y1 - extent.y0)) / size.height);
  const cx = (extent.x0 + extent.x1) / 2;
  const cy = (extent.y0 + extent.y1) / 2;
  return { at: [cx - (size.width * cmPerPx) / 2, cy - (size.height * cmPerPx) / 2], cmPerPx, rotation: 0, opacity: 0.5 };
}

/** Placement turned by `degrees` and scaled by `factor` about the picture's centre (about its corner when its size is unknown). */
export function transformAbout(b: Backdrop, size: Size | undefined, degrees: number, factor = 1): Backdrop {
  const rotation = (((b.rotation + degrees) % 360) + 360) % 360;
  const cmPerPx = b.cmPerPx * factor;
  if (!size) return { ...b, rotation, cmPerPx };
  const half: Point = [size.width / 2, size.height / 2];
  const centre = apply(pictureMatrix(b), half);
  const offset = apply(compose(rotate(rotation), scale(cmPerPx)), half);
  return { ...b, rotation, cmPerPx, at: [centre[0] - offset[0], centre[1] - offset[1]] };
}

/**
 * The scale tool's result: the line from a to b gets `lengthCm`. Without rooms only the backdrop
 * scales, about its corner; with rooms the whole plan scales about (0, 0), backdrop included
 * (scalePlan). Returns the new plan and the line's new ends. [impl->dsn~editor-scale~1]
 */
export function scaleByLine(plan: Plan, a: Point, b: Point, lengthCm: number): { plan: Plan; a: Point; b: Point } | undefined {
  const now = distance(a, b);
  if (!(now > 0) || !(lengthCm > 0)) return undefined;
  const factor = lengthCm / now;
  if (plan.rooms.length === 0 && !plan.outdoor?.length) {
    const bd = plan.backdrop;
    if (!bd) return undefined;
    const about = (p: Point): Point => [bd.at[0] + (p[0] - bd.at[0]) * factor, bd.at[1] + (p[1] - bd.at[1]) * factor];
    return { plan: setBackdrop(plan, { ...bd, cmPerPx: bd.cmPerPx * factor }), a: about(a), b: about(b) };
  }
  return { plan: scalePlan(plan, factor), a: [a[0] * factor, a[1] * factor], b: [b[0] * factor, b[1] * factor] };
}

/** Key the picture is stored under: the dashboard view the card is on, since a plan has no id of its own. */
export const pictureKey = (path = location.pathname): string => `backdrop:${path.replace(/\/+$/, '')}`;

export interface StoredPicture {
  blob: Blob;
  name: string;
  width: number;
  height: number;
}

const DB = 'home-plan-card';
const STORE = 'pictures';

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** The stored picture, or undefined when there is none or the browser keeps no IndexedDB. */
export async function loadPicture(key: string): Promise<StoredPicture | undefined> {
  try {
    const d = await db();
    return await new Promise((resolve, reject) => {
      const req = d.transaction(STORE).objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result as StoredPicture | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

/** Keeps the picture in this browser; false when IndexedDB is unavailable (the picture then lasts until the page closes). */
export async function savePicture(key: string, picture: StoredPicture): Promise<boolean> {
  try {
    const d = await db();
    await new Promise<void>((resolve, reject) => {
      const tx = d.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(picture, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  }
}

export async function deletePicture(key: string): Promise<void> {
  try {
    const d = await db();
    d.transaction(STORE, 'readwrite').objectStore(STORE).delete(key);
  } catch {
    // nothing stored
  }
}
