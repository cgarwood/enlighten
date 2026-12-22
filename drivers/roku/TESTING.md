# Testing the Roku driver on a real TV

For an agent (or person) on a network with a Roku TV. The driver was written from Roku's ECP
documentation and tested against a fake TV built from it. Record the results under
[Findings](#findings) and fix the code where reality differs. Repeat the steps for **each
model**: power states and wake behaviour differ between them.

## Before you start

- **Ask which TV is safe to use** and when: these may be showing slides or signage.
- Set the TV up as the [README](README.md#setting-up-the-tv) says: Fast TV start on, network
  control allowed, and a fixed address. Record the original settings.
- Note the input it is on, and put it back at the end.

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md).
Below, `CMD` stands for `node packages/server/scripts/command.ts`, and the device is labelled
`Test TV`.

## Steps

### 1. Read (read-only)

1. `node drivers/roku/test/probe.ts --host <ip> --listen 120`. Record the model, Roku OS version
   and `supports-…` lines.
2. Check the input list: is each input mapped to the right id (`hdmi1`, `av1`, `tuner`)? What id
   does a **renamed** input have, and is Live TV `tvinput.dtv`? Add `--raw` to see the XML; it
   holds serial numbers, so don't commit it as is.
3. With the TV's own remote, while the probe runs: change input, open an app, press Home, let the
   screensaver start, turn the TV off, wait a minute, turn it on. Record the `power-mode` for
   each. Anything the driver shows as `unknown` needs adding to `powerStateOf` in `src/ecp.ts`.
4. **Leave it off for at least 30 minutes** (overnight if you can) and probe again. Does it still
   answer? This decides whether a Sunday morning power-on works at all.

### 2. The driver

1. Add a "Roku TV" device labelled `Test TV`. `CMD list test-tv`: `tv` and `apps`, online.
2. Off and on: `CMD send test-tv/tv power.set state=off`, then `state=on`. Record how long each
   takes to act and to be confirmed.
3. Inputs: `CMD send test-tv/tv source-select.select option=hdmi1`, and each other input. Then
   the same **with the TV off**: does the input key wake it, and does it land on the input?
4. Apps: `CMD send test-tv/apps source-select.select option=home`, then an installed app's id.
5. Keys: `CMD send test-tv/tv remote.press key=volume-up repeat=3`, then `volume-down`. Are all
   three presses counted? Try `mute`, `home` and `back`.
6. On the TV, set "Control by mobile apps" to Limited and send a command: it should fail with the
   message that names the setting. Set it back.

### 3. Connection

1. Unplug the TV's power: the device should show disconnected after two missed polls (up to about
   12 s), and recover by itself once it is back.
2. Turn Fast TV start off, turn the TV off, wait: does it stop answering, as the README says?
   Turn it back on.
3. Leave it connected for 30 minutes. Is polling every 3 s any trouble to the TV?

### 4. In a sequence

Run a script that turns the TV on, waits for `state('test-tv/tv') == 'on'` with a 60 s timeout, and
selects the input. This is step 3 of PLAN.md's Sunday power-on.

## Findings

2026-12-22, three PN70-R851-26U TVs, Roku OS 16.0.4. Reading on all three, commands on one:

- Device info, inputs and apps read as expected. Inputs map to `hdmi1` to `hdmi3`, `av1` and
  `tuner`; Live TV is `tvinput.dtv`.
- Pressing Home shows no app id for about half a second, then app 562859 "Roku Dynamic Menu" of type
  `home`. The driver didn't know that type and now treats it as the home screen.
- Going back to HDMI 1 with the remote showed at once.

- **Off** is `power-mode` `Ready`, and the TV keeps answering (checked for about 10 s). Off and on are each
  confirmed within 0.6 s; after power on it returns to its last input in about a second.
- Inputs are confirmed in 1.6 to 2.8 s, passing through the home screen, so `apps` shows Home briefly.
- **An input key does not wake a TV that is off:** no answer, and it stays off. For about the first
  second after `PowerOn` the key gets no answer either. `PowerOn`, wait for `PowerOn` to be reported, then
  `/launch/tvinput.hdmi2` works in about a second, and the driver now does that.
- Volume and mute keys are accepted; nobody checked that all three presses counted.

- After 30 minutes off (step 1.4), all three still answered at the first try, in about 0.3 s, still
  `Ready`. Companion was connected to them meanwhile, which may have kept them awake.
- Choosing HDMI 1 after those 30 minutes turned one on: on in 1.1 s, HDMI 1 confirmed in 1.7 s.

Not checked yet: a night off, a renamed input, steps 2.6, 3 and 4.

| Question                                     | Step | Driver assumption                                       |
| -------------------------------------------- | ---- | ------------------------------------------------------- |
| `power-mode` when off                        | 1.3  | `DisplayOff`, `Ready`, `Suspend` or `Headless` mean off |
| Still answers after a long time off?         | 1.4  | Yes, with Fast TV start                                 |
| Ids of renamed inputs and Live TV            | 1.2  | Unchanged; `tvinput.dtv`                                |
| Do input keys wake a TV that is off?         | 2.3  | No (real TV): power on first, then launch               |
| Are key presses 120 ms apart all registered? | 2.5  | Yes                                                     |
