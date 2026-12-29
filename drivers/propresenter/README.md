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
| `presentation`                             | Presentation                | status: "Amazing Grace · slide 3 of 12"  | `presentation/slide_index`                                                                                  |
| `slide`                                    | Current slide               | status: the slide's text                 | `status/slide`                                                                                              |
| `look`                                     | Look                        | source-select over the saved looks       | `GET /v1/looks`, `look/current`, `GET /v1/look/{id}/trigger`                                                |
| `audience-screens`, `stage-screens`        | Audience / Stage screens    | power (on/off)                           | `status/audience_screens`, `status/stage_screens` (GET, PUT)                                                |
| `timer-<uuid>`                             | the timer's name            | clock: start, stop, reset, setDuration\* | `timers`, `timers/current`, `GET /v1/timer/{id}/{operation}`, `PUT /v1/timer/{id}`                          |
| `video-countdown`                          | Video countdown             | clock (read-only)                        | `timer/video_countdown`                                                                                     |
| `media`, `audio`                           | Media, Audio                | transport, now-playing, playhead clock   | `transport/{presentation,audio}/{current,time,play,pause}`, `GET /v1/trigger/{media,audio}/{next,previous}` |
| `clear-slide`, `clear-media`, … (7 layers) | Clear slide, Clear media, … | trigger                                  | `GET /v1/clear/layer/{layer}`                                                                               |
| `clear-group-<uuid>`                       | the clear group's name      | trigger, with its tint and icon          | `GET /v1/clear/groups`, `GET /v1/clear/group/{id}/trigger`                                                  |
| `macro-<uuid>`                             | the macro's name            | trigger, with its colour and icon        | `GET /v1/macros`, `GET /v1/macro/{id}/trigger`                                                              |
| `slides`                                   | Slides                      | sequence: the slides, with thumbnails    | `presentation/slide_index`, `presentation/{uuid}`, `playlist/{id}/{item}/{cue}/trigger`                     |
| `playlist`                                 | Playlist                    | sequence: the active playlist's items    | `playlist/active`, `playlist/{id}`, `playlist/{id}/{index}/trigger`, `playlist/{id}/next/trigger`           |
| `announcement`                             | Announcement                | sequence                                 | `announcement/slide_index`, `announcement/active/{next,previous}/trigger`                                   |
| `message-<uuid>`                           | the message's name          | message: show with its text fields, hide | `messages`, `POST /v1/message/{id}/trigger`, `GET /v1/message/{id}/clear`                                   |
| `prop-<uuid>`                              | the prop's name             | switch                                   | `GET /v1/props`, `GET /v1/prop/{id}/trigger`, `/clear`                                                      |
| `stage-message`                            | Stage message               | text (up to 1000 characters)             | `stage/message` (GET, PUT, DELETE)                                                                          |
| `stage-screen-<uuid>`                      | the screen's name + layout  | source-select over the stage layouts     | `stage/layout_map`, `stage/layouts`, `GET /v1/stage/screen/{id}/layout/{layout}`                            |
| `capture`                                  | Capture                     | switch, status ("Recording 0:12")        | `capture/status`, `GET /v1/capture/{start,stop}`                                                            |
| `library`, `playlists`                     | Library, Playlists          | browse: presentations, slides, items     | `libraries`, `library/{id}`, `playlists`, `playlist/{id}`, `…/trigger`                                      |
| `media-library`, `audio-library`           | Media, Audio                | browse: media and audio playlists        | `media/playlists`, `media/playlist/{id}?start=`, `audio/…`, `…/{item}/trigger`                              |

\* `setDuration` works on countdown timers only.

Live state comes from one `POST /v1/status/updates` stream. Looks, macros, clear groups and
props have no stream, so they are re-read every minute (props also when the props layer
changes); a new macro appears within a minute. Entity keys
use ProPresenter's UUIDs, so renaming a timer or macro keeps its key, while deleting and
recreating it makes a new one.

## Remote control: slides, playlists and arrangements

