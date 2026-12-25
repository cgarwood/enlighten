# Shure wireless driver

Reads Shure wireless microphone receivers over the network: battery, transmitter status, frequency, RF
and audio levels, and the receiver's channel mute where it has one. It speaks Shure's "command strings"
(ASCII over TCP 2202), written from Shure's documents.

| Family         | Channel mute | Battery | Transmitter's mute switch |
| -------------- | ------------ | ------- | ------------------------- |
| ULX-D          | yes          | %       | ULXD6 and ULXD8 only      |
| QLX-D          | no           | %       | as ULX-D                  |
| SLX-D          | no           | in 20s  | not reported              |
| Axient Digital | yes          | %       | yes                       |

The driver recognises the family by itself. A percentage needs a Shure rechargeable battery; with
others the driver counts each of the five bars as 20 %.

## Setting up

Add one device per receiver under **Admin › Devices** with the receiver's Shure Control address (not
its Dante address). Give the receiver a fixed address.

**It turns metering on.** Receivers send no levels until asked, so on connecting the driver sets each
channel's meter interval (`METER_RATE`, 200 ms by default). That is the only setting it changes by
itself. It doesn't put it back afterwards.

## Entities

For each channel `n`:

| Key                | Capabilities    | Notes                                                                                   |
| ------------------ | --------------- | --------------------------------------------------------------------------------------- |
| `rx-<n>`           | `mute`, `meter` | The receiver's output mute (not on SLX-D and QLX-D) and audio level, −60 to 0 dBFS.     |
| `rx-<n>-battery`   | `sensor`        | %. No value without a transmitter.                                                      |
| `rx-<n>-runtime`   | `sensor`        | Minutes left, when the receiver knows. It takes a while to work out.                    |
| `rx-<n>-pack`      | `sensor`        | `live`, `muted`, `on` (it doesn't say whether it is muted), or `off`: nothing received. |
| `rx-<n>-rf`        | `sensor`        | Signal bars, 0 to 4.                                                                    |
| `rx-<n>-rf-level`  | `sensor`        | dBm, of the best antenna. Once a second.                                                |
| `rx-<n>-frequency` | `sensor`        | MHz.                                                                                    |

`off` can't tell a transmitter that is switched off from one out of range or on another frequency.

The channel strip shows a mixer channel with its receiver:

```yaml
- type: channel-strip
  entity: dlive/ip-1
  bind:
    battery: shure/rx-1-battery
    rf: shure/rx-1-rf
    pack: shure/rx-1-pack
```

The simulator's "Wireless microphones" profile has the same entities.

Gain, frequency and transmitter settings can't be changed from here.

## Not verified

**Nothing here has been tried on a real receiver.** The parsing is tested against the examples in
Shure's documents, and the driver against a fake made from them. Most likely to need correcting:

- QLX-D: no document was found, so it is taken to match ULX-D without the mute, as Companion's module
  does;
- the steps for the RF bars, which Shure's documents don't give (they are close to Companion's);
- whether metering set by one controller affects others, and how many may connect at once;
- whether newer firmware needs network control allowed in the receiver's menu.

See [TESTING.md](TESTING.md).
