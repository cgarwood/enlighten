# Testing the Videohub driver on a real router

For an agent (or person) on a network with a Blackmagic Videohub. The driver was written from
Blackmagic's protocol document (v2.3) and tested against a fake built from the same document,
so only a real router can show a misreading. Record the results under [Findings](#findings) and
fix the code where reality differs.

## Before you start: this reroutes live video

- **Ask the person you're working with** when it is safe, and for **one output that nobody is
  watching** to test on. Never during a service or rehearsal.
- Steps 1 and 2 are read-only. Save the probe's output from step 1: its routing block is the
  record of how to put everything back.
- Only route the agreed output, and put it back at the end.

## What you need

- The router's IP address (Videohub Setup over USB, or its front panel) and model.
- Node 24 and `pnpm install` done. TCP port 9990 reachable.
- Someone with Videohub Software Control or the front panel.

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md).
Below, `CMD` stands for `node packages/server/scripts/command.ts`, and the device is labelled
`Videohub`. The protocol numbers ports from 0; the driver from 1, as on the chassis.

## Steps

### 1. Read (read-only)

1. `node drivers/videohub/test/probe.ts --host <ip> --listen 60 --ping`.
2. Check the first dump. The driver is ready only after the device, input label, output label and
   routing blocks have all arrived **and** the router says `Device present: true`. Are all four
   there? How long did they take?
3. Record the protocol version, the model, and every block marked "ignored by the driver".
4. Compare labels with Videohub Software Control. If any has an accent or symbol, does it come
   out right? (The document doesn't give the encoding; the driver assumes UTF-8.)
5. Is `PING:` answered with `ACK`?
6. While it listens, have someone change the test output's route, rename a port, and lock and
   unlock the test output. Each should arrive as a block holding only the changed line. What
   letter does a lock made by another client show (`L` expected)?

### 2. The driver, reading only

1. Add a "Blackmagic Videohub" device labelled `Videohub`.
2. `CMD list videohub`: one entity per output, with the router's labels, all online.
3. `CMD watch videohub/out-<n> 30` while someone reroutes it: the change arrives at once.
4. Lock the output elsewhere: it shows offline, "Locked on the router by another user". Unlock:
   it comes back.

### 3. Changes (with permission, on the agreed output)

1. `CMD send videohub/out-<n> source-select.select option=in-<m>`: accepted, the state confirms
   it, and the picture changes. Record how long it takes.
2. Lock the output elsewhere and send again: refused, and the route doesn't change.
3. `… option=in-999` is refused.
4. Put the route back.

### 4. Connection

1. Unplug the network cable at this computer. The driver pings every 10 s and waits 5 s for the
   answer, so the device should go offline within about 15 s, then recover by itself.
2. If the router may be restarted: the same, and the routes are right afterwards.
3. With Videohub Software Control and Companion connected too, does anything get dropped?

## Findings

**Discovery**: not yet seen from a real router. The rule (mDNS `_blackmagic._tcp`, class `Videohub`) is as
in Companion's module. When it is found, check that its TXT record has `unique id`.

2026-12-22, Smart Videohub 20 x 20, protocol 2.7 (steps 1 to 3, in part):

- Device, both label blocks, locks and routing all arrive within 60 ms, then `CONFIGURATION`
  (`Take Mode: true`) and `END PRELUDE`, which the driver ignores.
- `PING:` is answered with `ACK`.
- Reroutes made elsewhere arrive as a routing block holding only the changed output.

- The driver's route changes are accepted and confirmed within 60 ms. An unknown input is refused.

- After 130 s without a network (step 4.1): shown offline in 13 s, back by itself 11 s after it returned.

Not checked yet: accented labels, renames, locks, and steps 4.2 and 4.3.

| Question                                      | Step | Driver assumption                     |
| --------------------------------------------- | ---- | ------------------------------------- |
| Which blocks arrive on connect?               | 1.2  | Device, both label blocks, routing    |
| Label encoding                                | 1.4  | UTF-8                                 |
| Unknown blocks (an end-of-prelude marker?)    | 1.3  | Ignored                               |
| Is every change answered with `ACK` or `NAK`? | 3.1  | Yes, in the order they were sent      |
| Lock letter for another client's lock         | 1.6  | `L`; the output then shows as offline |
