# Testing the ONYX driver against real ONYX

For an agent (or person) with access to an ONYX PC. The driver was written from the manual,
forum posts and other people's code, without ONYX; this plan checks each assumption it makes.
Record what you find in the README's "Verified so far" section and fix the code where reality
differs, the way the ProPresenter driver's history does (commits "ProPresenter: findings
from …").

ONYX is a free download for Windows and runs without Obsidian hardware (FREE mode), so most of
this can be done on any Windows PC with no console and no lights. Do that first.

## Before you start

- **On a console that runs a room, ask the person you're working with** which cuelists are
  safe to fire and when. Never during a service or rehearsal. `RAQL` and friends release
  everything, and `CLRCLR` throws away the programmer.
- On a test PC, load a show with a few cuelists, at least one with a long fade (10 s) and one
  with a point cue (`4.1`).
- Note the ONYX and ONYX Manager versions (Manager shows its version in its welcome banner).

## The probe

```
node drivers/onyx/test/probe.ts --host <ip> [--port 2323] [--listen <s>] [--send <line>]... [--watch <ms>]
```

It prints everything the server sends, raw and parsed. With no `--send` or `--watch` it only
listens. `--watch 250` polls `QLActive` and prints each change with the time since the last
`--send`.

## Steps

### 1. ONYX Manager, read-only

1. Connect with no `--send`. Expect the banner
   `200-…Welcome to Onyx Manager v… / 200-Type HELP… / 200`. Record it exactly.
2. `--send Help`. Compare with the command list in protocol.ts's sources; note anything new.
3. `--send QLList`, `--send QLActive`, `--send IsMxRun`. Expect `200 Ok`, data lines like
   `00018 - Name`, then `.`. Record: is the `.` always there; any blank lines; how names with
   unusual characters (accents, `-`, `=`) come out; what `QLActive` says with nothing active
   (`No Active Qlist in List`?).
4. `--send Bogus`. Expect the three-line `400` reply.
5. With ONYX closed but Manager running (if Manager allows): what do `IsMxRun`, `QLList` and
   `QLActive` return?

### 2. ONYX Manager, commands (changes the lights)

1. `--send "GQL <n>"`: record the exact reply (the driver guesses `200 Ok / MxCmd:… / .`).
   Same for `RQL`, `PQL`, `SetQLLevel <n>,128`, `RAQL`, `RAO`, `CLRCLR`, and `SQL <n>,128`
   (does Manager take `SQL` at all?).
2. **The lag**, the reason for the fade allowance: with a cuelist whose fade is 10 s,
   `--watch 250 --send "GQL <n>" --listen 30`. Record how long until it shows active. Then
   `--watch 250 --send "RQL <n>" --listen 30`: how long until it's gone? Repeat with a 0 s
   fade, to see Manager's own delay apart from the fade.
3. A go on an already-active cuelist: does it step to the next cue (as the driver assumes)?
   And on the last cue: does it wrap, stop or release?
4. `PQL` while fading and while not: pause, then back?

### 3. Several clients

With Companion (or a second probe) connected too, run step 1.3 a few times. Do both get
answers? Does a reply ever go to the wrong client? How many clients before Manager struggles?

### 4. ONYX's own telnet server

Turn it on in ONYX (Menu / Network-Remote / Telnet) and repeat steps 1 and 2 against its
port.

- Does it greet? What do `QLList` and `QLActive` return (a bare `400`?), and what does a
  command return, if anything?
- Do `GQL`, `SetQLLevel` and `GTQ <n>,4.1` work?
- Can two clients connect at once? (A forum post says only one.)
- Do Manager's server and ONYX's own server work at the same time? (An Obsidian developer said
  running both "could result in problems".)

### 5. Licensing

On a PC with no Obsidian hardware (FREE mode), and, if possible, with an NX-DMX (NOVA): does
telnet work in both, in Manager and in ONYX's own server? Is anything delayed or time-limited
like OSC playback is? This decides which installations the driver can serve.

### 6. The driver itself

`pnpm dev`, add an "Obsidian ONYX" device pointing at Manager, and check:

- The cuelists appear with ONYX's names; the status entity says Running.
- A go from a panel lights at once and stays lit through a long fade; a release goes off at
  once.
- A cuelist fired on the console lights on the panel after the fade.
- A go for a cuelist with no cues (or one ONYX ignores) goes back to off after the fade
  allowance, with a log line.
- Close ONYX (leaving Manager): cuelists go offline and the status says Not running; reopen it.
- Close Manager: the device reconnects when it's back.
- Point the device at ONYX's own server: the status warns there's no feedback.
