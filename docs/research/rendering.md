# Home Assistant floor plan card: library research

## Verdict

Use SVG for the plan and devices, one Canvas 2D layer (or SVG filters) for the heat map, hand-written Pointer Events code for pan/zoom/rotate, a hand-written per-room inverse-distance-weighting (IDW) heat map, Lit bundled into the card, and esbuild as bundler. No gesture or heat map dependency is needed; the only runtime dependency is Lit. Fallback for gestures: `@panzoom/panzoom` (zero dependencies, no rotation, rotation added by own code).

All numbers fetched 2026-11-18 from the npm registry (`registry.npmjs.org/<pkg>`, `api.npmjs.org/downloads/point/last-week/<pkg>`), the GitHub API (`api.github.com/repos/...`) and `package.json` files in cloned card repos. Bundle sizes are own measurements (esbuild 0.28, `--bundle --minify`, `import * as m`, so tree-shaking is defeated and sizes are upper bounds).

## 1. Rendering

| Project | Rendering | Pan/zoom | Dependencies (package.json) | Bundler | Licence | Last push |
|---|---|---|---|---|---|---|
| ha-floorplan 1.2.0 | SVG file loaded into the card (1 file uses `<svg`, 2 use `createElementNS`) | touchstart in 2 files, no pan/zoom library | lit ^2.4.1, js-yaml, sval, superstruct, others | webpack | Apache-2.0 | 2026-09-13 |
| easy-floorplan 0.7.2 | SVG (6 source files with `<svg`), 1 `getContext`, no WebGL; 2D and isometric 3D by SVG | own pointer code (14 files with `pointerdown`) | lit ^3.1.0, custom-card-helpers | vite 5 | MIT | 2026-11-17 |
| houseplan-card 1.85.2 (Matysh) | SVG (33 files `<svg`, `feGaussianBlur` in 10, `radialGradient` in 4 = glow pools), 6 files `getContext`, no WebGL; per-screen plan rotation and zoom; Python integration in `custom_components` | own pointer code (51 files `pointerdown`) | lit ^3.1.3, polyclip-ts ^0.16.8 | rollup | MIT | 2026-11-17 |
| HA frontend (dev) | Lit components; map card uses leaflet 1.9.4, charts use echarts 6.1.0 | n/a | lit 3.3.3, @lit/context, leaflet, echarts | n/a | Apache-2.0 [unverified licence, not fetched] | n/a |

Source: `raw.githubusercontent.com/<repo>/<branch>/package.json`, local grep over shallow clones of the three card repos.

Platform vs dependency: SVG with ~10 room polygons and ~50 devices is ~200 DOM nodes; browsers hardware-accelerate CSS/SVG transforms on one `<g>`, so pan/zoom/rotate is a single `transform` attribute change and costs the same on a tablet as on a desktop. WebGL adds a context, shader code and a library (three.js) for no gain at this node count; no surveyed card uses it. The heat map is a raster by nature: draw it on a small canvas (e.g. 64x64 cells, upscaled with CSS and `image-rendering`/smoothing) and place it inside the same transformed group, or in an SVG `<image>` from `canvas.toDataURL()`, so it moves with the plan at no extra per-frame cost. The glow per device is an SVG `radialGradient` (no filter, cheaper than `feGaussianBlur`, which houseplan-card uses and which is the costly one on tablets).

Lit: all three Lit-based cards bundle their own copy (lit ^2 and ^3 versions in their dependencies). Lit is 6.2 kB gzip measured, so bundling costs nothing and avoids dependence on HA internals; two Lit copies coexist because each card is a self-contained custom element. Reusing HA's copy requires grabbing a base class from an HA element's prototype, a technique not documented in the HA custom card docs (`developers.home-assistant.io/docs/frontend/custom-ui/custom-card/` mentions only `loadCardHelpers()`) [unverified for current HA]. Rule: bundle Lit, because a version change inside HA then cannot break the card. Plain `HTMLElement` without Lit is possible and removes the last dependency, at the cost of hand-written reactive rendering; Lit is the established choice.

## 2. Pan/zoom/rotate

