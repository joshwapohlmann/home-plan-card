import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NAME_MIN_SIZE, NAME_SIZE, fitName } from '../src/labels.ts';

// A deterministic stand-in for canvas measurement: every glyph is 0.6 em wide, so "Living" at
// 13 px is 6 * 13 * 0.6 = 46.8 px and at 9 px 32.4 px. Derived by hand in each expectation.
const measure = (text: string, size: number) => text.length * size * 0.6;

test('a name that fits keeps its size and line (dsn~markers-clear~3)', () => {
  assert.deepEqual(fitName('Living', 50, measure), { size: NAME_SIZE, lines: ['Living'], cut: false });
});

test('a name wider than its room shrinks to the width, down to 9 px (dsn~markers-clear~3)', () => {
  // 6 glyphs at 13 px are 46.8 px; 30 px leaves a size of 13 * 30 / 46.8 = 8.33, below 9, so the
  // name would break; at 40 px it is 13 * 40 / 46.8 = 11.11, rounded down to 11.1.
  assert.deepEqual(fitName('Living', 40, measure), { size: 11.1, lines: ['Living'], cut: false });
  // "Kids room" is 9 glyphs: 70.2 px at 13 px. At 55 px the size is 10.18, so 10.1.
  assert.deepEqual(fitName('Kids room', 55, measure), { size: 10.1, lines: ['Kids room'], cut: false });
});

test('a name that cannot shrink enough breaks at a space or hyphen into two lines (dsn~markers-clear~3)', () => {
  // At 45 px the size would be 13 * 45 / 70.2 = 8.33 < 9: "Kids"/"room" are 4 glyphs each, 21.6 px
  // at 9 px, both inside 45. The hyphen stays on the first line.
  assert.deepEqual(fitName('Kids room', 45, measure), { size: NAME_MIN_SIZE, lines: ['Kids', 'room'], cut: false });
  assert.deepEqual(fitName('Kids-room', 45, measure), { size: NAME_MIN_SIZE, lines: ['Kids-', 'room'], cut: false });
  // The break nearest the middle wins: in "Living room bath", 5 breaks, the space after "Living".
  assert.deepEqual(fitName('Living room bath', 60, measure), { size: NAME_MIN_SIZE, lines: ['Living', 'room bath'], cut: false });
});

test('a name with no break that fits is cut with an ellipsis at 9 px (dsn~markers-clear~3)', () => {
  // "Living" has no break: at 9 px one ellipsis is 5.4 px, so "Livi" (21.6) + ellipsis = 27 <= 30;
  // five letters would be 32.4 > 30.
  assert.deepEqual(fitName('Living', 30, measure), { size: NAME_MIN_SIZE, lines: ['Livi…'], cut: true });
  // 15 px leaves one letter (5.4) and the ellipsis (5.4); two would make 16.2.
  assert.deepEqual(fitName('Living', 15, measure), { size: NAME_MIN_SIZE, lines: ['L…'], cut: true });
  // No room for a letter: only the ellipsis, and nothing at all below it.
  assert.deepEqual(fitName('Living', 6, measure), { size: NAME_MIN_SIZE, lines: ['…'], cut: true });
  assert.deepEqual(fitName('Living', 0, measure), { size: NAME_MIN_SIZE, lines: ['…'], cut: true });
  // "Garden Studio" has a break but neither side fits 20 px at 9 px, so the line is cut: 13 glyphs
  // at 13 px are 101.4 px, and 20 px would leave 2.56 px, below 9; each word is 6 glyphs, 32.4 px at
  // 9 px, so the first is cut to "Ga" (2 x 5.4 = 10.8) plus the ellipsis (5.4) = 16.2 <= 20, and
  // three letters would be 21.6.
  assert.deepEqual(fitName('Garden Studio', 20, measure), { size: NAME_MIN_SIZE, lines: ['Ga…'], cut: true });
});
