# Demo home

A local Home Assistant in Docker with an invented apartment in which every room has every device the views use, kept in motion by a simulation, and a dashboard carrying `custom:home-plan-card` with the apartment's plan in a panel view. It serves testing and debugging without touching the real home.

```mermaid
flowchart LR
  home["demo/home.ts: room table"] --> gen["demo/generate.ts"]
  gen --> cfg["data/demo/config: configuration.yaml, dashboard"]
  dist["dist/home-plan-card.js"] -->|demo/start copies, content-hashed| www["data/demo/config/www/home-plan/"]
  www -->|served as /local/home-plan/| ha
  dist -.->|answers the card request of the test scripts| smoke
  cfg --> ha["Home Assistant 2026.11.2 container, 127.0.0.1:8123"]
  prov["demo/provision.ts"] -->|onboarding, areas, checks| ha
  smoke["demo/smoke.ts"] -->|headless Chrome| ha
```

## Usage

Needs Docker, Node ≥ 22.18 and `npm ci` once; `demo/smoke.ts` also needs Chrome.

| Command | Effect |
|---|---|
| `demo/start` | Deploys: builds the card, copies it into the configuration, regenerates the configuration, starts Home Assistant (restarts it when running), provisions it and checks it. |
| `LISTEN=<address> demo/start` | Also publishes the port on that address, such as the Mac's LAN address for testing on a phone (http://<address>:8123). The address is remembered in `config/demo/listen`, so later `demo/start` and `demo/reset` keep it; `LISTEN= demo/start` goes back to 127.0.0.1 only. A container published differently is recreated; its state stays in `data/demo/`. Anyone on that network reaches the demo's login page. |
| `demo/stop` | Stops the container; state stays for the next start. |
| `demo/reset` | Removes the container, moves `data/demo/` and `config/demo/credentials.json` to `data/backups/demo-<time>/`, starts afresh with a new user; the listen address stays. |
| `node demo/smoke.ts [credentials.json] <shot.png> [dashboard-path]` | Opens the dashboard in headless Chrome, fails on an error card, a missing plan entity, an exception or a console error, and, in each of the four views, on a marker overlapping a room name or another marker, or a marker moved off its device without a leader, and on room names or chip text below 4.5:1 contrast (light and dark theme, from rendered colours); writes a screenshot. `/real-plan/plan` checks the real plan. |
| `node demo/touch.ts [credentials.json]` | Touch acceptance test: synthetic two-finger pinch, rotate and pan, a second finger joining a drag, one-finger drag; fails when the plan point under a finger drifts more than 2 px, when drawn icons leave their computed positions by more than 1 px, when a tab switch moves the view, or when double tap, selection and action bar (light Toggle, thermostat and front-door Details, clearing), the legend's open and close, or the card's release and return when removed from the page misbehave. |
| `node demo/phone.ts [credentials.json] [view] [dashboard-path]` | Phone emulation (390 × 844 at device scale 3, touch, CPU slowed 6 times): frame intervals and traced main-thread work of one-finger pan, pinch and rotate, with a room temperature changed midway through pinch and rotate and a light switched midway through a pinch in the light view; fails when pinch or rotate has a p95 frame over 20 ms or any frame over 50 ms. `/real-plan/plan` measures the real plan with its first temperature sensor and first light. |
| `node demo/perf.ts [credentials.json]` | Checks that camera thumbnails load and refresh only while the security view shows, that a state change outside the plan renders nothing, that a window's change touches only that window and a room temperature only its chips and their leaders (judged by DOM mutations); reports heat field solve times and frame intervals and main-thread time of a 120-move pan over the heat field. |
| `node demo/readme-shots.ts [credentials.json] [out-dir]` | The README's images in `docs/images/`, each the card element alone from the demo home in a staged state: the four views dark on a laptop, a phone with a light selected so the action bar shows, the inspector on a selected thermostat, and the editor's full window with the Devices tool open, whose dashboard config is restored afterwards. Re-encodes each PNG as a palette under about 250 kB. |
| `node demo/screenshots.ts [credentials.json] <out-dir> [real-card.json]` | Each view in landscape, dark and light, the heating view in portrait, dark, the heating view with the legend open, the security view with a door selected and the light view mid-fade, of a staged state; with the real card config the same for the real plan (`real-*.png`). |

