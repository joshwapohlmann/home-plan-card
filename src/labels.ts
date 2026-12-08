/**
 * Fitting a room name into its room on screen: shrink, then two lines, then an ellipsis.
 * [impl->dsn~markers-clear~3]
 */

export interface FittedName {
  /** Font size in px, between NAME_MIN_SIZE and NAME_SIZE. */
  size: number;
  /** One line, or two when the name was broken; the second line may be an ellipsis cut. */
  lines: string[];
  /** The name did not fit even on two lines and was cut with an ellipsis. */
  cut: boolean;
}

export const NAME_SIZE = 13;
export const NAME_MIN_SIZE = 9;

/**
 * A name fitted to `width` px: as it is when it fits at NAME_SIZE; shrunk to fit, down to
 * NAME_MIN_SIZE; then broken at a space or hyphen into two lines; then cut with an ellipsis.
 * `measure(text, size)` is the text's width at that font size, and a glyph scales with the size.
 */
export function fitName(name: string, width: number, measure: (text: string, size: number) => number): FittedName {
  if (width <= 0) return { size: NAME_MIN_SIZE, lines: ['…'], cut: true };
  const full = measure(name, NAME_SIZE);
  if (full <= width) return { size: NAME_SIZE, lines: [name], cut: false };
  const size = Math.floor(((NAME_SIZE * width) / full) * 10) / 10;
  if (size >= NAME_MIN_SIZE) return { size, lines: [name], cut: false };
  // Two lines at the smallest size, at the break nearest the middle of the name.
  const breaks = [...name.matchAll(/[ -]/g)]
    .map((m) => m.index! + 1)
    .sort((a, b) => Math.abs(a - name.length / 2) - Math.abs(b - name.length / 2));
  for (const at of breaks) {
    const lines = [name.slice(0, at).trim(), name.slice(at).trim()];
    if (!lines[0] || !lines[1]) continue;
    if (lines.every((line) => measure(line, NAME_MIN_SIZE) <= width)) return { size: NAME_MIN_SIZE, lines, cut: false };
  }
  // Cut with an ellipsis: the longest prefix that leaves room for it.
  let lo = 0;
  let hi = name.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(name.slice(0, mid).trimEnd() + '…', NAME_MIN_SIZE) <= width) lo = mid;
    else hi = mid - 1;
  }
  return { size: NAME_MIN_SIZE, lines: [name.slice(0, lo).trimEnd() + '…'], cut: true };
}