| Package | Version / date | Licence | Weekly downloads | Runtime deps (transitive) | Bundle min / gzip | Rotation | Maintenance |
|---|---|---|---|---|---|---|---|
| @panzoom/panzoom | 4.6.2 / 2026-04-02 | MIT | 681,924 | 0 | 9.7 kB / 3.7 kB | no (README example sets `rotate` via own `setStyle`) | push 2026-11-02, 34 open issues, 1 maintainer |
| panzoom (anvaka) | 9.4.4 / 2026-03-26 | MIT | 182,126 | 4 (amator, ngraph.events, wheel + 1 nested) | 17.8 kB / 7.1 kB | no | push 2026-03-30, 181 open issues |
| d3-zoom | 3.0.1 / 2026-11-03 (registry date) | ISC | 54,295,753 | 8 (d3-drag, d3-dispatch, d3-selection, d3-transition, d3-interpolate, d3-color, d3-ease, d3-timer) | 54.5 kB / 18.3 kB | no (scale + translate only) | push 2026-11-03 |
| interactjs | 1.10.28 / 2026-08-01 | MIT | 1,041,712 | 1 (@interactjs/types) | 98.6 kB / 29.7 kB | yes, gesturable `angle` (20 hits in dist) | push 2026-08-01, 95 open issues |
| hammerjs | 2.0.8 / 2016-04-22 | MIT | 2,483,430 | 0 | 21.3 kB / 7.6 kB | yes, Rotate recognizer | last real commit 2019-05-28 (GitHub API commits), 318 open issues: unmaintained |
| @use-gesture/vanilla | 10.3.1 / 2024-03-21 | MIT | 148,818 | 1 (@use-gesture/core) | 30.5 kB / 9.2 kB | pinch gesture yields distance and angle (docs: two pointers allow zooming and rotating) | push 2024-07-15, no release since 2024-03 |
| Own Pointer Events code | n/a | n/a | n/a | 0 | ~1-2 kB estimated [unverified] | yes | used by easy-floorplan and houseplan-card |

Analysis: rotation excludes @panzoom/panzoom, panzoom and d3-zoom as complete solutions; they would need the same own rotation code on top. interact.js is the only maintained package with a rotation gesture, at 29.7 kB gzip with a generic drag/drop/resize engine that is unused here. hammer.js has not had a commit since 2019 and loses to the maintenance criterion. @use-gesture/vanilla is a reasonable fit but has had no release for 20 months and its angle output still needs the transform maths. The maths for pan, wheel zoom around the cursor, and pinch with rotation is: track a Map of active pointers, on 1 pointer translate, on 2 pointers derive scale = d/d0, angle = atan2 delta, and focal point shift, then write one matrix to the `<g>`. That is ~150 lines, matching the task estimate, and is what both rotating cards do. Set `touch-action: none` on the container to stop browser gestures; the Safari trackpad gesture event (`gesturechange`) must be `preventDefault`ed, per the use-gesture docs.

Orientation: `screen.orientation` / `matchMedia('(orientation: portrait)')` change events drive the layout rotation; no library is involved.

## 3. Heat map

| Option | Version / date | Licence | Weekly downloads | Runtime deps | Bundle min / gzip | Fit |
|---|---|---|---|---|---|---|
| simpleheat | 1.0.0 / 2026-10-26 | BSD-2-Clause | 82,017 | 0 | 1.7 kB / 0.9 kB | Draws blurred points with a gradient palette on a canvas; this is a density blob, not an interpolation of temperature values; needs a mask per room |
| heatmap.js | 2.0.5 / 2016-09-05 | none declared in registry (`license` null; GitHub repo says MIT) | 91,214 | 0 | 9.2 kB / 3.2 kB | Same blob model; last commit 2017-02-02; unmaintained |
| d3-delaunay | 6.0.6 / 2026-11-03 | ISC | 47,764,747 | 2 (delaunator + robust-predicates path) | 19.3 kB / 7.1 kB | Triangulation, not value interpolation; Voronoi by room is possible but not smooth |
| d3-contour | 4.0.3 / 2026-11-03 | ISC | 34,475,149 | 2 | 9.4 kB / 3.7 kB | Iso-bands from a grid; useful for contour lines, grid still has to be computed by own IDW |
| Own IDW per room | n/a | n/a | n/a | 0 | ~1 kB estimated [unverified] | Exact fit to the requirement |

Rule: the heat map is a scalar field (temperature at sensor points), so the library must interpolate values, and none of the listed packages does; simpleheat and heatmap.js render point density. Build it: for each canvas cell, find its room (point-in-polygon, precomputed once as a cell-to-room index), compute IDW `v = sum(w_i * t_i)/sum(w_i)`, `w_i = 1/d_i^p` over only the sensors of that room, then colour through a palette lookup table and write to an `ImageData`. Per-room interpolation guarantees no bleed through walls; for rooms with one sensor the field is flat, and a distance-based gradient to the walls is optional. Wall-aware distance across rooms (geodesic through door openings) is only needed if a room has no sensor and borrows from neighbours; the cost is a BFS over the cell grid, still no library. Power glow: SVG `radialGradient` per device with `r` from watts; update only changed devices. Recompute the raster on state change only (debounced), at ~64x64 to 128x128 cells: ~16k cells x ~5 sensors is trivial work for a tablet.

