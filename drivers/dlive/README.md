# dLive driver

Controls an Allen & Heath dLive through its MIDI over TCP/IP protocol, as documented in
"dLive MIDI Over TCP/IP Protocol, Firmware V1.9" (allen-heath.com). Driver id:
`allenheath-dlive`.

It connects to the **MixRack**, which holds the mix and the current show's scenes, so it works
with the Surface switched off. Scenes are built and stored on the Surface; Enlighten only
recalls them.

## Setting up the desk

- Note the MixRack's IP address (Utility / Control / Network on the Surface, or the MixRack's
  own screen).
- Note the base MIDI channel in **Utility / Control / MIDI**. dLive uses that channel and the
  four above it, so it is between 1 and 12. Enter the same number in Enlighten.
- MIDI over TCP has no password on port 51325: anything that can reach the MixRack can control
  it. Keep the control network to trusted machines. (Port 51327 uses TLS and a dLive user
  profile; this driver doesn't support it yet.)

## Config

| Field                            | Example                         | Notes                                                            |
| -------------------------------- | ------------------------------- | ---------------------------------------------------------------- |
| Inputs, DCAs, Mains, Mute groups | `1-8, 12`                       | Only listed channels become entities.                            |
| Scenes                           | `1=Service default; 12=Walk-in` | Only listed scenes can be recalled. Names are Enlighten's own.   |
| Re-read every (seconds)          | `5`                             | Polls faders and mutes, in case the desk doesn't report changes. |

## Entities

| Key              | Name                                          | Capabilities          | Protocol                              |
| ---------------- | --------------------------------------------- | --------------------- | ------------------------------------- |
| `ip-<n>`         | the channel name the desk shows, or "Input n" | level (with dB), mute | NRPN parameter 17; Note On; SysEx get |
| `main-<n>`       | the desk's name, or "Main n"                  | level (with dB), mute | as above, on base channel + 4         |
| `dca-<n>`        | the desk's name, or "DCA n"                   | level (with dB), mute | as above, on base channel + 4         |
| `mute-group-<n>` | "Mute group n"                                | mute                  | Note On, on base channel + 4          |
| `scene`          | Scene                                         | source-select         | Bank select + program change          |

Selecting a scene recalls it. A scene recalled on the Surface shows as selected; if it isn't in
the config's list it is added to the options as "Scene n".

## How state is kept

- **On connect** the driver asks for every listed channel's name, fader and mute, and waits
  for the first answer (so a wrong address fails fast).
- **After a change** it reads the channel back about 50 ms later. A forum report says the
  MixRack doesn't echo a change to the connection that made it, so the read-back is the
  confirmation.
- **After a scene recall**, from Enlighten or the Surface, it re-reads every channel.
- **Every poll interval** it re-reads faders and mutes, and names every 12th poll. If nothing
  at all comes back for three intervals (at least 10 s), it reconnects.
- A scene recall sent by Enlighten is shown as selected as soon as it is sent: the protocol
  can't read the current scene.

## Not available

- **Metering.** The MIDI protocol has no meter data, and Allen & Heath publishes no other
  protocol for it.
- Storing scenes, reading scene names, and powering the desk off: not in the protocol.
- Sends, preamp gain, EQ, HPF and channel names/colours can be controlled by the protocol, but
  the driver doesn't do so yet.

## Verified so far

On 2026-12-22, against a real dLive (model and firmware not noted yet), base MIDI channel 12:

- Name, fader and mute queries are answered for an input, a main and a DCA, within about 20 ms.
- Names are padded with nulls to 8 characters. The driver strips them.
- Replies use running status (`BB 63 00 62 17 06 00`), which the driver decodes.
- A mute group answers a mute query, but not a name query.
- Changes made on the desk arrive unprompted: mutes, and faders about 50 times a second while moving.

- The driver's mutes and faders land and read back exactly, confirmed within 0.1 s. The dB
  scale matches the desk's display to within 0.1 dB from +10 down to about -50. The desk shows the
  bottom as "-Inf". Both are left as they are.
- Changes sent on one connection are reported to the others.
- 100 fader commands in 5 s: none refused, and the last value was right.
- Scene recalls (7, then 1) work. The desk sends the scene number and then the changed names, faders and
  mutes, all within 0.7 s. After going back, every fader and mute matched the start.
- Main 2 answers as main 1 (a stereo LR pair). Mains 3 to 6 don't exist on this desk and never answer.
- **A query within about 5 ms after a fader move makes the desk drop the move** (20 ms was enough;
  mutes weren't affected). The driver keeps 40 ms between the two: with it, 100
  moves in a minute all landed while polling every second, each confirmed within 0.1 s.

- After 130 s without a network: shown offline in 13 s, back by itself 14 s after the network returned.

Not checked yet: a scene recalled on the desk itself, and the Surface switched off. See [TESTING.md](TESTING.md) for the plan.
