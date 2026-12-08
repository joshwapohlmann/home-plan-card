# Decisions

The chosen solutions for the [requirements](requirements.md) and the options each rejected; how they are built is left to the code.

## Overview

```mermaid
flowchart LR
  editor["plan editor in the card's visual editor"] -->|config-changed| config["card configuration: plan of rooms, openings, devices"]
  backdrop["backdrop picture, in the editing browser only"] -.-> editor
  registry["Home Assistant entities, areas"] --> editor
  config --> view["plan view"]
  ha["Home Assistant states"] --> view
  demo["demo home: Home Assistant container, simulated devices"] --> ha
```

Inside the plan view:

```mermaid
flowchart LR
  yaml["dashboard YAML: card config with the plan"] --> card["custom:home-plan-card"]
  ha["Home Assistant: states, services, camera proxy"] <-->|hass object only| card
  card --> layout["layout: bounds, openings, device rooms"]
  layout --> views["views: markers and chips per tab"]
  layout --> heat["heat field: 10 cm grid, relaxation"]
  views --> layers["floor SVG, underlay canvas, walls, openings and presence SVG, devices HTML"]
  heat --> layers
  input["pointers, wheel, card size"] --> view["view controller: pan, zoom, rotate, best-fit turn"]
  view -->|one CSS matrix| layers
  layers --> screen["dashboard on phone, tablet, desktop"]
```

## Plan

### Positions in the plan

`dsn~positions-in-the-plan~1`

The plan stores each device's position as coordinates in the apartment, bound to its Home Assistant entity; Home Assistant's areas group the devices by room but carry no position.

Rationale:

Decided by the owner. Rejected: placing devices at a generic spot per area, which shows the room but not where in it.

Covers:

* `feat~devices-where-they-are~1`

Needs: impl

## Views

### Demo home

`dsn~demo-home~1`

The demo home is a Home Assistant container on 127.0.0.1, configured from one room table that also generates the demo plan, with simulated devices (template entities over input helpers, changed by automations) in every room, provisioned through Home Assistant's onboarding API, so it is started, reset and stopped by script without manual steps.

Rationale:

Proposed, confirmed by the owner. Rejected: a mock of Home Assistant in the browser, which would test the card against an imitation of the frontend; Home Assistant's demo integration, whose devices do not follow the plan's rooms.

Covers:

* `feat~demo-home~1`

Needs: impl

### Demo camera

`dsn~demo-camera~1`

The demo home's cameras play sample footage stored locally with the plan; until a camera exists in Home Assistant, they are the only way to show and test the security view's camera feature.

Rationale:

