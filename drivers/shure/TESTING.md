# Testing the Shure driver on a real receiver

For an agent (or person) on a network with a Shure ULX-D, QLX-D, SLX-D or Axient Digital receiver. The
driver was written from documents and has only met a fake. Record results under
[Findings](#findings), and fix the code and the fake where reality differs.

## Before you start

- **Ask first**, and never during a service, rehearsal, stream or recording.
- Step 1 only reads. **Step 2 turns on metering**, a setting on the receiver. **Step 3 mutes a
  microphone.** Get a yes for each.
- Is something else using the receivers (Wireless Workbench, Companion)? Step 2 may change how often it
  gets levels.

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md). `CMD` below
stands for `node packages/server/scripts/command.ts`, and the device is labelled `Shure`.

## Steps

### 1. Read (read-only)

1. `node drivers/shure/test/probe.ts --host <ip> --listen 60`. It should print everything the receiver
   knows. Record the model, firmware, and **each channel's METER_RATE** (the starting state).
2. If it doesn't connect or answer, look in the receiver's network menu for a setting that allows
   third-party control, and record its name.
3. While it listens, switch a transmitter off and on, press its mute if it has one, and rename a channel.
   Does each print at once? How long after switching off does the transmitter become unknown?
4. Compare battery, runtime and frequency with the receiver's display.

### 2. The driver (turns metering on)

1. Add a "Shure wireless receiver" labelled `Shure`. `CMD list shure`: seven entities per channel.
2. Run the probe again. SAMPLE lines appear only if metering is shared between connections; record it.
   None may say UNKNOWN FORMAT.
3. `CMD watch shure/rx-1-rf-level 30` and `rx-1-rf`, walking away with the transmitter: do the bars match
   the receiver's own? Record dBm at each step of its display.
4. Compare the `rx-1` meter on a dashboard with the receiver's audio meter while someone talks.
5. `rx-1-pack` with the transmitter off, on and muted, for each kind of transmitter.

### 3. Mute (with permission; ULX-D and Axient)

`CMD send shure/rx-1 mute.set muted=true`, then `false`: the receiver should show it, and the sound stop.
Mute it on the receiver too: the state should follow.

### 4. Connection

1. Unplug the network for a minute. The device should go offline within about 35 s and come back.
2. With Wireless Workbench and Companion connected too, is anything refused?
3. Restore each METER_RATE recorded in step 1 if anyone depends on it.

## Findings

None yet.
