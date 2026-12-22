# Testing the Art-Net driver with a real console or node

For an agent (or person) on a network with a lighting console or Art-Net node. Packet layouts
are tested against the specification, but no real device has accepted or sent one yet. Record
the results under [Findings](#findings).

## Before you start: this can take over the lights

- **Every universe Enlighten sends is sent whole: all 512 channels, with 0 for each channel never
  set.** Setting one channel on a universe that ONYX also sends will fight the console, and can
  black out the rig or make fixtures and motors jump.
- **Never send to a universe in use**, or to a broadcast address, until step 4. Ask the lighting
  person for an **unused universe** and one node or fixture that is safe.
- Fog, lasers, pyro, motors and relays must be off, or not on the test universe.
- Sending starts at the first `dmx.set` or `dmx.blackout` and then repeats every second **until the
  device is disabled or deleted**, not when the command ends. A node may hold the last look
  after that.
- **To stop at once: disable the device** on the Devices page.
- Receiving (step 1) sends no DMX, but it does answer discovery, so consoles will list Enlighten.

## What you need

- The addresses and universe numbers in use, from the lighting person. Consoles often count
  universes from 1; Art-Net counts from 0.
- This computer's address on the lighting network. If it has several adapters (Wi-Fi too), set it
  as the device's "Local address".
- The firewall on this computer must allow incoming UDP 6454.
- No other Art-Net program receiving on this computer, including ONYX and DMX-Workshop.
- Wireshark (filter `artnet`) helps to settle disagreements.

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md).
Below, `CMD` stands for `node packages/server/scripts/command.ts`, and the device is labelled
`ArtNet`.

## Steps

### 1. Receive (sends no DMX)

1. Add an "Art-Net" device labelled `ArtNet` with **"Send to" empty** and receiving on.
2. Does the console or DMX-Workshop list it, with the right name and address?
3. Have the console send a universe to this computer. Incoming DMX doesn't show on an entity, so
   save this as `automations/dmx_test.yaml` in the dashboards folder, with a real universe and
   channel:

   ```yaml
   alias: DMX test
   triggers:
     - trigger: dmx
       entity: artnet/dmx
       universe: 1
       channel: 20
       above: 127
   actions:
     - delay: 1s
   ```

4. `CMD watch enlighten/automation.dmx_test 60` while someone moves that fader past half: it runs
   once. Moving it around above half doesn't run it again; going below and back up does.
5. Which universe number did the trigger need, compared with the console's own? Record the
   offset.

### 2. Send to nothing important

1. If you have a program that shows Art-Net on **another** computer, send to that computer's
   address first: set "Send to" and the unused universe.
2. `CMD send artnet/dmx dmx.set channel=1 value=255`, then `value=0 fade=3`,
   then `channel=1 values=[255,128,0]`. Check values, channel numbers and fade.
3. Disable the device. Sending stops.

### 3. Send to the agreed node (with permission)

1. Set "Send to" to that node's **own address**, not a broadcast. Check the universe twice.
2. Repeat step 2.2 on a safe channel. Does the light follow? Is the fade smooth?
3. `CMD send artnet/dmx dmx.blackout`.
4. Disable the device. What does the node do: hold, go dark, or go back to the console?

### 4. Alongside the console (optional; the lighting person decides)

Only if the node merges sources. Record the merge mode and what happens when each side stops.

### 5. Wrap up

Black out the test universe, disable the device, delete `automations/dmx_test.yaml`, and have the
lighting person check that the console controls everything.

## Findings

Nothing yet. Record the date, console or node, its firmware, and the answer to each step.

| Question                                         | Step | Driver assumption          |
| ------------------------------------------------ | ---- | -------------------------- |
| Do consoles discover it?                         | 1.2  | Yes, from its ArtPollReply |
| Universe numbering compared with the console's   | 1.5  | 0-based port address       |
| Does a node accept our packets and refresh rate? | 3.2  | Yes, at least one a second |
| What does a node do when we stop?                | 3.4  | Depends on the node        |
