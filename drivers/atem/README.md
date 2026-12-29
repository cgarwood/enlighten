# Blackmagic ATEM driver

Controls an ATEM switcher through the `atem-connection` library, which keeps a full copy of the
switcher's state, so changes made anywhere show at once.

## Entities

| Key                              | Capabilities    | Notes                                                                             |
| -------------------------------- | --------------- | --------------------------------------------------------------------------------- |
| `me<m>-program`, `me<m>-preview` | `source-select` | Options `in-<ATEM input id>`, those available on that M/E.                        |
| `me<m>-cut`, `me<m>-auto`        | `trigger`       |                                                                                   |
| `me<m>-key-<k>`                  | `switch`        | An upstream keyer on air. Cuts in and out.                                        |
| `dsk-<k>`                        | `switch`        | A downstream keyer on air. Cuts in and out.                                       |
| `dsk-<k>-auto`                   | `trigger`       | Fades that keyer in or out at the switcher's own rate.                            |
| `macro-<n>`                      | `trigger`       | Each recorded macro, numbered by its slot from 1. Named as on the switcher.       |
| `macro-status`                   | `status`        | Idle, or the macro running or waiting. Only if there are macros, as the next two. |
| `macro-stop`, `macro-continue`   | `trigger`       | Continue is for macros with a user wait.                                          |
| `audio-<n>`                      | `level`, `mute` | An audio source, by its ATEM audio id (1001 is usually XLR, 2001 media player 1). |
| `audio-<n>-1`, `audio-<n>-2`     | `level`, `mute` | Instead of `audio-<n>` for a Fairlight input split into two mono sources.         |
| `audio-master`                   | `level`         | An ATEM's master has no mute.                                                     |

**Audio** is the same for the older "classic" mixer and Fairlight. The fader runs evenly in dB from
−60 dB to the top (+6 dB classic, +10 dB Fairlight), and its bottom is silence. An ATEM source is off,
on, or "audio follow video"; off is shown as muted, and unmuting restores what it was before. If it was
already off when Enlighten connected, unmuting sets it to on. A source that follows video counts as
unmuted even while its input isn't on program.

There are no audio meters. Program, preview, cut, auto and reconnecting work on a real ATEM 1 M/E
Production Studio 4K (2026-12-22); controlling keyers, macros and audio is not verified yet.

## Discovery

ATEM is found over mDNS (`_blackmagic._tcp`, class `AtemSwitcher`), as in Companion's module.
**Not yet seen from a real device** (rule written 2026-12-25).