`demo/perf.ts`, `demo/screenshots.ts` and `demo/readme-shots.ts` pause the simulation (all automations off) and resume it at the end.

Deploying: the demo serves only what `demo/start` deployed; `npm run build` changes `dist/` and nothing that a browser on the demo loads, so work-in-progress builds stay off it. `demo/start` copies the bundle to `data/demo/config/www/home-plan/home-plan-card.<first 12 hex of its sha256>.js` and points the dashboard resource at that file, so the URL changes whenever the bundle does, and a browser holding an earlier build (Home Assistant serves `/local/` with a 31-day cache lifetime) loads the new file on its next page load. Older copies are removed on the next deploy, except the one the running Home Assistant names until its restart. The test scripts answer the card's request from the current `dist/` through DevTools request interception and disable the browser cache, so they test the working build without deploying it; the `deployed` page option in `demo/cdp.ts` loads the deployed build instead.

Open http://127.0.0.1:8123/home-plan and log in with the user and password from `config/demo/credentials.json` (mode 600, outside the checkout; it also holds a long-lived token for scripts). The scripts never print them.

`demo/start` fails when a plan entity has no state, an area gets an unexpected id, or the dashboard as Home Assistant parsed it does not carry the demo plan. The port is bound to 127.0.0.1, plus the `LISTEN` address when one is set.

## Plan editor

Both dashboards above are YAML mode, which Home Assistant does not let anyone edit. Provisioning also creates a storage-mode dashboard "Plan editor" at http://127.0.0.1:8123/plan-editor with one `custom:home-plan-card` holding the demo plan, so the card's visual editor opens from Home Assistant's edit menu. It is created through the websocket API (`lovelace/dashboards/create`, then `lovelace/config/save`) only when it does not exist; a rerun leaves its saved config alone, so edits survive `demo/start`. `demo/reset` removes it with the rest of the demo state.

## Phone views

`demo/start` also deploys three dashboards beside the panel view, each a kind of view the card sits in on a phone: `phone-masonry` and `phone-sections`, whose plan card stands below two entity cards, and `phone-tabs`, whose four views put their tabs in Home Assistant's top bar. `demo/phone.ts` and `demo/webkit.ts` tap the plan in each and check that the action bar comes on screen below the top bar; `demo/phone.ts` repeats each with an iPhone's 47 px safe area, which makes Home Assistant's top bar taller than its `--header-height` variable.

## Real plan

`demo/start` also reads a real plan's card YAML from `REAL_PLAN` (default `data/real-plan.yaml`; skipped when absent; the file is remembered in `config/demo/real-plan`, so later starts keep it, `REAL_PLAN=` drops the dashboard, and a start fails when the remembered file is missing). It converts the YAML with the Home Assistant image's own Python, then adds a package of simulated entities with that plan's exact entity ids (each a template entity over an `input_*.real_<object id>` helper, thermostats as `generic_thermostat`) and a panel dashboard "Real plan" at http://127.0.0.1:8123/real-plan; provisioning fails unless every entity of that plan has a state and the dashboard carries the plan unchanged. A small simulation switches presence, lights, contacts and loads and lets temperatures drift.

`node demo/screenshots.ts <out-dir> data/demo/real-card.json` (the file under the data directory) shoots each view of it in landscape, dark and light (`real-<view>-landscape-<theme>.png`), staged from the plan itself: first presence sensor on, lights on, first contact open, consumers drawing power.

The real plan's rooms get no Home Assistant areas in the demo; the card does not use them.

## Content

7 rooms (Living, Bedroom, Office, Hall, Kitchen, Bath, Kids) along a hallway, and a balcony. Each room is a Home Assistant area of the same id, with these entities (`<r>` is the room id):

