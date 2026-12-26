# Roku TV driver

Controls a Roku TV (TCL, Hisense, Sharp, onn., Philips and others with Roku built in) or a
Roku streaming player over Roku's External Control Protocol (ECP), plain HTTP on port 8060.
No pairing or password.

## Setting up the TV

1. **Fast TV start on**: Settings › System › Power › Fast TV start. Without it the TV stops
   answering on the network when it is off, and Enlighten can't turn it on. (It uses a little
   more power in standby.)
2. **Network access**: Settings › System › Advanced system settings › Control by mobile apps ›
   Network access: **Default** or **Permissive**. With **Limited** or **Disabled** the TV still
   answers questions but refuses commands; the device shows a warning saying so.
3. **A fixed address**: give the TV a DHCP reservation on the router and enter that address.
4. Optional: rename the inputs on the TV (Settings › TV inputs). The names show on panels.

## Entities

The driver uses the shared TV layout (see
[the driver interface](../../docs/driver-interface.md#tvs-and-other-shared-layouts)), so
dashboards and scripts work unchanged with other brands of TV when their drivers arrive.

| Key    | Capabilities    | Notes                                                                                  |
| ------ | --------------- | -------------------------------------------------------------------------------------- |
| `tv`   | `power`         | `on`, or `off` when the screen is off (Fast TV start keeps the TV answering).          |
|        | `source-select` | Inputs: `hdmi1`–`hdmi4`, `av1`, `tuner`, with the TV's names. None selected while off. |
|        | `remote`        | `press { key, repeat? }`: shared key names (below).                                    |
| `apps` | `source-select` | Installed apps by Roku app id (`12` Netflix, `837` YouTube), plus `home`. Optional.    |

Roku can't report its volume, so there is no `volume` entity: use the `volume-up`,
`volume-down` and `mute` keys.

A streaming player (not a TV) has no power, inputs, speakers or tuner: its `tv` entity is
named "Roku" and has only `remote`.

**Remote keys:** `power`, `power-on`, `power-off`, `home`, `back`, `info` (the ✱ key),
`search`, `up`, `down`, `left`, `right`, `select`, `enter`, `backspace`, `play-pause`,
`rewind`, `fast-forward`, `replay`, `volume-up`, `volume-down`, `mute`, `channel-up`,
`channel-down` (TVs only for the power, volume and channel keys), and `find-remote` on
models whose remote can beep.

## How it works

- **Polling.** ECP sends nothing by itself, so the driver reads power (`/query/device-info`)
  and what's on screen (`/query/active-app`) every 3 s by default, every 0.5 s for 8 s after a
  command, and the app list and input names every minute. Two failed reads in a row mark the
  device disconnected, and it reconnects with backoff.
- **Power** uses the `PowerOn` and `PowerOff` keys. `power.set standby` is the same as off.
- **Inputs** use Roku's input keys (`InputHDMI1`, `InputTuner`, …). Other inputs are launched as apps
  (`/launch/tvinput.hdmi5`).
- **From off:** a TV that is off ignores input keys, so choosing an input or app first presses
  `PowerOn`, waits until the TV says it is on, then launches the input or app.
- **Apps** are launched with `/launch/<id>`; `home` presses Home.

From a dashboard, buttons can press keys:

```yaml
- type: button
  title: Home
  entity: lobby-tv/tv
  tap: { action: call, call: remote.press, params: { key: home } }
- type: source-picker
  entity: lobby-tv/tv
  options: [hdmi1, hdmi2]
```

## Not verified

Power, inputs, apps and keys work on a real PN70-R851-26U with Roku OS 16.0.4 (2026-12-22); the
details are in [TESTING.md](TESTING.md#findings). Still to check:

- other models: the `power-mode` each reports when off, and waking into an input;
- a TV that has been off for a long time;
- the IDs that `/query/apps` gives renamed inputs;
- whether every repeated volume press counts (the Roku reports no volume).

See [TESTING.md](TESTING.md) for the plan to check these.

## Discovery

Roku is found over SSDP (`roku:ecp`), as in Home Assistant.
**Not yet seen from a real device** (rule written 2026-12-25).