`slides`, `playlist` and `announcement` are `sequence`s: the items with their labels, group
names and colours, and the live one. A panel taps an item to go to it (`go { index, id }`); the
driver refuses if the item at that index is no longer the one the panel saw. The `library`,
`playlists`, `media-library` and `audio-library` entities are read on demand with `browse` and
fired with `browse.fire`, so a big library is never pushed to every panel.
`audio-library` follows the [music shape](../../docs/driver-interface.md#music-libraries), so
the `music-library` widget can show it: each file's artist and length, the one playing lit,
search across every audio playlist, and firing a playlist plays its first file.

`media-library` items say whether they are a video, a still or audio, and their length. The API has
nothing about looping. 🧪 The item types follow the document and haven't been checked against a real
ProPresenter.

Slide and media thumbnails are served through the server at
`/api/devices/<device>/assets/<path>`, from `GET /v1/presentation/{uuid}/thumbnail/{i}` and
`GET /v1/playlist/{id}/{item}/thumbnail/{cue}` (`?quality=400`). Slide paths end with a hash
of the presentation's content, so an edited slide gets a new path and no panel shows a stale
picture.

**Arrangements.** ProPresenter's endpoints don't agree on which arrangement their slide
numbers count in. Measured on 22.0.1 with a song whose playlist item uses one arrangement
and whose library default is another:

- The arrangement in effect is the governing playlist item's arrangement; failing that, the
  presentation's library default (`current_arrangement`); failing that, Master.
- `presentation/slide_index`, `trigger/next` and `trigger/previous` follow the arrangement in
  effect. `total_cues` is right only in the first update after a playlist trigger; later
  updates give the library default's count, so the driver counts the slides itself.
- `presentation/{uuid}/{i}/trigger`, `presentation/active/{i}/trigger` and
  `presentation/{uuid}/thumbnail/{i}` count in the **library default**, and the two triggers
  also take the presentation out of the playlist. `presentation/active/next/trigger` drops the
  playlist too.
- `playlist/{id}/{item}/{cue}/trigger` and `playlist/{id}/{item}/thumbnail/{cue}` count in the
  **playlist item's** arrangement and keep the playlist live.

So while a playlist item governs, the driver goes to slides and reads thumbnails through the
playlist endpoints, and steps with `trigger/next`/`previous`; otherwise it uses the
presentation endpoints with the library default. The slide list itself comes from
`GET /v1/presentation/{uuid}`, laid out by the arrangement in effect. That response has no
slide UUIDs, so item ids are `<presentation uuid>:<index>`.

**Macros and clear groups** carry the colour set in ProPresenter (a macro's `color`, a clear
group's `tint`) and their icon, from `GET /v1/macro/{id}/icon` and
`GET /v1/clear/group/{id}/icon`. ProPresenter 22 serves those icons as SVG, though the document
says PNG. The icon's path changes when another icon is picked (`image_type`, `icon`); a custom
icon replaced by another custom one keeps its path, so panels may show the old one for up to a
day.

Other things seen on 22.0.1 and handled: media and audio playlists page at 100 items
(`?start=`); `capture/status` sends `status_text` where the document says
`status_description`; a playlist item's arrangement is `arrangement_uuid`, absent for
non-presentation items.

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

Remote control, against the same ProPresenter (December 2026): a song fired from a playlist
gave 59 slides in the item's arrangement, going to slide 55 showed the right slide with the
playlist still live, and Next went to 56 as ProPresenter did; fired from the library it gave
74 slides in the library default with the live slide matching. Slide and media thumbnails
came through the asset route, and a 186-item media playlist paged correctly. Showing and
hiding a message, a prop on and off, setting and clearing the stage message, and changing a
stage screen's layout (and back) each came back through the stream.

Against **ProPresenter 21.4 on two Macs** (2026-12-22): next, previous, go to slide, clear slide and
media, go to playlist item, and looks all work. Different from 22.0.1, or new:

- **After a look change, the live slide is no longer reported** (`presentation/slide_index` is null and
  `presentation/active` has a null id, though the slide layer is on) until a slide is triggered.
  The stream sends nothing, so a connected driver keeps showing the right slide; one that connects
  in that state shows none. Repeated three times. Not handled yet.
- On one machine a playlist item with a one-slide arrangement always reports a null id, so `slides` stays
  empty for it; `playlist` is right. Cause unknown. Not handled yet.
- `audience-screens` is always off on a machine that outputs through an SDI card (a Blackmagic one
  here): ProPresenter's toggle only covers GPU outputs. Leave it off panels for such a machine.
- At the end of a playlist item, next only moves the focus to the next item, and a second press
  shows it; previous does the same at the start. With one-slide items every step takes two presses.

**Not yet verified:** the `overrunning` and `overran` timer states (a timer that allows
overrun); audio playback, as no audio playlist was set up; capture (it would start a
recording); and message text fields, as no message on the test machine had any.

## Not covered yet

Editing presentations, playlists or messages; timer and message fields other than text (a
message's timer and clock fields are sent back unchanged); video inputs; groups as triggers
(`presentation/active/group/{id}/trigger`).

## Discovery

The rule looks for `_proapiv1ws._tcp` over mDNS. Seen from ProPresenter 22.0.1 on Windows 11
(2026-12-25): it is announced only while ProPresenter Remote is on in the network settings, not with
Network alone. The port is the API's, and the TXT record holds only `path=/v1/ws`. The name is the
computer's, and Windows may add "(1)" to it, so nothing announced is a lasting id: a ProPresenter
whose address changes is offered as a new device. Not tried: ProPresenter on a Mac, or with only the
Stage app on.
