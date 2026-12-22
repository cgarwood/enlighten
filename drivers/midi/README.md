# MIDI

Sends MIDI from automations, scripts and dashboard buttons, and lets automations react to
incoming MIDI. Nothing is set up per message: what to send is written where it is sent, and
what to listen for is the automation's trigger.

A MIDI device has two entities:

| Entity         | Capability | What it is                                                                      |
| -------------- | ---------- | ------------------------------------------------------------------------------- |
| `midi`         | `midi`     | Sends notes, control changes, program changes, pitch bend and raw bytes.        |
| `last-message` | `status`   | The last message received, e.g. "Note on ch 3 note 19 vel 100", for setting up. |

Refer to the first as `<device>/midi`, e.g. `midi-1/midi`. An alias in `entities.yaml`
(`midi: midi-1/midi`) shortens it to `midi`.

## Connections

Pick one under **Connection**:

- **Network MIDI: wait for a session** (default). Enlighten waits for an RTP-MIDI
  (AppleMIDI) session on the port given (5004; the data port is 5005). A Mac or a PC
  connects to it. Works from Docker without native code, as long as the container can be
  reached on both UDP ports (`network_mode: host`, or publish `5004-5005/udp`).
- **Network MIDI: connect to a host**. Enlighten starts the session with the host and port
  given and keeps it alive with clock syncs. If the host stops answering for 30 s or ends the
  session, the device reconnects.
- **MIDI ports on this computer**. USB MIDI interfaces on the machine running Enlighten, by
  part of their name (`UM-ONE`). Leave the input or output empty to only send or only
  receive. This mode needs the native `@julusian/midi` module; where it can't load (Windows
  Application Control can block it; in Docker it needs `libasound2` and `/dev/snd` passed
  into the container) the device shows a configuration error and the network modes still
  work. If the port's name is wrong, the error lists the ports there are.

### From a Mac

Open **Audio MIDI Setup → Window → Show MIDI Studio → Network** (the globe). Under
**Directory**, press **+**, enter a name, the Enlighten server's address and port 5004.
Create a session under **My Sessions**, enable it, select the Enlighten entry and press
**Connect**. The Mac's apps then see the session as a MIDI port in both directions.

### From Windows

Install [rtpMIDI](https://www.tobias-erichsen.de/software/rtpmidi.html) by Tobias Erichsen.
Add a session, add the Enlighten server under **Directory** with port 5004, select it and press
**Connect**. The session appears to Windows apps as a MIDI port.

Either way, the device's status shows "Connected: <session name>" once the session is up.

## Sending

Channels are 1–16; notes, controllers, values and programs 0–127 as on the wire.

```yaml
# In a script or automation
- action: midi.noteOn
  target: { entity: midi-1/midi }
  data: { channel: 1, note: 60 } # velocity defaults to 127
- action: midi.controlChange
  target: { entity: midi-1/midi }
  data: { channel: 1, controller: 7, value: 100 }
- action: midi.programChange
  target: { entity: midi-1/midi }
  data: { channel: 2, program: 4 }
- action: midi.send # raw bytes, e.g. SysEx
  target: { entity: midi-1/midi }
  data: { bytes: [0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7] }
```

On a dashboard button: `tap: { action: call, entity: midi-1/midi, call: midi.noteOn, params:
{ channel: 1, note: 60 } }`. A command fails as unavailable when no session is connected or no
output port is set.

## Listening

An automation with `trigger: midi` is the listener: Enlighten tells the device what it
watches for, and other messages go no further than the device's own process. Filter on
`type` (`noteOn`, `noteOff`, `controlChange`, `programChange`, `pitchBend`,
`channelPressure`, `polyPressure`, `sysex`, `start`, `continue`, `stop`), `channel`, `note`,
`controller`, `program` and `value`, each one value or a list; `above` and `below` fire when
`value` _enters_ the range.

```yaml
# automations/walk_in.yaml
alias: Walk-in look from the keyboard
triggers:
  - trigger: midi
    entity: midi-1/midi
    type: noteOn
    channel: 3
    note: 19
actions:
  - action: trigger.fire
    target: { entity: onyx/walk-in }
```

```yaml
# automations/volume_from_fader.yaml: a controller drives a level
alias: Pastor's mic from MIDI fader
mode: restart
triggers:
  - trigger: midi
    entity: midi-1/midi
    type: controlChange
    channel: 1
    controller: 7
actions:
  - action: level.set
    target: { entity: pastor-mic }
    data: { value: '{{ trigger.value / 127 }}' }
```

In templates, `trigger` holds the message: `trigger.type`, `trigger.channel`,
`trigger.note`, `trigger.velocity`, `trigger.controller`, `trigger.program`, `trigger.value`
(the velocity, controller value, program, pitch bend from -8192 to 8191, or pressure),
`trigger.previous` (the same controller's value before) and `trigger.bytes` for SysEx.

The **Last message received** entity shows what arrives, so pressing the button on the
keyboard tells you what to write in the trigger.

## What isn't covered

- The RTP-MIDI recovery journal is ignored: a lost packet's notes are lost, not recovered.
- Enlighten doesn't announce itself over Bonjour; add it to the Mac's or PC's directory by
  address.
- Timing clock and active sensing are dropped; MIDI Time Code and Show Control aren't read.
- Tested against a fake peer built from the same documents; check against a real Mac and
  rtpMIDI before relying on it. Port mode has only been tested against a fake of the native
  module.

See [TESTING.md](TESTING.md) for the plan to check it with real gear.