Decided by the owner. The footage is a local file, since the plan contacts no outside service ([Local only](requirements.md#local-only)).

Needs: impl

## Rendering

### SVG plan with a canvas heat layer

`dsn~svg-plan-canvas-heat~1`

The card draws rooms, walls, openings and devices as SVG and the data underlay as one canvas layer inside the same transformed container, together with the device icons, in a Lit element bundled with the card by esbuild; the heat layer computes per pixel, so it alone can move to WebGL if a tablet turns out too slow.

Rationale:

Decided by the maintainer. SVG keeps shapes and text sharp at every zoom, finds the tapped device without own hit-testing and takes Home Assistant's theme through CSS; all three established 2D floor-plan cards draw SVG ([research](research/rendering.md)). Rejected: WebGL, which needs three.js or PixiJS (100 to 600 kB, a deeper tree) or own shader, text and hit-test code, and pays off only from thousands of objects or 3D; reusing Home Assistant's own Lit, which is undocumented for custom cards.

Covers:

* `feat~apartment-plan~1`
* `feat~fast-in-browser~1`
* `feat~few-established-dependencies~1`
* `feat~python-or-typescript~1`

Needs: impl

### Gestures by pointer events

`dsn~gestures-pointer-events~3`

The card's own Pointer Events code turns one pointer into a pan and two pointers into one pinch, rotate and pan transform; the mouse wheel and trackpad pinch zoom around the pointer, and a double tap on the plan outside any item resets the view; the zoom ranges from half the fitted view to 12 times it, and further capped so that the plan's layer rendered whole at the screen's pixel density needs at most 256 MB at 4 bytes per pixel.

Rationale:

Decided by the maintainer. Acceptance: an automated multi-touch test (pinch, rotate, pan and combinations with synthetic touch events in headless Chrome) keeps the plan point under each finger within 2 px; the own code meets it with 0.00 px. The 256 MB cap bounds the memory of an engine that renders the moving layer whole; measured on an 8 GB Mac (Chrome 157 on Metal, WebKit 27.2), both engines render it in tiles and their memory stayed flat from 1 to 12 times the fit, while the uncapped real plan would need 2.2 GB rendered whole; the cap allows about 3.5 CSS pixels per cm, about 4 times the fit on a laptop. Rejected: interact.js 1.10.28, the only maintained gesture library with rotation, which failed the same test with errors of 80 to 224 px, since it handled the two touches as separate drags and never started a gesture, and added 97 kB to the bundle; @panzoom/panzoom, which has no rotation; hammer.js, unchanged since 2019 ([research](research/rendering.md)).

Covers:

* `feat~rotate-and-zoom~1`

Needs: impl

### Gestures move one layer

`dsn~gesture-moves-one-layer~2`

While a gesture or the mouse wheel moves the plan, only the transform of the plan's container changes, on a layer kept for the card's lifetime, so markers and room names scale and turn with the plan and state changes wait; in the frame after release the rest work runs at once (markers back upright and at constant size, decluttering and leaders, the waiting renders), so the plan is repainted sharp once.

Rationale:

Decided by the maintainer. Measured on an emulated phone in Chrome (390 × 844 at device scale 3, touch, CPU slowed 6 times, `demo/phone.ts`): keeping every marker upright on each frame cost 15.2 ms of main-thread work per pinch move and 17.8 ms per rotate move; one moving layer costs 7.4 and 6.6 ms. Measured in WebKit on the Mac (`demo/webkit.ts`, iPhone viewport, synthetic pointer events), since Safari on the iPhone is a main target: pinch p95 from 241 to 18–21 ms and rotate from 126 to 18–20 ms; one repaint of the plan after release remains, 30–95 ms, and 65–126 ms when a state change waited during the gesture, whatever triggers it. Rejected: upright markers during the gesture, which made pinch and rotate sluggish; spreading the rest work over several frames, which in WebKit repaints the whole plan once per step (restyle 40–97 ms, then decluttering 28–46 ms); creating the layer when a gesture starts, which rasterised the whole plan in the first frame (53–109 ms); no repaint at rest, which leaves the plan blurred after a zoom and markers scaled with it; a bitmap cache of the plan per zoom step, which makes each repaint cheaper but not fewer, and adds visible steps between zoom levels, held back unless the owner still feels the repaint. In WebKit a rotate still starts with one frame of 59 to 63 ms holding at most 2 ms of the card's work, against 40 to 259 ms before this decision. Limit: WebKit on a Mac is several times faster than an iPhone, and synthetic pointer events leave Safari's own touch handling unmeasured; a test on a real iPhone judges it.

Covers:

* `feat~fast-in-browser~1`

Needs: impl

### Heat solve in a worker

`dsn~heat-solve-in-worker~1`

The heat field is solved in a Web Worker bundled into the card's single file and started without a network request; where no worker runs, it is solved on the main thread; only the newest request's result is drawn, and a result arriving during a gesture is drawn at rest.

Rationale:

Decided by the maintainer. Measured on the emulated phone above: a solve on the main thread inside a gesture took 329 ms, and deferred to the end of the gesture it still gave frames of 300 to 316 ms; in the worker no frame exceeds 50 ms, once drawing the result (44 ms) waits for rest. Rejected: the solve on the main thread, deferred or not; a worker as a separate file, which adds a second file to install and a request. Limit: measured in emulation only, not on a real phone.

Covers:

* `feat~fast-in-browser~1`

Needs: impl

### Orientation by best fit

`dsn~orientation-best-fit~1`

The card turns the plan by 0, 90, 180 or 270 degrees to the turn that draws it largest in the card's current size, measured again whenever the card's size changes; a turn the viewer makes by gesture holds until the view is reset.

Rationale:

Decided by the maintainer. The card's size follows the screen's orientation and the dashboard layout, so fitting to the card covers both. Rejected: the screen orientation API, which ignores the card's place in the dashboard. A plan file may name a preferred turn among equally good fits, since a portrait plan fits a landscape card equally at 90 and 270 degrees.

Covers:

* `feat~screen-orientation~1`

Needs: impl

### Look

`dsn~appealing-look~2`

The plan draws like an architect's plan in Home Assistant's theme: outer walls thicker than inner walls; each room's floor with a soft shadow along its walls; changes of state (light and energy glows, opening colours, the presence frame, a redrawn underlay) switching at once, without a transition; room names at a contrast of at least 4.5:1 against the floor and chip text against its chip, in light and dark themes.

Rationale:

Decided by the maintainer. A review on a phone found the visualisation acceptable and asked for an unfilled presence frame, a legend and clear opening colours, which the stage before this decision delivered; what still reads as a schematic is walls of one weight, flat floors and states that switch without transition. Measured in WebKit on the Mac (`demo/webkit.ts`, iPhone viewport): a light switched at rest while its glow faded on a layer of its own still cost 66 to 114 ms per frame through the fade, since WebKit repaints the plan on every frame of a transition. Rejected: fading state changes over about 300 ms, for that cost; floor textures or photographs, which compete with the data underlays; 3D or isometric drawing (see the SVG decision); an own colour palette, which departs from Home Assistant's theme. The contrast is measured; the look as a whole is judged on a phone.

Covers:

* `feat~appealing-look~1`

Needs: impl

### Presence frame

`dsn~presence-frame~2`

A room whose occupancy, motion or presence sensor is on gets a glowing frame along its walls, unfilled, in every view and above the data underlay.

Rationale:

Decided by the maintainer; the owner asked for a highlight or frame. Rejected: a tint of the room, which reads as a light switched on.

Covers:

* `feat~presence-highlight~1`

Needs: impl

## Views

### View tabs

`dsn~view-tabs~1`

The card shows one view at a time, chosen by tabs in the card (light, heating, security, energy) and remembered per browser; each view shows only its device kinds and its underlay, the presence frame shows in all.

Rationale:

Decided by the maintainer. Rejected: one card per view on separate dashboard views, which repeats the plan in the configuration four times and loses the zoom and turn when switching.

Covers:

* `feat~views-by-topic~1`

Needs: impl

### View contents

`dsn~view-contents~3`

Light: lights and light scenes. Heating: thermostats with target and current temperature, temperature and humidity sensors as one value chip per position, door and window contacts and open-window detection. Security: every door and window drawn in its state colour, closed green, open red, unknown or without contact neutral grey, in every view when the card option `openings_in_all_views` is true (default true, a switch in the card's visual editor), and cameras as live thumbnails refreshed from Home Assistant while the view is visible. Energy: plugs and power sensors as one chip with the power in W, and each room's total beside its name.

Rationale:

Decided by the maintainer.

Covers:

* `feat~light-view~1`
* `feat~heating-view~1`
* `feat~security-view~1`
* `feat~energy-view~1`
* `feat~opening-states~2`

Needs: impl

### Underlay per view

`dsn~underlay-per-view~1`

The canvas underlay shows per view: light, a glow around each light that is on, in its colour, sized by its brightness and held back by walls; heating, the heat field; security, a red tint on each room with an open door or window to the outside (an outdoor area or the plan's outer boundary), while interior doors stay out of it; energy, a glow around each consumer sized by the square root of its power, from yellow to red, held back by walls like the light glow.

Rationale:

Decided by the maintainer.

Covers:

* `feat~data-underlay~1`

Needs: impl

### Heat field

`dsn~heat-field~2`

The heating underlay solves a steady heat spread on a 10 cm grid: each temperature sensor fixes its cell, and so does each thermostat's current temperature, at its device position or, for a thermostat carried by a heater, at the centre of the heater's drawn shape inside its room, walls and closed doors block, open doors and doors without a contact pass, an open window pulls its cells toward the outdoor temperature when an outdoor sensor exists; cells no sensor reaches stay uncoloured, and the colour fades with the walking distance to the nearest sensor (full up to 2 m, a quarter of its strength from 8 m), so a room the field only reaches through doors shows that its value is an estimate; colours run from blue at 16 °C over green at 21 °C to red at 26 °C with a legend; it is recomputed when a temperature or contact changes.

Rationale:

Decided by the maintainer. A relaxation over the grid gives the smooth spread between sensors that stops at walls, which plain distance weighting cannot. Rejected: per-room inverse distance weighting, which colours each room on its own and ignores open doors.

Covers:

* `feat~heat-spread~1`

Needs: impl


## Platform

### Card only

`dsn~card-only~1`

The solution is one dashboard card and no Home Assistant integration: it runs in the browser with the viewer's session, reads states and calls services through the `hass` object only, makes no network request beyond Home Assistant's own (states, services, camera images), and keeps its plan in the card's configuration, which only signed-in users can read.

Rationale:

Decided by the maintainer. No code runs with Home Assistant's rights, so the card cannot reach more than the viewer can. Rejected: a Python integration, which would run inside Home Assistant with access to every device; a plan file under `/config/www`, which Home Assistant serves under `/local/` without login.

Covers:

* `feat~local-only~1`
* `feat~data-from-home-assistant~1`

Needs: impl

### Instance data in XDG directories

`dsn~instance-data-xdg~1`

The project's scripts keep instance data in the XDG base directories under `home-plan/`: configuration and secrets (the demo's login, mode 600, and its listen address) in `$XDG_CONFIG_HOME`, data the project owns (a real plan used for testing, its backups, the demo Home Assistant's configuration and database) in `$XDG_DATA_HOME`, run evidence (screenshots, logs) in `$XDG_STATE_HOME`, and regenerable files (browser profiles) in `$XDG_CACHE_HOME`, each defaulting as the XDG specification says (`~/.config`, `~/.local/share`, `~/.local/state`, `~/.cache`) and overridable through those variables; the checkout holds no `local/` folder.

Rationale:

Decided by the maintainer. A file ignored by git inside the checkout still leaks with one `git add -f` or a copied folder, and the plan carries the home's footprint. Rejected: keeping `local/` ignored by git, for that leak.

Covers:

* `feat~instance-data-outside~1`

Needs: impl

### Releases on GitHub for the store

`dsn~github-release~2`

The project is a public GitHub repository; a tag `v<version>` makes a GitHub Actions workflow build the card with `npm ci && npm run build` and attach `dist/home-plan-card.js` to a GitHub Release of that tag, and Home Assistant's Marketplace installs the card from the latest release, added from a link as a repository of type Dashboard; the manifest `hacs.json` names the file, hides the default branch and sets the minimum Home Assistant version, and a second workflow runs the Marketplace's validation action (`hacs/action`, category `plugin`) on every push and daily; the built card is never committed.

Rationale:

Decided by the maintainer. Since Home Assistant 2026.11 the former HACS ships in core as the Marketplace (Settings → Marketplace); it keeps the publisher side of HACS: the `hacs.json` manifest, the `plugin` category, the `hacs/default` catalog and the `hacs/action` validator. It reads only public GitHub repositories and takes a card's file from the latest release's assets before the repository's root or `dist/`, and serves it under `/local/community/<repository>/` (contributors.home-assistant.io, Marketplace, Dashboard guide). A release built from the tagged source cannot drift from it. Rejected: a committed root build, which can fall out of step with `src/` at a tag; a private repository, which the store does not read. Nothing about a real home is in the repository: the demo and the tests use the invented demo home, and a user's plan lives in the dashboard configuration.

Covers:

* `feat~install-through-store~1`

Needs: impl

## Interaction

### Selection with action bar

`dsn~selection-action-bar~3`

A tap on a device, a value chip, a camera, a door or a window selects it: it gets a highlight ring or outline, and on a card narrower than 900 px or taller than wide an action bar at the card's bottom edge shows its name, its state, a details button that opens Home Assistant's more-info dialog, and a toggle or activate button for lights, switches and scenes; a tap on empty plan clears the selection, and so does a tap on the selected item when no second tap follows within the double-tap interval. Such a card is at most as tall as the visible window below Home Assistant's top bar and keeps the bar's row below the plan at all times, with a hint to tap an item while nothing is selected, so the plan fits above the bar and does not refit when a selection starts or ends; in a panel view the card fills exactly that window, its tabs and the bar's row included, with the plan taking the height the other rows leave; a selection scrolls the page by the least amount that brings the whole card, its action bar included, on screen.

Rationale:

Decided by the maintainer. The height limit and the scroll exist because on a phone a card taller than the window put the bar below the screen and a swipe over the plan pans the plan instead of the page. Rejected: a tap that toggles a light at once, which leaves no way to its details and makes doors and windows unreachable; one finger scrolling the page and two moving the plan, as embedded maps do, which changes every gesture the touch tests accept; a bar fixed to the screen, which CSS places against the nearest transformed or contained ancestor in the dashboard instead of the screen. On a wider landscape card the inspector takes the action bar's place ([Inspector](#inspector)).

Covers:

* `feat~select-and-details~1`
* `feat~action-bar-in-view~2`

Needs: impl

### Inspector

`dsn~inspector~1`

On a card at least 900 px wide and wider than tall, a column of 320 px at the card's right edge shows the selection and the plan fits into the remaining width: the item's name, room, state and when it last changed, its kind's attributes (a light's brightness and colour, a thermostat's current and target temperature, mode and action, a sensor's values, a plug's power, an opening's contact), a larger live image for a camera, the last 24 hours of its main value as a line from Home Assistant's history, controls for its settings (a light's brightness and, where the light supports it, its colour; a thermostat's target temperature and mode), and the same toggle, activate and details buttons as the action bar, details reaching every other setting; with nothing selected the column asks to select an item and keeps its width, so the plan does not move when a selection starts or ends.

Rationale:

Decided by the maintainer. A fixed column keeps the plan's size and fit stable across selections. Rejected: embedding Home Assistant's own more-info content, which is undocumented for custom cards; opening the more-info dialog on selection, which covers the plan; a panel overlaying the plan, which hides part of it; a column that appears only with a selection, which refits the plan on every tap.

Covers:

* `feat~details-beside-plan~1`

Needs: impl

### Hold or double tap to switch

`dsn~hold-to-switch~2`

A pointer held on an item for 500 ms, moving less than 10 px, or two taps or clicks on the same item within the double-tap interval of the gesture code (350 ms, 30 px), act on it: an entity Home Assistant can switch on and off (lights, switches and plugs, fans, input booleans, climate entities between off and their previous mode) is switched and a scene is activated, both without changing the selection, except that the first tap of a double tap selects an unselected item; any other item opens its settings, in the inspector where the card shows one and otherwise in Home Assistant's more-info dialog; a ring filling around the marker from 150 ms shows a hold coming, the device vibrates briefly where the browser supports it, and the browser's own context menu is suppressed on the plan.

Rationale:

Decided by the maintainer. The 10 px tolerance keeps a hold apart from the start of a pan, which the gesture code begins on movement; the ring tells the viewer a hold is under way before it acts. A double tap on an item is free, since the view resets only on a double tap outside items. Rejected: switching on a single tap, which the selection decision rejects.

Covers:

* `feat~hold-to-switch~1`
* `feat~double-click-to-switch~1`

Needs: impl

### Markers clear of the drawing

`dsn~markers-clear~3`

At every rest the device markers and value chips are placed in screen space so that each box keeps 2 px from every wall as drawn, every door and window with its swing, every room name and every other marker: a marker stays at its position when that spot is free, otherwise takes the nearest free spot inside its own room or outdoor area, searched outward in steps of half its size up to the room's extent, and when its room has none, the free spot outside the plan's outline nearest to its position by straight-line distance, within the part of the card that shows the plan; with no such spot either, the spot inside its room that overlaps least; a marker more than half a pixel from its position keeps a leader line to a dot at its position. A marker not yet laid out keeps its position until it has a size, and every search is bounded. Room names stay inside their room: at rest a name that does not fit the room's inner width shrinks down to 9 screen pixels, then breaks at a space or hyphen into two lines, and only then is cut with an ellipsis.

Rationale:

Decided by the maintainer. The placement before this decision kept markers off room names and off each other only, within four steps of their position, so markers covered walls, doors and windows. It runs in the rest frame of [Gestures move one layer](#gestures-move-one-layer), so its cost counts against that frame. Rejected: shrinking markers until they fit, which makes them unreadable on a phone; hiding a marker that does not fit, which drops a device from the view; placing labels by a force simulation, which moves every marker on every rest and needs several iterations per frame.

Covers:

* `feat~labels-clear-of-plan~1`

Needs: impl

### Heaters on walls

`dsn~heaters-on-walls~3`

The plan lists heaters beside the openings, each with its centre on an edge of a room, its width along that edge, the room it stands in and optionally a climate entity; the card draws every heater in every view as a radiator against the wall inside its room, 25 cm deep and at least 12 screen pixels deep at rest, showing its entity's state in every view: off (or no entity, or unavailable) as an outline in the walls' colour, on and not heating as an outline in the warm end of the heat scale, heating filled in that colour; a heater with an entity is selected and switched as that thermostat by a tap anywhere on its drawn shape and the 44-pixel hit area around it on its room's side, and in the heating view it also carries the thermostat's chip (current and target temperature, as for a thermostat device), anchored at the centre of the heater's shape and placed by [Markers clear of the drawing](#markers-clear-of-the-drawing) with the heater's own shape, the walls and the openings as obstacles, so it lands in free space in the room with a leader to the heater; an optional `label` point in the heater's entry fixes the chip's anchor instead, set in the editor by dragging the chip, its entity counting as placed, and one without an entity is drawing only; the editor places a heater by tapping a room's edge from inside the room, sizes it by dragging along the edge, slides it along the edge and attaches an entity from the entity picker.

Rationale:

Decided by the maintainer. Radiators stand against walls, mostly under windows, so format and editor reuse the openings' placement on an edge. A radiator drawn at its real 10 cm depth measured a few screen pixels at a phone's fit and reacted only on its lines, and its state showed only in the heating view; the drawn depth is a symbol, as door swings are. Rejected: a heater as a device without an entity, which breaks the device's binding to an entity ([Positions in the plan](#positions-in-the-plan)); placement anywhere in a room, which leaves a radiator standing free of its wall; heaters as heat sources of the heat field, which needs their output; a heater's thermostat reading enters the field as a sensor ([Heat field](#heat-field)).

Covers:

* `feat~heaters-in-plan~3`

Needs: impl

### Legend behind info button

`dsn~legend-info-button~2`

The view tabs and the info button share one row without overlapping: on a narrow card the tabs show icons only, with the selected tab's name; an info button in the card's corner opens a legend of the current view: every device icon, chip, colour scale, the presence frame, opening colours and leader lines, generated from the same table that draws them; it is closed by default and closes on a tap outside.

Rationale:

Decided by the maintainer. Generating the legend from the drawing's own table keeps it complete when a symbol is added.

Covers:

* `feat~symbol-legend~1`

Needs: impl

## Editor

### Editor in the card's visual editor

`dsn~editor-visual-editor~1`

The plan editor is the card's own visual editor, which Home Assistant opens when a user edits the card in a dashboard: it edits the `plan` of the card configuration and reports every change to Home Assistant as a configuration change, so Home Assistant's save, cancel, preview and YAML view work as for any card; drawing happens in a full-window view over the dialog, opened by a Draw button in the dialog's column and at once for an empty plan, and closed by Done back to the dialog, whose column shows the plan's rooms, devices, unplaced entities and problems.

Rationale:

Decided by the maintainer. Home Assistant 2026.11.2 still asks a card for its editor and stub configuration and saves what the editor reports (checked in its frontend bundle). Only users who may edit dashboards reach it, which suits an editor of the home's layout. Home Assistant gives a card's editor a column 490 px wide beside its preview, at 1280 × 800 with a mouse and at 1180 × 820 by touch (measured on 2026.11.2), too narrow to draw in; easy-floorplan's canvas there measured 470 × 282 px. Rejected: drawing in the dialog's column; easy-floorplan 3.2.0 as the editor (tested: lengths in its own units, walls drawn apart from rooms, no list of unplaced entities, its entity field unusable in the column, 237 kB gzip against the card's 28 kB, and no heat field, topic views or legend in its card); an editing mode inside the card that writes the dashboard itself, which bypasses Home Assistant's save and cancel, can overwrite a concurrent edit and fails for dashboards kept in YAML; a separate panel, which needs an integration ([Card only](#card-only)).

Covers:

* `feat~plan-editor~1`

Needs: impl

### Editor writes the plan format

`dsn~editor-plan-format~1`

The editor reads and writes the plan format the card already shows (rooms and outdoor areas as polygons in cm, walls from room edges, openings on walls, devices at positions), and keeps the plan valid by the card's own validation, marking a problem where it is drawn; a plan written by hand opens in the editor, and opening and saving it without a change leaves it as it was.

Rationale:

Decided by the maintainer. One format means the existing plan needs no conversion, so the migration is a check that the editor reaches it. Rejected: walls as the primary shape with rooms derived from them, which most drawing tools use but which would change the format and every part of the card that reads it.

Covers:

* `feat~editor-same-result~1`

Needs: impl

### Drawing rooms

`dsn~editor-drawing~2`

A room is drawn by dragging a rectangle, or corner by corner for any other shape, closed only by tapping its first corner, with a button to take back the last corner; while drawing, corners and edges snap to the corners and edges of other rooms within 12 screen pixels, angles snap to multiples of 90 degrees unless the snap is switched off, a snapped edge takes its neighbour's coordinates exactly, and free coordinates round to whole centimetres; the room's lengths show in metres while it is drawn or changed, a 1 m grid and a scale bar lie under the plan, and an empty plan names the first step. A drawn room is changed by dragging its corners and edges, by typing an edge's length, or by adding a corner on an edge; a shared corner or wall moves in every room that shares it. Doors and windows are placed by tapping a wall, sized by dragging along it, and later slid along their wall. Every action can be undone and redone; tools sit in a toolbar, handles are at least 44 pixels for touch, and nothing depends on hovering or on a keyboard.

Rationale:

Decided by the maintainer. Snapping to neighbours rather than to a grid gives the shared wall without the user aligning it, and exact coordinates are what the card's wall joining needs (touching within 0.5 cm). Lengths in metres and a typed length let the owner draw from measurements, such as a room's measured width. Closing only on the first corner keeps a shape with more corners from closing early, which an automatic close at the last right angle did on its sixth tap. Rejected: a fixed grid alone, which aligns rooms only when their sizes are multiples of it; free drawing with a later clean-up step, which leaves gaps the owner has to find.

Covers:

* `feat~editor-walls-align~1`

Needs: impl

### Backdrop picture

`dsn~editor-backdrop~1`

A picture chosen from the editing device's files shows under the plan in the editor, with its own opacity, moved, turned and scaled to fit; it is kept in that browser's storage and never uploaded, and the plan keeps only its placement (key `backdrop`: position, scale, rotation, opacity), so loading the same picture again on another device puts it in place.

Rationale:

Decided by the maintainer. A robot-vacuum map or scan shows the home's layout, which stays out of anything Home Assistant serves; the backdrop is needed only while editing. Rejected: storing the picture in Home Assistant or in the card configuration, which puts the layout picture into data shared with every dashboard user, or into files Home Assistant may serve.

Covers:

* `feat~editor-trace-image~1`

Needs: impl

### Scale from one length

`dsn~editor-scale~1`

A scale tool draws a line between two points, on the backdrop or on the plan, and asks for its real length; before rooms exist it sets the backdrop's scale, afterwards it scales the whole plan, backdrop placement included, so the line has that length.

Rationale:

Decided by the maintainer. Rejected: entering a scale as cm per pixel, which the owner has to work out from a map.

Covers:

* `feat~editor-scale~1`

Needs: impl

### Entity picker

`dsn~editor-entity-picker~2`

A side list shows the entities of the kinds the card can show, from Home Assistant's entity, device and area registries, grouped by area with the selected room's area first, filtered by kind and text; placed entities are marked and the unplaced ones counted; an entity is placed by dragging it onto the plan or by tapping it and then the spot, its kind preset from its domain and device class. The list belongs to the Devices tool; the dialog column's count of unplaced entities and the empty plan's first-step hint each carry a button that opens the full-window view with the Devices tool chosen, and the toolbar's Devices button shows the count of unplaced entities.

Rationale:

Decided by the maintainer. Grouping by Home Assistant's areas uses what the owner already set up, and the unplaced count shows what is still missing. Rejected: typing entity ids, which is what the editor replaces.

Covers:

* `feat~editor-entity-picker~1`

Needs: impl
