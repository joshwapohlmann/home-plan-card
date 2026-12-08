# Requirements

What the apartment's floor-plan dashboard in Home Assistant must do; the choice of solution and its build are left to the decisions.

## Overview

```mermaid
flowchart TB
  plan["feat: Apartment plan"]
  plan --> views["feat: Views by topic"]
  views --> light["feat: Light view"]
  views --> heat["feat: Heating view"]
  views --> sec["feat: Security view"]
  views --> energy["feat: Energy view"]
  plan --> placed["feat: Devices where they are"]
  plan --> underlay["feat: Data underlay"]
  underlay --> spread["feat: Heat spread"]
  plan --> presence["feat: Presence highlight"]
  plan --> orient["feat: Screen orientation"]
  plan --> gestures["feat: Rotate and zoom"]
  plan --> look["feat: Appealing look"]
  plan --> fast["feat: Fast in the browser"]
  plan --> local["feat: Local only"]
  plan --> hadata["feat: Data from Home Assistant"]
  plan --> deps["feat: Few established dependencies"]
  plan --> lang["feat: Python or TypeScript"]
  plan --> demo["feat: Demo home"]
  plan --> legend["feat: Symbol legend"]
  plan --> select["feat: Select and details"]
  sec --> openings["feat: Opening states"]
  plan -.-> editor["feat: Plan editor"]
```

## Plan

### Apartment plan

`feat~apartment-plan~1`

The dashboard shows the whole apartment as a 2D floor plan with every room, its walls, doors, windows and balconies true to the real layout.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Devices where they are

`feat~devices-where-they-are~1`

Each device shown on the plan sits at its real position in the apartment, not at a generic spot per room.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Data underlay

`feat~data-underlay~1`

Under the devices of each view, a colouring of the plan (heat map, gradient or room fill) shows the view's data, so its spread over the apartment is seen at a glance.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Heat spread

`feat~heat-spread~1`

The heating view's underlay roughly estimates how heat actually spreads through the apartment between the measuring points: walls hold it back, open doors let it pass.

Priority: SHOULD

Rationale:

User requirement.

Needs: dsn

### Presence highlight

`feat~presence-highlight~1`

A room in which human presence is detected is highlighted or framed on the plan in every view.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Screen orientation

`feat~screen-orientation~1`

The plan detects the display's orientation and turns its layout to the orientation that suits the screen best.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Rotate and zoom

`feat~rotate-and-zoom~1`

The viewer rotates and zooms the plan with the usual mouse and touch gestures.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Appealing look

`feat~appealing-look~1`

The plan looks polished enough to be the household's main view of the home, beyond a schematic of boxes.

Priority: SHOULD

Rationale:

User requirement.

Needs: dsn

## Views

### Views by topic

`feat~views-by-topic~1`

The plan is shown in one view per topic, each with only that topic's devices and data: light, heating, security, energy.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Light view

`feat~light-view~1`

The light view shows lights and light scenes, their state, and switches them.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Heating view

`feat~heating-view~1`

The heating view shows heaters and thermostats, room temperatures, and whether windows and doors are open.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Security view

`feat~security-view~1`

The security view shows whether windows and doors are open, and the cameras.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Energy view

`feat~energy-view~1`

The energy view shows which device draws how much power, and where in the apartment.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

## Interaction

### Symbol legend

`feat~symbol-legend~1`

The plan explains every icon and symbol it uses in a legend, hidden by default behind an info symbol.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Select and details

`feat~select-and-details~1`

Tapping any device or its drawing, doors and windows included, selects it with a visible highlight and shows a control at the side that opens its details.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Hold to switch

`feat~hold-to-switch~1`

Pressing and holding an item in the plan, by touch or by mouse, switches it when it can be switched, such as a light, a plug or a heater; an item that cannot be switched opens its settings instead.

Priority: SHOULD

Rationale:

User requirement.

Needs: dsn

### Double click to switch

`feat~double-click-to-switch~1`

A double click or double tap on an item in the plan switches it when it can be switched, as pressing and holding it does.

Priority: SHOULD

Rationale:

User requirement.

Needs: dsn

### Action bar in view on a phone

`feat~action-bar-in-view~2`

On a phone, the bar with a selected item's details and switch controls shows in full on screen as soon as the item is selected, together with Home Assistant's top bar and without the viewer scrolling the page, in a dashboard of several cards and in a card filling a panel view alike.

Priority: MUST

Rationale:

