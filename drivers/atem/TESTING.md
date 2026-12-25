# Testing the ATEM driver on a real switcher

For an agent (or person) on a network with a Blackmagic ATEM. The driver uses the
`atem-connection` library and is only partly tested on real switchers (see
[Findings](#findings)), so this plan checks each assumption it makes. Record the results under [Findings](#findings) and fix the code where
reality differs.

## Before you start: this switches live video

- **Ask the person you're working with** when it is safe, and what the program output feeds
  (side screens, stream, recording). Never during a service, rehearsal or stream.
- Steps 1 and 2 are read-only. **Step 3 changes program**: get a yes for it separately.
- Write down the program and preview source of each M/E first, and put them back at the end.
- `cut` swaps program and preview, so a second cut undoes the first.

## What you need

- The ATEM's IP address (ATEM Setup over USB, or the front panel) and its model.
- Node 24 and `pnpm install` done.
- Someone who can see the outputs and use ATEM Software Control or the hardware panel.
- UDP port 9910 open between this computer and the switcher.

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md).
Below, `CMD` stands for `node packages/server/scripts/command.ts`, and the device is labelled
`ATEM`.

## Steps

### 0. Before going on site

`node drivers/atem/test/probe.ts --check`. If the library can't load, Windows application
control is blocking its native font module: use Docker, Linux or macOS.

### 1. Read (read-only)

1. `node drivers/atem/test/probe.ts --host <ip> --listen 60`. It should connect within a couple
   of seconds and print the model, capabilities, inputs, keyers and macros.
2. Compare the inputs with ATEM Software Control: names, ids, and which M/Es each can be used
   on. Accented or empty names?
3. While it listens, have someone change preview, cut, run an auto transition and rename an
   input. Each should print at once. Record how program and preview are reported **during** an
   auto transition: when does program change, at the start or the end?
4. Record the model, and whether it has built-in streaming. This answers PLAN.md's open question
   about a live video source. Check the ports too: a USB webcam output isn't in this data.
5. Record the keyer and macro counts, the macro names, and the audio mixer: classic or Fairlight, and
   each source's type, port, mix option and gain. Compare the gains and on/off/AFV with the Audio page
   of ATEM Software Control: these conversions haven't been checked.

### 2. The driver, reading only

1. Add a "Blackmagic ATEM" device labelled `ATEM`, with the number of M/Es to show.
2. `CMD list atem`: `me1-program`, `me1-preview`, `me1-cut`, `me1-auto` (and `me2-…`), online.
3. `CMD watch atem/me1-program 30` while someone switches on the hardware: every change arrives.
4. Is the source list usable on a panel? It includes black, bars, colours, media players and
   possibly M/E outputs. Record any that should be hidden.
5. `CMD watch atem/me1-key-1 30`, `atem/dsk-1`, `atem/macro-status` and `atem/audio-<n>` while someone
   uses each on the switcher. Are the audio sources' names right?
6. Set "M/E buses to show" higher than the switcher has: only the real ones should appear.

### 3. Changes (with permission)

1. `CMD send atem/me1-preview source-select.select option=in-<n>`: preview changes on the
   switcher and the state confirms it. Preview isn't on air on most setups; check first.
2. `CMD send atem/me1-auto trigger.fire`: a transition at the switcher's own rate and style.
3. `CMD send atem/me1-cut trigger.fire`, twice: back where it began.
4. `CMD send atem/me1-program source-select.select option=in-<n>`: a direct switch on air.
5. `… option=in-9999` is refused, and nothing changes.
6. Put program and preview back.

**Keyers, macros and audio each need their own yes**: a keyer puts a picture over program, a macro can
do anything on the switcher, and audio may feed the stream. Write down each value first.

7. `CMD send atem/me1-key-1 switch.set on=true`, then `on=false`. The same for `atem/dsk-1`, and
   `atem/dsk-1-auto trigger.fire` twice: does the state change at the start or the end of the fade?
8. A macro the person has chosen: `CMD send atem/macro-<n> trigger.fire`. Does `macro-status` show it
   running? With one that has a user wait: `macro-continue`; with a long one: `macro-stop`.
9. On an unused audio source: `CMD send atem/audio-<n> level.set value=0.909` should read 0 dB on a
   classic mixer (`0.857` on Fairlight), `value=0` silence. Drag the fader on a panel: does it keep up?
10. `CMD send atem/audio-<n> mute.set muted=true`, then `false`, on a source set to on and one set to
    audio-follow-video: each should return to what it was.

### 4. Connection

1. Unplug the network cable at this computer. The device should go offline within about 10 s,
   and come back by itself with the right state after replugging. Record both times.
2. If the switcher may be restarted: the same.
3. With ATEM Software Control and Companion connected too, is anything refused or dropped? ATEMs
   accept a limited number of connections. Record how many were in use.
4. Leave it connected for 30 minutes and check the server log for errors or reconnects.

## Not built

Audio meters. The library has them for Fairlight mixers only, not for the classic mixer.

## Findings

2026-12-22, ATEM 1 M/E Production Studio 4K, protocol 8.1.1 (steps 1 to 3, in part):

- The library knows the model and connects at once. 1 M/E, 4 upstream and 2 downstream keyers,
  4 macros (all unnamed), no built-in streaming or recording. One input has an empty name.
- Preview, program and upstream keyer changes made on site arrive while the probe listens. A cut
  arrives as one update holding both program and preview.

- The driver's preview, cut, auto and direct program commands all worked, each reported back within
  50 ms. An unknown source is refused.
- After an auto transition (1 s here), program and preview change in the state at the **end**.

- After 130 s without a network (step 4.1): shown offline in 5 s, back by itself 29 s after it returned.

Keyers, macros and audio were added on 2026-12-24 and have only been tested against a fake: steps 1.5,
2.5 and 3.7 to 3.10 are still to do.

Not checked yet: a renamed input, steps 4.2 to 4.4, and how many connections are free.

| Question                                                    | Step | Driver assumption                                  |
| ----------------------------------------------------------- | ---- | -------------------------------------------------- |
| Does the library know this model and firmware?              | 1.1  | Yes                                                |
| Are the per-M/E availability flags right?                   | 1.2  | Yes; they decide the source list                   |
| What is reported during an auto transition?                 | 1.3  | Program and preview are shown as reported: right   |
| Is a lost connection noticed, and does the host recover it? | 4.1  | The library's `disconnected` event, then reconnect |
