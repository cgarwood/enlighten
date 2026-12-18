# Testing the dLive driver on real hardware

For an agent (or person) on a network with a dLive MixRack. The driver was written from the
protocol document without hardware; this plan checks each assumption it makes. Record what you
find in the README's "Verified so far" section and fix the code where reality differs, the way
the ProPresenter driver's history does (commits "ProPresenter: findings from …").

## Before you start: this is a live mixer

- **Ask the person you're working with** which channels, DCAs and scenes are safe to touch, and
  when. Don't test during a service or rehearsal. Don't send anything to a channel that is
  feeding the room unless they say so.
- **Recalling a scene replaces the current mix.** Have someone store the current state on the
  Surface first (or confirm it's already stored), and agree which scene to recall to restore it.
- Note the starting fader and mute values of every channel you touch, and put them back.
- Prefer an unused input channel (ask which) for fader and mute tests.

## What you need

- The MixRack's IP address and the base MIDI channel (Surface: Utility / Control / MIDI).
- The desk's firmware version (Utility / General / About), to record with the findings.
- This repo, `pnpm install` done, Node 24.
- The probe: `node drivers/dlive/test/probe.ts --host <ip> [--base <n>] [--listen <s>] [--send "<hex>"]...`.
  It prints every byte the dLive sends, raw and decoded. With no `--send` it only listens.

Byte examples below assume base MIDI channel 12 (so inputs on `B`, DCAs/mains/mute groups on
`F`) and input 1 (note `00`). Adjust for the real base channel: the low nibble of each status
byte is the base channel minus one (inputs) or that plus four (DCAs, mains, mute groups).

## Steps

Read-only steps first. Stop and report if a read-only step surprises you, before sending
changes.

### 1. Connect and read (read-only)

1. `--send "F0 00 00 1A 50 10 01 00 0B 01 00 F7"` (name of input 1). Expect
   `F0 00 00 1A 50 10 01 00 0B 02 00 <ASCII> F7`. Record: the version bytes (`01 00`) in the
   reply, whether the name is padded (spaces, nulls) and how long names can be.
2. `--send "F0 00 00 1A 50 10 01 00 0B 05 0B 17 00 F7"` (fader of input 1). Expect an NRPN
   `BB 63 00 62 17 06 <LV>`, with or without repeated status bytes. Record the exact form.
3. `--send "F0 00 00 1A 50 10 01 00 0B 05 09 00 F7"` (mute of input 1). Expect
   `9B 00 <3F|7F>` then possibly `00 00`. Record the exact form.
4. Repeat 2 and 3 for a DCA (`0F … 36`), a main (`0F … 30`) and a mute group (`0F … 4E`;
   mute only). Does the mute group answer a mute query at all?
5. Ask for a name on the MixRack with the **Surface switched off** (if the person agrees).
   This is the whole premise: the driver should work surfaceless.

### 2. Unprompted updates (read-only for the probe)

6. Run the probe with `--listen 60` and no `--send`. Ask someone to move a fader, press a mute
   and recall a scene on the Surface (or in dLive Director). Record: does the probe see them
   at all? How fast? Does a scene recall arrive as `BB 00 <bank> CB <n>`? Does it also send
   each changed fader and mute?

   If nothing arrives unprompted, polling is the only way to follow the desk: check the
   default poll (5 s) is acceptable, or lower it.

### 3. Changes (with permission, on a safe channel)

7. Mute and unmute: `--send "9B 00 7F 9B 00 00"` then `--send "9B 00 3F 9B 00 00"`. Check the
   Surface/Director shows it. Does the probe get an echo on the same connection? (The forum
   says no; the driver assumes no.) Run a second probe at the same time: does that one see it?
8. Fader: `--send "BB 63 00 BB 62 17 BB 06 6B"` should put input 1 at 0 dB. Check the desk.
   Then 7F (+10), 57 (-10), 11 (-45), 08, 01, 00 (-inf). Record the dB the desk shows for
   each. The driver's `faderToDb` assumes 2 steps per dB above -45 dB and the document's
   formula below; fix it if the desk disagrees. (The document's table gives +5 dB as hex 74
   but decimal 117 = 75: check which is right.)
9. Scene recall: `--send "BB 00 00 CB <scene-1 in hex>"` for an agreed scene. Check the desk
   recalls it, and whether this connection gets anything back.

### 4. The driver itself

10. `pnpm dev`, sign in, and add an "Allen & Heath dLive" device with the MixRack's address, the
    base MIDI channel, the safe channels, and the agreed scenes. Check:
    - The device goes online; entity names match the desk.
    - Panel faders and mutes follow the desk within the poll interval (or at once, if step 6
      showed unprompted updates).
    - A fader and a mute from Enlighten land on the desk and the panel confirms them.
    - A fader dragged quickly on the panel (about 20 updates a second, for 10 s) keeps up and
      doesn't stall the MixRack. A forum user reported the MixRack pausing under bursts of
      large messages; watch Director for lag while doing this.
    - Recalling a scene from Enlighten works and the panel follows the new values.
    - With the Surface switched off, all of the above still works.
11. Pull the MixRack's network cable (or block it): the device should go offline within about
    15 s and come back by itself when reconnected. Reboot the MixRack: same.
12. With dLive Director or Companion also connected, check nothing conflicts.

### 5. Wrap up

- Put every channel back as you found it, or recall the agreed restore scene.
- Update `drivers/dlive/README.md` ("Verified so far", with firmware version and date), the
  TODOs at the top of `src/protocol.ts`, the fake MixRack if the real one behaves differently,
  and the tests. Commit as "dLive: findings from …".

## Open questions this plan answers

| Question                                                | Step | Driver assumption if unanswered             |
| ------------------------------------------------------- | ---- | ------------------------------------------- |
| Does the MixRack answer queries with the Surface off?   | 5    | Yes (one forum user's test)                 |
| Does it send Surface changes unprompted?                | 6    | Unknown; polls every 5 s                    |
| Does it echo our own changes back on our connection?    | 7    | No; reads back after each change            |
| Does a Surface scene recall reach us, with bank select? | 6    | Yes, as the document says                   |
| Fader law below -45 dB, and the +5 dB table entry       | 8    | Document's formula; 2 steps/dB above -45    |
| Name reply format and padding                           | 1    | ASCII, trimmed                              |
| SysEx version bytes in V2 firmware                      | 1    | Ignored when decoding; `01 00` when sending |
| Does a mute group answer a mute query?                  | 4    | Yes                                         |
| Rate limits under fader drags                           | 10   | None; server coalesces fader commands       |