Failure prevented: using simpleheat or heatmap.js directly would paint density halos that cross walls and show no temperature scale.

## 4. Build tooling

| Tool | Version / date | Licence | Runtime package deps | Notes |
|---|---|---|---|---|
| esbuild | 0.28.2 / 2026-08-08 | MIT | 0 (26 optional per-platform binary packages; npm installs one) | single-file ESM/IIFE bundle with `--bundle --minify`, TypeScript stripped natively, no type-check (run `tsc --noEmit` separately); pre-1.0 version scheme; 675 open issues, push 2026-08-09 |
| rollup | 4.68.5 / 2026-11-17 | MIT (GitHub API says NOASSERTION; registry says MIT) | 1 (@types/estree) + optional native binaries | used by houseplan-card; needs plugins (@rollup/plugin-typescript, node-resolve, terser) for this job, each a package |
| vite | 8.3.8 / 2026-11-11 | MIT | 5 direct (postcss, rolldown, picomatch, tinyglobby, lightningcss) + fsevents | used by easy-floorplan (vite 5); dev server and HMR are the benefit; library mode builds one file; largest tree; transitive count not measured |

Used by the surveyed cards: webpack (ha-floorplan), vite (easy-floorplan), rollup (houseplan-card). Rule: esbuild, because it is a single package with no plugin chain for TypeScript plus a bundled npm dependency, and the whole job is one command. Weekly downloads: esbuild 430,535,199, rollup 165,900,448, vite 281,318,367 (npm API).

## Recommendation

1. Rendering: SVG scene graph in a Lit element, one canvas/ImageData heat layer inside the transformed group, radialGradient glows. Reason: matches all three surveyed cards, no WebGL, the GPU compositor handles the single transform.
2. Gestures: own Pointer Events controller (pan, wheel zoom at cursor, two-pointer pinch and rotate, `touch-action: none`). Reason: rotation is missing from every small maintained library, and the established cards write it themselves. Second choice: `@panzoom/panzoom` for pan/zoom plus own rotation on top, 3.7 kB gzip, 0 dependencies; third: interactjs (29.7 kB, has rotation).
3. Heat map: own per-room IDW to `ImageData`, with `d3-contour` only if iso-lines are wanted later. Second choice: simpleheat per room with clipPath, accepted only if a blob look is wanted.
4. Build: esbuild plus `tsc --noEmit`. Second choice: rollup if a plugin ecosystem is needed; vite only if HMR against a dev HA is wanted.
5. Lit: bundle `lit` 3.3.x (BSD-3-Clause, 3 direct, 5 transitive packages incl. `@types/trusted-types`, 15.989 kB min / 6.2 kB gzip measured), same major as HA frontend (lit 3.3.3 in its package.json).

Runtime dependency total: 1 (lit, 5 transitive packages). Build-time: esbuild, typescript.

What would change the answer: a requirement for 3D or thousands of nodes (then WebGL via a library), a requirement for geodesic wall-aware interpolation across open doorways with sparse sensors (own BFS still, no library), or HA documenting a supported way to reuse its Lit (then drop the bundled copy).

## Unverified

- HA frontend licence and whether a custom card can reuse HA's Lit at runtime: not fetched; the custom-card doc page fetched mentions only `loadCardHelpers`.
- Own-code size estimates (~1-2 kB gesture, ~1 kB IDW) and frame-rate on tablets: not measured; no tablet available.
- Bundlephobia: API call returned errors in this shell (zsh quoting of `@` package names); sizes come from own esbuild measurement instead, over whole-namespace imports (upper bound).
- Vite transitive dependency count and install footprint: not measured; rollup/esbuild transitive counts from registry `dependencies` only.
- ha-floorplan is SVG by design (README: "map entities to SVG images"); exact pan/zoom mechanics of its touchstart code not read.
- Whether houseplan-card's 6 `getContext` files draw the heat/light layer or only export images: not read.
- hammer.js GitHub `pushed_at` shows 2026-11-12 while the commit list shows 2019-05-28 as newest on the default branch; the recent push is on another ref (not inspected).
- Download counts are npm last-week figures at fetch time; d3 numbers include use as a transitive dependency.
- Licence text of heatmap.js: registry `license` is empty; GitHub API reports MIT, not confirmed in a LICENSE file.
- Registry `time` for d3-* shows 2026-11-03 (republish of 3.0.1/4.0.3/6.0.6 versions); actual code is unchanged from earlier releases [unverified].

## Tooling gaps

None blocking. A working bundlephobia call (needs quoted URLs, done in bash not zsh) would give independent size numbers.
