# Research: floor-plan editors

Floor-plan editors for Home Assistant and in the browser, and geometry libraries for snapping and polygon operations; fetched 2026-11-18, release dates at month resolution from shields.io badges.

## Overview

```mermaid
flowchart LR
  ha["Home Assistant editors: cards and integrations"] --> models["drawing models"]
  web["browser plan editors"] --> models
  models --> poly["rooms as polygons: snap corners to neighbours"]
  models --> walls["walls as segments: rooms derived"]
  libs["geometry libraries"] --> poly
```

## Comparison

### Home Assistant

| Project | Edited in the UI | Stored | Last release | Licence | Evidence |
|---|---|---|---|---|---|
| easy-floorplan (nicosandller), card | walls, doors and windows snapping to walls, furniture, devices; rooms by press-drag rectangle or clicked polygon, corners snapping to wall corners and other rooms; undo, copy, nudge; backdrop PDF or image with two-point scale; plan check with Join, Remove, Trim | card configuration; the tracing backdrop is not saved | Oct 2026 | MIT | fielded |
| House Plan (Matysh), integration, panel, cards | rooms drawn or from an image, linked to areas, devices auto-placed; imports Sweet Home 3D, easy-floorplan, picture-elements | Home Assistant server | Nov 2026 | MIT | fielded |
| Floorplan Studio (tinkersoder), app and card | backdrop with opacity, scale, rotation, lock; polyline walls, grid and 15° snap; rooms as polygons mapped to areas; entity search | browser IndexedDB, exports ha-floorplan or picture-elements YAML | Aug 2026 | MIT | fielded |
| Device Floorplan (JohnKotrolos), integration and card | measure step, room pins, devices auto-placed and marked approximate until confirmed | server | Nov 2026 | MIT | fielded, public beta |
| HA Interactive Floorplan (Padraiggg) | entities dragged onto a photo, polygon light zones | card configuration, image as base64 inside it | Apr 2026 | MIT | fielded |
| HomeLayout (florisheyvaert), integration and panel | rooms of any shape, furniture, entity browser | server | Mar 2026 | MIT | fielded |
| neonplan3d (Mastershort), integration | 2D editor rendered as 3D, a tablet quality level | server, restore points | Nov 2026 | MIT | fielded |
| ha-floorplan (ExperienceLovelace) | nothing graphical: SVG drawn in Inkscape, ids mapped in YAML | SVG file and YAML | Apr 2026 | Apache-2.0 | fielded |
| picture-elements, Home Assistant core | elements dragged in the card preview | card configuration, CSS percentages over an image | with core | Apache-2.0 | fielded |
| floor3d-card (adizanni) | card options only, model from Sweet Home 3D | OBJ or GLB file and YAML | Apr 2023 | MIT | fielded, unmaintained |

Reported pitfalls: House Plan declares its editors desktop-first with touch best effort (docs/TOUCH-SUPPORT.md); Device Floorplan fitted a portrait image into a 97 × 235 px editor on a landscape screen (discussion 16), so fitting needs a minimum scale.

### Browser plan editors

| Project | Model | Snapping and placement | Scale | Status | Evidence |
|---|---|---|---|---|---|
| Sweet Home 3D | walls as chained segments; rooms by corners or double-click in a closed area | doors dropped on a wall orient and size to it; 15° magnetism | line of known length on the background | version not fetched | fielded |
| OpenCalque | walls joined at any angle; rooms found from walls | openings cut walls and follow them; a drawing check finds unclosed rooms, doubled walls, doors off walls | one known distance on a PDF or picture | repository not checked | fielded |
| openPlan3D (laanlabs) | walls, rooms detected | grid, guides, alignment | not stated | MIT, no releases | fielded |
| Floorspace.js (NREL) | spaces as polygons, rectangle and polygon tools, union on overlap, eraser cuts | edge snap constrains one dimension | image moved and scaled by hand | Jun 2018, licence unidentified | fielded |
| react-planner (cvdlab) | walls between vertices | point, line, segment, grid, guide snaps, each with radius and priority | not found | MIT, last commit Nov 2019 | unmaintained |

Common patterns: a room tool with a drag for rectangles and clicks for polygons, closed by tapping the first point; doors dropped on the nearest wall, then slid; scale by two points and a typed length; a check pass for near-miss joins and duplicates.

### Geometry libraries

| Package | Version | Licence | min+gzip | Last publish |
|---|---|---|---|---|
| polygon-clipping | 0.15.7 | MIT | 9.8 kB | Dec 2023 |
| polyclip-ts | 0.16.8 | MIT | 15.4 kB | Dec 2024 |
| @flatten-js/core | 1.6.15 | MIT | 22.8 kB | Oct 2026 |
| clipper2-js | 1.2.4 | BSL-1.0 | 19.5 kB | Jan 2024 |
| robust-predicates | 3.0.3 | Unlicense | 7.3 kB | Mar 2026 |
| flatbush | 4.7.0 | ISC | 2.9 kB | Oct 2026 |

Point-on-segment snapping needs no library; a library pays off only for polygon union and difference.

### Hands-on: easy-floorplan 3.2.0

Tested 2026-11-18 on Home Assistant 2026.11.2, release asset of 2026-10-31, by mouse in Chrome at 1280 × 800 and by touch in Chrome and WebKit at 1180 × 820; evidence class demonstrated.

| Point | Result |
|---|---|
| Drawing | walls, areas, doors, windows and devices drawn and saved by mouse and by touch in both engines |
| Dialog | Home Assistant gives a card editor a 490 px column beside the preview; the canvas there is 470 × 282 px, 475 × 110 with a side panel open; a full-window Expand mode exists |
| Units | its own (door 60, wall 8, grid 20); two-point scaling works in those units, not in real lengths |
| Shared walls | exact with the default grid snap of 20; with snap off, coordinates such as 99.99999999999989 and 297.638, and two adjoining areas merged; walls do not follow areas |
| Entities | Home Assistant's own entity selector; no list of unplaced entities; the field had zero size in the dialog column |
| Tracing | an image under the canvas with opacity, size and position, not saved to the configuration; PDF backdrops load pdf.js from jsDelivr |
| Card | plan, devices, presence ripples, opening states, orientation; no heat spread, no topic views, no legend; quarter turns only |
| Size | 879,508 bytes minified, 236,694 gzip |
| Health | no console error or crash in any run |

## Unverified

- Exact release dates; forum threads (refused or timed out); the licences of Sweet Home 3D, OpenCalque, Pascal Editor and Floorspace.js; of the editors only easy-floorplan was used hands-on.

## Sources

github.com/nicosandller/easy-floorplan (README, docs/editor.md, docs/elements.md), github.com/Matysh/houseplan-card, github.com/tinkersoder/floorplan-studio, johnkotrolos.github.io/ha-device-floorplan, github.com/Padraiggg/Padraigggs-ha-interactive-floorplan, github.com/florisheyvaert/HomeLayout, github.com/Mastershort/neonplan3d, github.com/ExperienceLovelace/ha-floorplan, home-assistant.io/dashboards/picture-elements, github.com/adizanni/floor3d-card, sweethome3d.com/userGuide.jsp, opencalque.com/about, github.com/laanlabs/openPlan3D, openstudiocoalition.org/floorspace.js/docs, github.com/NREL/floorspace.js (snapping-thoughts.md), github.com/cvdlab/react-planner (src/utils/snap.js), github.com/furnishup/blueprint3d; package data from img.shields.io (npm, bundlejs, github badges).
