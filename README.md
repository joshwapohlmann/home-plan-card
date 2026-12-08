# Home Plan Card

<img src="docs/images/icon.svg" alt="Home Plan Card icon" width="96">

> [!IMPORTANT]
> Home Plan Card is no longer developed. [Device Floorplan](https://github.com/JohnKotrolos/ha-device-floorplan) covers its features and more, and is the recommended alternative. The card stays available as it is; issues and pull requests are not followed up.

A Home Assistant dashboard card that draws a 2D floor plan of the home, with one view per topic (light, heating, security, energy), each showing its devices where they are over a colouring of the view's data.

## Features

- Four views: light with glows, heating with a heat field and thermostat chips, security with door and window states and live camera thumbnails, energy with power per device and per room.
- Heat field: temperatures spread through rooms and open doors on a 10 cm grid, fading with the distance to the nearest sensor.
- Heaters drawn against their walls, showing off, on and heating, with their thermostat's current and target temperature.
- Door and window states in every view or only in the security view, by a switch.
- Presence: a glowing frame along the walls of an occupied room.
- Tap to select, double tap or hold to switch; details in a bar on a phone and in an inspector column with history and controls on a laptop.
- Pinch, rotate and pan by touch, wheel and trackpad zoom; the plan turns itself to fit the screen.
- Labels and room names keep clear of walls, doors and windows.
- Visual editor: draw rooms by dragging or corner by corner with snapping and measured lengths, trace over a picture of the home, set the scale from one known length, place doors, windows and heaters on walls, and place devices from a list of Home Assistant's entities grouped by area.
- Follows Home Assistant's light and dark themes; runs in the browser only, with no integration and no outside network requests.

## Screenshots

The demo home, an invented apartment with simulated devices.

| Light | Heating |
|---|---|
| ![Light view: lights on with their glow](docs/images/plan-light.png) | ![Heating view: heat field and heater chips](docs/images/plan-heating.png) |
| **Energy** | **Inspector** |
| ![Energy view: power per device and room totals](docs/images/plan-energy.png) | ![Inspector with a selected thermostat](docs/images/inspector-thermostat.png) |

| Phone | Editor |
|---|---|
| ![Phone: a selected light with its action bar](docs/images/phone-light-selected.png) | ![Editor: drawing the plan and placing devices from the entity list](docs/images/editor-devices.png) |

## Privacy

The card adds no Home Assistant integration. It runs in the browser with the viewer's session, reads states and calls services through Home Assistant's `hass` object only, loads camera images through Home Assistant's camera proxy, and makes no other network request. The plan lives in the dashboard configuration, which only signed-in users can read; never put it under `/config/www`, which Home Assistant serves without login.

## Usage

### Install

<!-- [impl->dsn~github-release~2] -->

Through Home Assistant's Marketplace (Home Assistant 2026.11 or newer):

1. Settings → Marketplace → Add from link → `joshwapohlmann/home-plan-card` → Add.
2. Open "Home Plan Card" and install it; the Marketplace adds the dashboard resource `/local/community/home-plan-card/home-plan-card.js` itself, or, when dashboard resources are managed in YAML, shows the resource to add by hand.
3. Add the card: edit a dashboard, add a card, choose "Home Plan Card" and draw the plan in its editor, or paste the card YAML. For a full-screen plan, set that view's type to Panel.

By hand: download `home-plan-card.js` from the latest GitHub Release, copy it to `/config/www/home-plan/` and add `/local/home-plan/home-plan-card.js?v=1` as a JavaScript module resource; raise `v` after each update so browsers load the new file.

`/local/` is served without login: the card's code there is public, and holds nothing about the home. The plan holds the home's layout and entity ids and lives only in the dashboard configuration, which Home Assistant gives to signed-in users; never put it under `/config/www/`.

To see a plan before installing, the demo shows it on simulated entities with the same entity ids ([demo/README.md](demo/README.md), "Real plan").

The plan lives in the card's config in the dashboard YAML:

```yaml
type: custom:home-plan-card
plan:
  rooms:
    - id: living
      name: Living
      area: living_room
      polygon: [[0, 0], [500, 0], [500, 450], [0, 450]]
    - id: hall
      name: Hall
      polygon: [[0, 450], [800, 450], [800, 600], [0, 600]]
  outdoor:
    - id: balcony
      name: Balcony
      polygon: [[0, 600], [400, 600], [400, 750], [0, 750]]
  openings:
    - kind: door
      at: [250, 450]
      width: 90
      contact: binary_sensor.living_door
  devices:
    - entity: light.living
      kind: light
      position: [250, 225]
    - entity: camera.living
      kind: camera
      position: [30, 30]
      rotation: 45
```

### Plan format

Units are cm; the origin is the plan's top-left corner, x grows to the right, y downwards, so every coordinate is ≥ 0. Points are `[x, y]`.

| Key | Content |
|---|---|
| `rooms` | Rooms, none in an empty plan: `id` (`a-z 0-9 _ -`, unique), `name`, optional `area` (Home Assistant area id), `polygon` (≥ 3 points, non-zero area, no crossing edges). |
| `outdoor` | Balconies, terraces: same fields as a room; they contribute no walls. |
| `walls` | Optional explicit walls `{from, to}`. Without them, the walls are the room edges, with collinear edges that overlap or touch joined into one wall. |
| `openings` | `kind` (`door`, `window`), `at` (centre, on a wall), `width` (the whole width must fit on that wall), optional `contact` (`binary_sensor`), optional `swing` for doors: `hinge` (`start` or `end`; start is the end nearer the plan's top-left: smaller x, or smaller y on a vertical wall) and `into` (id of the room on either side the leaf swings into). Without `swing` the hinge is at the start and the door swings into a room rather than outdoors, between two rooms into the smaller. |
| `devices` | `entity`, `kind`, `position` (inside or on the edge of a room or outdoor area), optional `rotation` (degrees clockwise). One position per entity. |
| `orientation` | Optional preferred quarter turn (`0`, `90`, `180`, `270`) among turns that fit the card equally well. |

Device kinds and the entity domain each accepts: `light` (light), `scene` (scene), `climate` (climate), `temperature`, `humidity`, `power`, `energy` (sensor), `occupancy` (binary_sensor), `plug` (switch), `camera` (camera). A plug's power and energy sensors are devices of their own at the plug's position.

An invalid plan shows Home Assistant's error card with one line per problem, for example `plan.devices[3].position: lies outside every room and outdoor area`. Unknown keys are errors, so a misspelt key is reported.

Rooms and outdoor areas may share edges and corners, never area; overlaps and gaps under 0.5 cm count as touching.

### Viewing

Tabs at the top of the card choose the view; the choice is remembered per browser, and zoom and turn stay when switching.

| View | Devices | Underlay |
|---|---|---|
| Light | lights, scenes | a glow around each light that is on, in its colour (`rgb_color`, else `color_temp_kelvin`, else warm white), sized and lit by its brightness, stopping at the room's walls |
| Heating | thermostat chips (current → target), temperature and humidity chips, door and window states | the heat field, with a 16 to 26 °C legend |
| Security | camera thumbnails (96 × 54 px beside a dot at the camera, inside its room, clear of openings), every door and window in its state colour: closed green, open red, without contact or state grey | a red tint on each room with an open door or window to the outside (an outdoor area or the plan's outer boundary); interior doors do not count |
| Energy | plug and power chips in W, each room's total power under its name | a glow around each consumer, radius by the square root of its power, yellow to red |

Markers never cover room names or each other: when the view comes to rest (after a fit, a gesture or the last wheel step) and after each render, names stay and each overlapping marker moves to the first free spot sideways, then up or down, then diagonally, up to four steps of half its size, taking a spot outside its own room only when none inside is free; a marker that no longer covers its device gets a thin leader in the theme's divider colour from a dot at the device. During a gesture markers keep their places and leaders hide. A temperature and a humidity sensor at one position show as one chip (`21.4° · 48%`), and so do a plug and a power sensor (`926 W`). Rooms with an `occupancy` device whose state is `on` get a glowing frame along their walls, unfilled, in every view. Camera thumbnails refresh about every 10 s, only while the security view shows, the card is on screen and the page is visible.

Look: outer walls (a room on one side only) are drawn 20 cm wide, inner walls 12 cm; each floor has a soft shadow along its walls, fading inward over 30 cm, in a darker shade of the theme's floor colour and below the data underlay; light and energy glows, the heat field, the security tint, opening colours and the presence frame fade over 300 ms, switch at once where the system asks for reduced motion, and do not fade while the plan moves; room names and chip text stay in the theme's text colours, measured at 4.5:1 or more against floor and chip in light and dark themes.

Heat field: a 10 cm grid over the rooms; each temperature sensor and each thermostat's `current_temperature` holds its cell, every other cell settles to the mean of the neighbours it reaches; walls and closed doors cut the link, open doors and doors without a contact keep it, an open window ties its cells to the outdoor temperature (the mean of the temperature sensors in outdoor areas). Cells no source reaches stay uncoloured. The colour fades with the walking distance to the nearest sensor along the same links (full up to 2 m, linearly to a quarter at 8 m and beyond), so a room the field reaches only through doors reads as an estimate. It is computed again, 250 ms after the last change, only when a temperature or a contact changes, in a Web Worker, so a solve never stalls a gesture.

| Input | Effect |
|---|---|
| Drag (one finger or mouse) | Pans. |
| Two fingers | Pinch zooms, turning rotates, moving pans, all at once; the plan point under each finger stays under it. While the plan moves, names and markers scale and turn with it; at rest they return upright and to their size. |
| Mouse wheel, trackpad pinch | Zooms around the pointer. |
| Double tap on the floor | Resets to the best fit. |
| Tap on a device, chip, camera, door or window | Selects it: a ring (an outline on a door or window) and an action bar at the card's bottom with its name, state, Details (Home Assistant's more-info dialog; a camera's shows its stream, a door's or window's is its contact's) and Toggle for lights and switches or Activate for scenes. |
| Tap on the selected item, or on empty plan | Clears the selection. |
| Info button (top right) | Opens the legend of the current view, drawn from the same symbol table as the plan; a tap outside closes it. |

The plan turns by quarter turns to the turn that draws it largest in the card, again on every size change, leaving room for the tabs and for every device marker; a turn made by gesture holds until the reset. Doors and windows with a contact show open or closed in the heating and security views. Icons, names and colours follow the device kind, its state and the Home Assistant theme. In a panel view the card fills the view's height; elsewhere it is 4:3.

### Development

```sh
npm run build        # dist/home-plan-card.js (heat worker bundled in as text first)
npm test             # node --test, Node ≥ 22.18 (built-in type stripping)
npx tsc --noEmit     # type check
```

The demo home, a local Home Assistant with simulated devices, is described in [demo/README.md](demo/README.md).

## Documentation

- [Requirements](docs/requirements.md): what the plan must do
- [Decisions](docs/decisions.md): chosen solutions and rejected options
- [Contributing](CONTRIBUTING.md): roles, requirement workflow, stages, review
- [Research: rendering](docs/research/rendering.md): drawing, gestures, heat map and build tools compared
- [Research: editors](docs/research/editors.md): floor-plan editors and geometry libraries compared
- [Demo home](demo/README.md): local Home Assistant test instance

## Lint

`oft trace -c BLACK_AND_WHITE -v failure_summaries -t _,now docs src demo README.md`
