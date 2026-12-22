# Art-Net driver

Sends DMX over Art-Net and lets automations react to DMX coming from a lighting console.

The device has one entity, `dmx`. It needs no list of channels. What to send is written in
automations and on dashboard buttons (`dmx.set`, `dmx.blackout`), and what to listen for is
written in automation triggers (`trigger: dmx`). Name the entity as `<device>/dmx`, e.g.
`artnet-1/dmx`, or give it a short alias in `entities.yaml` (`lights: artnet-1/dmx`).

## Config

| Field            | Meaning                                                                                                                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Send to          | IP address of the Art-Net node, or a broadcast address (`2.255.255.255`, `10.255.255.255`, your subnet's `x.x.x.255`). Empty: receive only.                                              |
| Universe         | The 15-bit port address used when an action gives none: net × 256 + subnet × 16 + universe. Net 0, subnet 0, universe 1 is `1`. Consoles that number universes from 1 may differ by one. |
| Receive Art-Net  | Listen on UDP port 6454 and answer ArtPoll, so consoles discover this server.                                                                                                            |
| Local address    | The server's IPv4 address to listen on and announce. Empty: all interfaces, announcing the first non-internal address.                                                                   |
| Resend every (s) | Nodes expect data every few seconds even when nothing changes; the whole universe is resent this often.                                                                                  |
| Node name        | The name consoles show for this server.                                                                                                                                                  |

### Sending

Every universe Enlighten sends to is sent whole, all 512 channels: channels never set go out
as 0. Don't send to a universe a console also sends to unless the node merges sources (HTP/LTP).
Changes go out within one frame (at most about 44 frames a second per universe); fades step 40
times a second. A new value for a channel replaces a fade still running on it.

### Receiving

Only channels an enabled automation watches are compared, and an event is reported only when a
watched channel changes. The first frame of a universe is a starting point, not a change.
`above` and `below` fire once when the value _enters_ the range: a fader pushed past half and
moved around up there fires once.

Usually only one program on a computer can receive Art-Net on port 6454. Enlighten opens it
with `SO_REUSEADDR`, which lets programs that also do so share broadcast traffic, but unicast
goes to only one of them. Run Enlighten on a different computer from the console software if
both need to receive.

### Docker

Art-Net broadcast doesn't cross Docker's default bridge network, and consoles can't discover a
container behind it. Run the container with host networking (`network_mode: host` in
`docker-compose.yml`) to send or receive Art-Net.

## Examples

Start the walk-in playlist when the console's channel 512 (universe 0) goes above half:

```yaml
# automations/walk_in_from_console.yaml
alias: Walk-in from the lighting console
triggers:
  - trigger: dmx
    entity: artnet-1/dmx
    channel: 512
    above: 127
actions:
  - action: transport.play
    target: { entity: music }
```

Follow a console fader with a mixer level, using the value that fired the trigger:

```yaml
triggers:
  - trigger: dmx
    entity: artnet-1/dmx
    universe: 1
    channel: 20
actions:
  - action: level.set
    target: { entity: dlive/dca-1 }
    data: { value: '{{ trigger.value / 255 }}' }
```

Fade the house lights up over three seconds, and black out universe 2:

```yaml
actions:
  - action: dmx.set
    target: { entity: artnet-1/dmx }
    data: { channel: 1, values: [255, 255, 200], fade: 3 }
  - action: dmx.blackout
    target: { entity: artnet-1/dmx }
    data: { universe: 2 }
```

A dashboard button:

```yaml
- type: button
  label: Stage wash
  tap:
    action: call
    entity: artnet-1/dmx
    call: dmx.set
    params: { channel: 10, value: 255, fade: 1 }
```

The event a trigger receives is `{ universe, channel, value, previous }`, available in templates
as `trigger.universe`, `trigger.channel`, `trigger.value` and `trigger.previous`.

## Tests

`src/protocol.test.ts` checks the ArtDmx and ArtPollReply byte layouts against the Art-Net 4
specification. `test/driver.test.ts` runs the driver against UDP sockets on localhost. Neither
proves that a real console (ONYX, grandMA, ETC) or node accepts what we send.

See [TESTING.md](TESTING.md) for the plan to check it with real gear.
