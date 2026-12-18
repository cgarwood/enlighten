# ProPresenter driver

Controls ProPresenter 7 through its network API, as documented by Renewed Vision at
<https://openapi.propresenter.com/> (API version 1.0). Driver id: `renewedvision-propresenter`.

## Setting up ProPresenter

In ProPresenter, open **Settings > Network**, turn on **Enable Network**, and note the port
(50001 unless changed). Add the device in Enlighten with that machine's address and port.

The API has no password: anything that can reach that port can control ProPresenter. Keep it
on a network that only trusted machines can join.

## Entities

| Key                                        | Name                        | Capabilities                             | API                                                                                                         |
| ------------------------------------------ | --------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `next`, `previous`                         | Next slide, Previous slide  | trigger                                  | `GET /v1/trigger/next`, `/previous`                                                                         |
| `presentation`                             | Presentation                | status: "Amazing Grace · slide 3"        | `presentation/slide_index`                                                                                  |
| `slide`                                    | Current slide               | status: the slide's text                 | `status/slide`                                                                                              |
| `look`                                     | Look                        | source-select over the saved looks       | `GET /v1/looks`, `look/current`, `GET /v1/look/{id}/trigger`                                                |
| `audience-screens`, `stage-screens`        | Audience / Stage screens    | power (on/off)                           | `status/audience_screens`, `status/stage_screens` (GET, PUT)                                                |
| `timer-<uuid>`                             | the timer's name            | clock: start, stop, reset, setDuration\* | `timers`, `timers/current`, `GET /v1/timer/{id}/{operation}`, `PUT /v1/timer/{id}`                          |
| `video-countdown`                          | Video countdown             | clock (read-only)                        | `timer/video_countdown`                                                                                     |
| `media`, `audio`                           | Media, Audio                | transport, now-playing, playhead clock   | `transport/{presentation,audio}/{current,time,play,pause}`, `GET /v1/trigger/{media,audio}/{next,previous}` |
| `clear-slide`, `clear-media`, … (7 layers) | Clear slide, Clear media, … | trigger                                  | `GET /v1/clear/layer/{layer}`                                                                               |
| `clear-group-<uuid>`                       | the clear group's name      | trigger                                  | `GET /v1/clear/groups`, `GET /v1/clear/group/{id}/trigger`                                                  |
| `macro-<uuid>`                             | the macro's name            | trigger                                  | `GET /v1/macros`, `GET /v1/macro/{id}/trigger`                                                              |

\* `setDuration` works on countdown timers only.

Live state comes from one `POST /v1/status/updates` stream. Looks, macros and clear groups have
no stream, so they are re-read every minute; a new macro appears within a minute. Entity keys
use ProPresenter's UUIDs, so renaming a timer or macro keeps its key, while deleting and
recreating it makes a new one.

## Timing

ProPresenter reports timers as whole seconds, so a timer clock on a panel can be up to a second
from ProPresenter's own display (the clock's `toleranceMs` is 1000). The video countdown has no
running state in the API; the driver treats it as running while its value changes. Anything
that must happen at an exact moment should be triggered from ProPresenter itself.

## Verified so far

Against **ProPresenter 22.0.1 on Windows** (December 2026), reading only:

- connecting, the entity list, and initial state for every entity
- the update stream: one JSON object per update, each followed by `\r\n\r\n`; current values are
  sent as soon as it opens; `timer/system_time` ticks every second and serves as a heartbeat
- slide changes (text, presentation name, slide number and count), within about 0.1 s
- timers starting, stopping and resetting; while a timer runs, no extra updates were needed
  (ProPresenter ticks every second and the prediction held)
- look changes, media play/pause/stop with name, length and playhead, and the video countdown
- the macro list item shape, which the document leaves out

Commands, each confirmed by the state ProPresenter reported back about 0.1 s later: next and
previous slide, looks (and an unknown look refused), timer start, stop, reset and set duration,
a 5-second countdown running out (`complete` at zero), media play, pause and next, clearing the
media, audio and slide layers, stage and audience screens on and off, a macro, and a clear
group.

Seen on ProPresenter 22 but not in the document, and handled: an empty layer is reported as an
item with empty `uuid` and `name`; slide text can use `\r\n`; `slide_index` includes
`total_cues`; clearing the slide layer leaves `status/slide` unchanged, so the driver also
watches `status/layers`; a command with nothing to act on (audio "next" with no audio
playlist) answers 404.

Setting a countdown's duration doesn't change the time it shows until it is reset; that is how
ProPresenter behaves.

**Not yet verified:** the `overrunning` and `overran` timer states (a timer that allows
overrun), and audio playback, as no audio playlist was set up.

## Not covered yet

Triggering a specific presentation, cue or playlist item; layer status (`status/layers`);
stage messages, props, announcements and capture.