| Kind | Entity | Built from |
|---|---|---|
| light | `light.<r>_light` | template light over `input_boolean.<r>_light_on`, `input_number.<r>_light_level` |
| scene | `scene.<r>_bright` | YAML scene: the light at full brightness |
| climate | `climate.<r>_thermostat` | `generic_thermostat` switching `input_boolean.<r>_heater` by the room temperature |
| temperature, humidity | `sensor.<r>_temperature`, `sensor.<r>_humidity` | template sensors over `input_number` helpers |
| occupancy | `binary_sensor.<r>_occupancy` | template binary sensor over `input_boolean.<r>_occupied` |
| door, window contact | `binary_sensor.<r>_door`, `binary_sensor.<r>_window` | template binary sensors, placed on the plan's openings |
| plug, power, energy | `switch.<r>_plug`, `sensor.<r>_plug_power`, `sensor.<r>_plug_energy` | template switch and sensor; energy by the `integration` sensor (kWh) |
| camera | `camera.<r>_camera` | `ffmpeg` camera looping `/config/demo-media/camera.mp4` |

The balcony has `sensor.balcony_temperature`, `sensor.balcony_humidity` and `camera.balcony_camera`. The living room's door contact sits on its balcony door; its door to the hall has none.

The camera clip is a 20 s `testsrc2` pattern that `demo/start` generates with the image's own ffmpeg, without network, on the first start.

Simulation (automations in the generated configuration):

| Every | Change |
|---|---|
| 15 s | Someone enters or leaves a random room; its light follows with a random brightness. |
| 20 s | A random plug switches off, or switches on with a new load of 5 to 2200 W. |
| 30 s | Outside temperature drifts; each room gains 0.3 °C while its heater runs and loses heat towards outside, faster with the window open; humidity drifts. |
| 45 s | A random door or window opens or closes. |

## Layout

| Path | Content |
|---|---|
| `demo/home.ts` | Room table, plan, entities, simulation, dashboard: the one place to change the demo. |
| `demo/generate.ts` | Writes `configuration.yaml` and `dashboards/home-plan.yaml`; marks every onboarding step but the user step as done in a new config. |
| `demo/provision.ts` | Creates the user through the onboarding API, areas, entity areas; removes the built-in map dashboard; runs the checks. |
| `demo/real.ts` | Simulated entities, simulation and dashboard for the real plan. |
| `demo/cdp.ts`, `demo/ha.ts` | Headless Chrome session on the dashboard over the DevTools protocol; Home Assistant REST calls with the stored token. |
| `demo/paths.ts`, `demo/paths.sh` | Where the scripts keep instance data, for the TypeScript and the shell scripts. |

## Instance data

Instance data never lives in the checkout. The scripts keep it in the XDG base directories, each under `home-plan/`: `config` is `${XDG_CONFIG_HOME:-$HOME/.config}/home-plan`, `data` is `${XDG_DATA_HOME:-$HOME/.local/share}/home-plan`, `state` is `${XDG_STATE_HOME:-$HOME/.local/state}/home-plan`, `cache` is `${XDG_CACHE_HOME:-$HOME/.cache}/home-plan`. A script's credentials argument defaults to `config/demo/credentials.json`.

| Path | Content |
|---|---|
| `config/demo/credentials.json` | The demo's login and long-lived token, mode 600. |
| `config/demo/listen` | The further address `demo/start` publishes on. |
| `data/real-plan.yaml` | A real plan's card YAML for the "Real plan" dashboard. |
| `data/demo/config/` | Home Assistant's `/config`: generated files plus its own state (`.storage`, database). |
| `data/demo/real-card.json` | The real plan converted to JSON by `demo/start`. |
| `data/eval/config/`, `config/eval/credentials.json` | A separate Home Assistant for checks that must not touch the demo. |
| `data/backups/` | Earlier demo states moved there by `demo/reset`, and earlier real plans; delete when no longer needed. |
| `state/runs/<run>/` | Evidence of one run: screenshots, logs. |
| `cache/browser/` | Headless browser profiles, one per credentials file. |

## Limits

- Cameras have no area: the `ffmpeg` camera platform takes no `unique_id`, so Home Assistant keeps no registry entry for them. Their room follows from their position in the plan.
- Helpers start from their `initial` values on every Home Assistant restart, so `demo/start` on a running demo resets the simulated states but keeps users, areas and history.
- Onboarding skips the core-configuration step on purpose: it would set up weather, radio and text-to-speech integrations that call outside services.
- After a rebuild, `demo/start` changes the resource URL's version parameter; a browser tab opened before still runs the old card until reloaded.