User requirement; a swipe over the plan moves the plan, so scrolling the page down to the bar is hard.

Needs: dsn

### Details beside the plan

`feat~details-beside-plan~1`

On a large screen in landscape, such as a laptop, the selected item's details show in an area at the right of the plan, with more information than the phone layout shows and the item's settings, such as a heater's temperature; on a phone the control that opens the details stays.

Priority: SHOULD

Rationale:

User requirement.

Needs: dsn

### Labels clear of the drawing

`feat~labels-clear-of-plan~1`

An entity's marker or label never covers a door, a window, a wall or another item; it sits in free space in its room or, where its room has none, outside the plan, linked to its position.

Priority: SHOULD

Rationale:

User requirement.

Needs: dsn

### Opening states

`feat~opening-states~2`

The security view shows each door's and window's state at a glance: closed green, open red, unknown neutral grey; a switch in the card's settings shows these states in every view.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Heaters in the plan

`feat~heaters-in-plan~3`

Heaters are placed in the plan like doors and windows, with or without a thermostat or other entity attached; a heater is easy to tap anywhere on its shape and shows whether it is off, on or heating, as doors show open or closed. A heater with a thermostat also shows the thermostat's current and set temperature, as a thermostat placed on its own does, beside the heater in free space or where the owner places it by hand.

Priority: SHOULD

Rationale:

User requirement.

Needs: dsn

### Plan editor

`feat~plan-editor~1`

An easy and intuitive editor inside Home Assistant creates, edits and populates plans: the owner draws rooms, places doors, windows and devices, and binds Home Assistant entities to them; it works with mouse and touch on laptops and tablets, while phones only view the plan.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Same result as by hand

`feat~editor-same-result~1`

Every plan the card can show can be built in the editor, so the owner's existing plan is reached again without writing a plan by hand; moving the existing plan over is the project's work, not the owner's.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Trace over an image

`feat~editor-trace-image~1`

A picture of the home, such as a robot-vacuum map, a scan, a sketch or a photo of a printed plan, shows behind the plan while editing, so rooms are drawn over it.

Priority: SHOULD

Rationale:

Proposed, confirmed by the owner.

Needs: dsn

### Scale from one length

`feat~editor-scale~1`

The plan's scale is set by marking one distance whose real length is known, such as a room's measured width.

Priority: SHOULD

Rationale:

Proposed, confirmed by the owner.

Needs: dsn

### Walls line up

`feat~editor-walls-align~1`

Rooms drawn next to each other share their walls exactly, without gaps or overlaps, and right angles come out exact.

Priority: SHOULD

Rationale:

Proposed, confirmed by the owner.

Needs: dsn

### Entity picker

`feat~editor-entity-picker~1`

Entities are chosen from Home Assistant's list, narrowed by area and kind, and the editor shows which entities are not placed yet.

Priority: SHOULD

Rationale:

Proposed, confirmed by the owner.

Needs: dsn

## Testing

### Demo home

`feat~demo-home~1`

A demo home, in which every room has every sensor and actuator the views use, shows the plan's features, look and feel, and serves testing and debugging without touching the real home.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

## Qualities

### Install through the store

`feat~install-through-store~1`

The card is installed and updated through Home Assistant's plugin store, as other third-party plugins are.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Fast in the browser

`feat~fast-in-browser~1`

The plan renders and follows state changes in the browser without noticeable delay.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Local only

`feat~local-only~1`

The solution works completely local and offline: it contacts no service outside the home network and adds no code running with Home Assistant's rights beyond what its function needs.

Priority: MUST

Rationale:

User requirement, first proposed after the review of NeonPlan3D and NextFloor: an integration runs inside Home Assistant with access to every device, and Home Assistant bridges the own and the IoT network.

Needs: dsn

### Instance data outside the project

`feat~instance-data-outside~1`

Personal instance data, such as the home's plan, pictures of it, test evidence showing it and the demo's login, never lives inside the project folder, not even ignored by git.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Data from Home Assistant

`feat~data-from-home-assistant~1`

Every value the plan shows comes from Home Assistant.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Few established dependencies

`feat~few-established-dependencies~1`

The solution uses only well-established dependencies and keeps its dependency tree small and shallow.

Priority: MUST

Rationale:

User requirement.

Needs: dsn

### Python or TypeScript

`feat~python-or-typescript~1`

The solution is written in Python or TypeScript.

Priority: MUST

Rationale:

User requirement.

Needs: dsn
