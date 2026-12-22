# Testing the MIDI driver with real gear

For an agent (or person) with a Mac, a Windows PC running rtpMIDI, or a USB MIDI interface. The
network side was written from the RTP-MIDI documents and tested against a fake peer; port mode
only against a fake of the native module. Steps 1 to 3 need **no church equipment**: do them
beforehand if you can. Record the results under [Findings](#findings).

## Before you start

- **Ask what is listening.** A MIDI note or program change can recall a scene, fire a cue or
  mute a channel. Until step 5, connect only to a computer with a MIDI monitor running.
- This driver isn't for the dLive or ONYX, which have their own.

## What you need

- A MIDI monitor: MIDI Monitor (Mac), or MIDI-OX or Pocket MIDI (Windows).
- The firewall on this computer must allow incoming UDP 5004 and 5005.
- For port mode: a USB interface, or a virtual cable such as loopMIDI (Windows) or the IAC driver
  (Mac).

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md).
Below, `CMD` stands for `node packages/server/scripts/command.ts`, and the device is labelled
`MIDI`.

## Steps

### 1. A Mac or PC connects to Enlighten

1. Add a "MIDI" device labelled `MIDI`, mode "wait for a session", port 5004.
2. Connect to it as the README describes for [a Mac](README.md#from-a-mac) or
   [Windows](README.md#from-windows). The device's status should become
   "Connected: <session name>".
3. Send each kind and compare with the monitor:
   - `CMD send midi/midi midi.noteOn channel=1 note=60`, then `midi.noteOff channel=1 note=60`
   - `CMD send midi/midi midi.controlChange channel=1 controller=7 value=100`
   - `CMD send midi/midi midi.programChange channel=2 program=4`
   - `CMD send midi/midi midi.send bytes=[240,126,127,6,1,247]` (SysEx)
4. Send notes, controllers and SysEx back, with `CMD watch midi/last-message 60` running. It
   updates at most four times a second, so a fast stream won't show every message.
5. Leave it connected for 10 minutes, then send again. Is it still connected?
6. Disconnect and reconnect at the other end; then restart Enlighten. Does it recover?

### 2. Enlighten connects to a Mac or PC

Switch the device to "connect to a host" and repeat steps 1.3 to 1.6. Turn the other computer's
network off: the device should go offline after about 30 s and recover afterwards.

### 3. An automation

Save this as `automations/midi_test.yaml` in the dashboards folder:

```yaml
alias: MIDI test
triggers:
  - trigger: midi
    entity: midi/midi
    type: noteOn
    note: 19
actions:
  - action: midi.controlChange
    target: { entity: midi/midi }
    data: { channel: 1, controller: 20, value: '{{ trigger.velocity }}' }
```

Play note 19: controller 20 comes back with the note's velocity. Another note does nothing.
Then change it to `type: controlChange` with `controller: 7` and sweep a fader: does it keep
up? Delete the file when you're done.

### 4. Ports on this computer

1. Use the mode "MIDI ports on this computer" with a made-up port name: the error should list the
   ports there are. If it says the module can't load, Windows application control is blocking it;
   record that and skip the rest.
2. Set real names and repeat steps 1.3 and 1.4.
3. Unplug the interface and plug it back in: offline, then back.

### 5. Real gear (with permission)

Only with a device someone actually wants to control, and a message they agree is safe.

## Findings

Nothing yet. Record the date, both operating systems, the program at the other end and its
version.

| Question                                            | Step | Driver assumption       |
| --------------------------------------------------- | ---- | ----------------------- |
| Does a Mac's session connect and stay connected?    | 1    | Yes                     |
| Does rtpMIDI's?                                     | 1    | Yes                     |
| Does a peer accept our clock syncs in connect mode? | 2    | Yes                     |
| Is long SysEx split across packets read correctly?  | 1.4  | See `src/rtp.ts`        |
| Lost packets                                        | 1.5  | Lost; no journal repair |
