# Home Assistant driver

Brings Home Assistant entities into Enlighten through Home Assistant's
[WebSocket API](https://developers.home-assistant.io/docs/api/websocket). Driver id:
`home-assistant`.

## Setting up

1. In Home Assistant, open your profile, then **Security**, and create a **long-lived access
   token**. Enlighten can do anything that user can do, so a dedicated user is a good idea.
2. Add a Home Assistant device in Enlighten with the server's URL (for example
   `http://homeassistant.local:8123`) and the token.
3. Choose which entities to bring in (see below). A home or building can have thousands, so
   pick only the ones panels and automations need.

If Home Assistant uses HTTPS with a self-signed certificate, tick **Accept a self-signed
certificate**.

## Choosing entities

- **Entities to include:** entity ids separated by commas or spaces. `*` matches anything:
  `light.stage_*, switch.nx_wing, climate.*`.
- **Or with this label:** also include every entity carrying this Home Assistant label, by
  name or id. Labelling entities in Home Assistant is often easier than keeping a list here.
  Reading labels needs an **administrator** token; the driver re-reads them whenever the
  entity or label registry changes, so labelling an entity brings it in within a second or so.
- **Entities to exclude:** same format; wins over both.

With no include list and no label, every supported entity is included.

## Entities

Each entity's key is its Home Assistant entity id unchanged (`light.stage_wash`), and its name
is Home Assistant's friendly name. Capabilities follow the entity's `supported_features` and
attributes, so a dimmer gets a fader and an on/off light doesn't.

| Home Assistant domain                        | Capabilities                                                                                                          | Commands become                                                                                                                        |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `binary_sensor`                              | sensor (true/false; `deviceClass`)                                                                                    | read-only                                                                                                                              |
| `sensor`                                     | sensor (a number when the state is numeric, otherwise text; `unit`)                                                   | read-only                                                                                                                              |
| `switch`, `input_boolean`                    | switch                                                                                                                | `turn_on`, `turn_off`, `toggle`                                                                                                        |
| `light`                                      | power; level (brightness) unless on/off only; color when it supports colour temperature or colour                     | `light.turn_on` with `brightness`, `color_temp_kelvin` or `hs_color`; level 0 is `turn_off`                                            |
| `fan`                                        | power; level (speed %) with the set-speed feature; source-select (preset modes) with the preset feature               | `turn_on`, `turn_off`, `set_percentage`, `set_preset_mode`                                                                             |
| `climate`                                    | climate (mode, current and target temperatures, humidity, what it's doing)                                            | `set_hvac_mode`, `set_temperature` (single target or low/high range, by feature)                                                       |
| `media_player`                               | power, level (volume), mute, transport, now-playing, playhead clock and source-select, each only if the player has it | `turn_on`/`turn_off`/`toggle`, `volume_set`, `volume_mute`, `media_play`/`pause`/`stop`/`next_track`/`previous_track`, `select_source` |
| `input_number`, `number`                     | number (min, max, step, unit)                                                                                         | `set_value`                                                                                                                            |
| `input_text`                                 | text (length limits, pattern, password mode)                                                                          | `input_text.set_value`                                                                                                                 |
| `input_select`                               | source-select                                                                                                         | `input_select.select_option`                                                                                                           |
| `input_datetime`, `date`, `time`, `datetime` | datetime (date, time or both)                                                                                         | `input_datetime.set_datetime`, `date/time/datetime.set_value`                                                                          |

Other domains are ignored. A media player that has none of the listed features gets a read-only
status showing its state, so it still appears.

**Unavailable** entities go offline in Enlighten and keep their last state. **Unknown** values
are reported as no value (`null`) where the capability allows it, and otherwise left at the last
known value.

Commands are checked before they reach Home Assistant: numbers and temperatures against their
range, options against the list, colour temperature against the light's range. The panel shows
a change as confirmed only when Home Assistant reports the new state.

## How it stays in sync

The driver subscribes to `state_changed` before reading every state, so no change is missed
between the two; a state older than one already received is ignored. Entities that appear,
disappear or change shape (a thermostat gaining a mode, say) are re-declared straight away. The
driver pings Home Assistant after 20 seconds of silence and reconnects if no answer comes.

## Known limits

- The playhead clock uses Home Assistant's own timestamp, so it is only as accurate as the
  agreement between the two machines' clocks.
- Media artwork links point at Home Assistant (`/api/media_player_proxy/…`), so a panel must be
  able to reach Home Assistant to show them.
- Not covered yet: light effects, fan direction and oscillation, climate fan and preset modes,
  media sound modes and seeking, and domains outside the table (covers, locks, scenes,
  scripts, `select`, `text`, `button`).
- Checked read-only against a real Home Assistant 2026.12 (2,203 states, 1,551 in supported
  domains): every definition and state passed the server's validation, and live updates came
  through for 60 seconds. Commands have only been tested against the fake server, and no
  media player was playing, so the playhead clock is unverified. To repeat the check, see
  [scripts/live-check.ts](scripts/live-check.ts).

## Discovery

Found over mDNS (`_home-assistant._tcp`), with the URL Home Assistant announces as its internal one, or
else its address. The access token is yours to add. Seen from a real Home Assistant 2026.12.2 on 2026-12-25.
