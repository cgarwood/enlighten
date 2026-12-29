# Bitfocus Companion

Presses Companion's buttons, shows them live on panels, reads its variables and shows the health of
its connections. Companion keeps doing what it does; this uses it as it is, which helps while
moving a room from Companion to Enlighten and for gear only Companion can control.

| Entity                    | Capability       | What it is                                                            |
| ------------------------- | ---------------- | --------------------------------------------------------------------- |
| `companion`               | `companion`      | Presses, holds, turns or sets the step of any button, by where it is. |
| `button-1-0-2`            | `button`         | A live button (page 1, row 0, column 2), as Companion draws it.       |
| `atem.pgm1_input`         | `sensor`         | A variable, `$(atem:pgm1_input)` in Companion.                        |
| `custom.cue`              | `sensor`, `text` | A custom variable, `$(custom:cue)`, which can also be set.            |
| `connection-atem`         | `status`         | How the connection labelled `atem` is doing in Companion.             |
| `connection-atem.restart` | `trigger`        | Restarts that connection.                                             |

Names are lower case here, whatever they are in Companion.

## In Companion's settings

- **HTTP API**: needed for everything, and on unless someone turned it off.
- **Satellite › Enable Button Subscriptions API**: needed for live buttons, and off by default.
  Without it the device shows a warning and everything but live buttons works.

Live buttons need Companion 4.3 or later, and 5.0 or later for the picture; before that they show
the text on the button's colour.

Neither API has a password: anyone on the network who can reach Companion can press its buttons.

## Config

| Field             | Meaning                                                                                              |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| IP address, ports | Companion's web page (8000) and Satellite (16622) ports.                                             |
| Variables         | The ones to read: `atem:pgm1_input, custom:cue`. Companion can't list them over its API.             |
| Read variables    | How often. Variables have to be polled for updates.                                                  |
| Live buttons      | Pages (`1`), buttons (`1/0/2`) or blocks (`1/0/0-1/1/3`), written page/row/column as Companion does. |
| Columns, rows     | How large a page is, for a whole page in "Live buttons".                                             |

## Examples

```yaml
# Any button, from an automation; nothing to set up first
- action: companion.press
  target: { entity: companion/companion }
  data: { page: 1, row: 0, column: 2 }
```

`companion.down` and `companion.up` hold a button for as long as the automation likes, `rotate`
takes a `direction` (`left`, `right`), and `setStep` a `step`, from 1.

```yaml
# React to a variable
triggers:
  - trigger: state
    entity: companion/atem.pgm1_input
    to: Camera 2
```

```yaml
# On a dashboard: a live button, and one that acts while it is held
- { type: live-button, entity: companion/button-1-0-2 }
- { type: live-button, entity: companion/button-1-1-0, hold: true }
```

## How it behaves

- "Accepted" means Companion pressed the button, not that the equipment did anything.
- Companion doesn't say whether a button is "on". `pressed` is only whether it is down now, so
  follow a variable instead, or the button's text or colour (`button.background`).
- A panel holding a button repeats that every second. If it stops (it died, or lost the network),
  the button is released after 3 s. Buttons held by `companion.down` are released only by
  `companion.up` or when Enlighten stops the device.
- A number in a variable becomes a number, so automations can compare it; Companion's API doesn't
  tell `5` from `"5"`. Setting a custom variable always sets text.
- Renaming a connection in Companion renames its entities.
- A button that changes fast is shown at most five times a second.

## Tests

`src/lists.test.ts` covers the settings; `test/driver.test.ts` runs the driver against a fake
written from the source of Companion 5.1.5. The connection list, presses and live
buttons also work with a real Companion 5.1.2 (2026-12-22). Not checked there yet: variables, and
the down, up, rotate and set-step actions.

## Discovery

Companion is found over mDNS from version 5 (`_comp-sat-tcp._tcp`), as in Companion's source. Only the address and satellite port are announced, so check the web port.
**Not yet seen from a real device** (rule written 2026-12-25).
