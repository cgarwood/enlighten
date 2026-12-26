# Shelly driver

Controls a Shelly relay, wall-switch module or smart plug directly over the local network, without
the Shelly cloud. Add one device per Shelly.

| Generation                | Examples                                               | How                                                   |
| ------------------------- | ------------------------------------------------------ | ----------------------------------------------------- |
| Gen2, 3, 4 (Plus and Pro) | Plus 1PM, Pro 4PM, Plus Plug US, 1 Mini Gen3, 2PM Gen4 | JSON-RPC over a WebSocket; changes are pushed at once |
| Gen1                      | Shelly 1, 1PM, 2.5, 4Pro, Plug, Plug S                 | HTTP; polled, every 2 s by default                    |

The driver finds out which one it is. Dimmers, shutters, RGBW and battery devices aren't
supported.

## Setting up the Shelly

1. **A fixed address**: a DHCP reservation on the router.
2. **Name the outputs** in the Shelly app or the device's web page. The names show on panels. A
   device with one relay uses the device's own name if the output has none.
3. **After a power cut**: set each output's power-on default (off, on, or restore last) on the
   Shelly. Enlighten doesn't change it.
4. A 2-output model that can also drive a shutter must be in its **Switch** profile (**Relay** mode
   on Gen1). Otherwise the device shows a warning and has no relays.
5. Optional: if a login is set on the Shelly, enter its password. Newer devices always use the user
   `admin`.

## Entities

Numbered from 1. Which ones exist depends on the model.

| Key            | Capability | Notes                                                                      |
| -------------- | ---------- | -------------------------------------------------------------------------- |
| `relay1`, …    | `switch`   | An output: `set { on }`, `toggle`.                                         |
| `relay1-power` | `sensor`   | Power drawn now, in W. Only on models that measure each output.            |
| `input1`, …    | `sensor`   | A wall switch's position, `true` or `false`. Gen2+, inputs of type Switch. |

Inputs set up as buttons aren't shown. Overheating, overload and voltage faults show as a warning
on the device, which stays usable.

```yaml
- type: toggle
  title: Amp rack
  entity: rack-shelly/relay1
  confirm: Turn the amplifiers off?
- type: status
  title: Amp rack power
  entity: rack-shelly/relay1-power
```

Don't put the Enlighten server, or the network switch or access point between it and the Shelly, on
one of its own relays: once off, nothing here can turn it back on.

## How it works

- `GET /shelly` needs no login on any generation, and says which kind it is.
- **Gen2+**: reads the config and status, then applies each `NotifyStatus`. It re-reads the config
  when the device says it changed, and the whole status every 15 s, which also shows whether the
  device is still there. Signing in is SHA-256 digest, for firmware before and after 2.0.
- **Gen1**: reads `/status` at the polling interval, and again right after each command.
- Connections are plain HTTP and WebSocket. Shellys don't offer HTTPS here, so keep them on a
  trusted network.

**Why no npm library:** the maintained clients (`shellies-ds9` and its forks) are GPL-3.0, which an
Apache-2.0 project can't bundle. The permissively licensed ones are abandoned, Gen1-only or only
types (checked 2026-12-21).

## Not verified

Built from Shelly's [Gen2+](https://shelly-api-docs.shelly.cloud/gen2/) and
[Gen1](https://shelly-api-docs.shelly.cloud/gen1/) documentation and tested against fakes built
from the same documentation. **Not yet run against a real Shelly.** See [TESTING.md](TESTING.md).

## Discovery

Shelly is found over mDNS (`_shelly._tcp`, and `_http._tcp` for Gen1), as in Home Assistant.
**Not yet seen from a real device** (rule written 2026-12-25).
