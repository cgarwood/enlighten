# ONYX driver

Controls Obsidian ONYX cuelists over telnet. Driver id: `obsidian-onyx`.

ONYX has two telnet servers that take the same commands. Give Enlighten the address of
either; it works out which one it reached:

| Server                                             | Commands                                         | Feedback                                                        |
| -------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------- |
| **ONYX Manager** (recommended; usually port 2323)  | Go, release, pause/back, level, the release-alls | Which cuelists are active, their names, whether ONYX is running |
| **ONYX itself** (4.10 and later; port set in ONYX) | The same                                         | None: panels show what Enlighten last asked for                 |

Manager answers with a welcome banner naming itself and answers `QLList`; ONYX's own server
does neither. When Enlighten reaches ONYX's own server it says so in the device's status.
It remembers what it last asked for if the connection drops, but not when Enlighten restarts:
every cuelist then shows as off until it is used.

## Setting up ONYX

- **ONYX Manager:** Setup / Net Remote, tick _Enabled_ under Telnet Remote Server. Manager
  needs ONYX to be running.
- **ONYX itself:** Menu / Network-Remote / Telnet: turn on TCP, choose the network interface
  and the port.
- Neither server has a password: anything that can reach the port can run the lights. Keep it
  on a trusted network.
- Manager copes with a few clients at once (for example Companion and Enlighten) but not many.
  Panels don't connect to ONYX themselves: Enlighten makes the one connection for all of them.

OSC, MIDI and MIDI Show Control need a NOVA+ or better ONYX licence; whether telnet does is not
documented (see [TESTING.md](TESTING.md)). This driver uses only telnet, to work on as many
installations as possible.

## Config

| Field                            | Example                               | Notes                                                                                                   |
| -------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Cuelists                         | `1-20, 101` or `5=Walk-in; 12=Sermon` | Empty: every cuelist Manager lists. A name given here replaces ONYX's. Required with ONYX's own server. |
| Fade allowance (seconds)         | `10`                                  | See below. Longer than your longest fade.                                                               |
| Check active cuelists every (ms) | `1000`                                | Manager only. Every 300 ms while a fade allowance is running.                                           |

## Entities

| Key                                                                                                             | Capabilities                  | Command                                                      |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------ |
| `cuelist-<n>`, named from ONYX                                                                                  | switch                        | on: `GQL n` (if not already on); off: `RQL n`                |
|                                                                                                                 | level                         | `SetQLLevel n,0-255`                                         |
|                                                                                                                 | transport: next, previous     | next: `GQL n` (go: next cue); previous: `PQL n` (pause/back) |
| `release-all`, `release-all-dimmer-first`, `release-all-and-overrides`, `release-overrides`, `clear-programmer` | trigger                       | `RAQL`, `RAQLDF`, `RAQLO`, `RAO`, `CLRCLR`                   |
| `onyx` (Manager only)                                                                                           | status: Running / Not running | `IsMxRun`                                                    |

Turning a switch on sends a go only when the cuelist isn't already on: a go on an active
cuelist steps it to its next cue, which "on" doesn't mean. Use the transport's _next_ for that.

While ONYX isn't running, Manager says so and every cuelist and trigger goes offline.

## How state is kept

Manager reports a cuelist as active only once its fade-in has finished, and as inactive only
once its fade-out has, so its list can trail the lights by the length of the fade. Panels
expect confirmation within a few seconds. So:

- After a go or release, Enlighten shows the cuelist as asked **at once** and keeps showing it
  that way (a hold) until Manager's `QLActive` agrees, or until the fade allowance runs out.
  Then whatever Manager reports wins, and a go that ONYX ignored shows as off again (with a
  line in the log).
- While a hold runs, Enlighten checks `QLActive` every 300 ms; otherwise at the configured
  interval. `QLList` is re-read every 30 s and whenever an unknown cuelist turns up active, so
  new and renamed cuelists appear on their own. `IsMxRun` is checked every 5 s.
- A cuelist started or released on the console shows up after the next check plus the fade.
  Nothing on the telnet interface can make that faster.
- Levels can't be read from either server: a level shows the last one Enlighten sent.
- If Manager stops answering for three checks (at least 10 s), Enlighten reconnects.
- Manager's replies carry no id, so Enlighten sends one request at a time and checks that each
  reply looks like the answer it expects: a late reply to some other command is never read as
  the active list.

With ONYX's own server there is no feedback: what Enlighten last asked for is shown until it
asks for something else. A cuelist started on the console never shows.

## Not available

- **Go to cue** (`GTQ list,cue`) is in both servers, but point cues (`4.1`) don't work
  through Manager, and there is no capability for it yet: it waits on the `sequence`
  capability proposed in [presentation-software.md](../../docs/presentation-software.md).
- **ONYX Manager's schedules and actions** (`GSC`, `ACT`, `CMD`): not yet.
- **Cuelist levels, cue numbers and fade progress:** neither server reports them. OSC reports
  levels and LEDs, but only for the 20 main playbacks on the bank showing on the console, so
  not by cuelist; it's a possible addition for licensed consoles if the telnet lag is a
  problem in practice.

## Verified so far

On 2026-12-22, against ONYX Manager v4.0.1010 build 0 on a real show, with Companion connected too:

- The banner, `QLList`, `QLActive` and `IsMxRun` answer as expected. `QLList` isn't in number order.
- A go answers `200 ` and `QList:[0022] Song 1 - [Go] `; a release answers `222 Ok` and
  `QList:[0024] Song 3 - [Rel] `. Both end with `.`.
- Manager's active list changed 1.3 to 4.4 s after a go or release. The panel shows it within 0.1 s,
  and the fade allowance held it without a flicker.
- Cuelists that a cuelist's own macro starts or releases are followed: Song 2 swapped House Full for
  House Worship, and both showed correctly.

Not checked yet: levels, pause, release all, long fades, ONYX's own telnet server, and closing ONYX or
Manager. See [TESTING.md](TESTING.md) for the plan.
