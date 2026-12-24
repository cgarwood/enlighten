# Video capture

A webcam or USB capture card plugged into the Enlighten server, shown live on panels with the
`video` widget: the program output on a booth tablet, the stage camera at the door. The picture
is low resolution and a second or more behind the room, and always marked **Delayed**.

🧪 Built from ffmpeg's documentation and tested with ffmpeg's test pattern and fake device
lists. Not yet tried on a real capture card, on macOS or on Linux; see [TESTING.md](TESTING.md).

## What it needs

**ffmpeg** on the server, version 4.4 or newer, from the system's packages (`apt install ffmpeg`,
`brew install ffmpeg`, `winget install ffmpeg`), found on the PATH or at `ENLIGHTEN_FFMPEG`.
Enlighten never includes its own. Without it the device says "ffmpeg was not found" and offers
only the test pattern. The Docker image has Debian's ffmpeg; pass `/dev/video*` into the
container (see `docker-compose.yml`).

Sources, as the operating system offers them:

| System  | Through          | Notes                                                                                              |
| ------- | ---------------- | -------------------------------------------------------------------------------------------------- |
| Windows | DirectShow       | Listed by name (`Cam Link 4K`). Opened with a 64 MB real-time buffer, which HD capture cards need. |
| macOS   | AVFoundation     | Listed by name; screens are left out. Asked for 30 fps unless set, as many cameras refuse 29.97.   |
| Linux   | Video4Linux2     | `/dev/videoN`; capture cards often add extra nodes (metadata), so try the first of each card.      |
| Any     | ffmpeg (`lavfi`) | **Test pattern**: a moving card with a frame counter, no hardware needed.                          |

NDI and Blackmagic DeckLink cards need drivers and SDKs of their own and come later, as more
kinds of source (`ndi:`, `decklink:`); the server side doesn't change for them.

## Adding one

Admin › Devices › Add › Video capture. The form lists the devices the server sees now; plug one
in and reopen the form to see it. Its label names it in references: "Booth Camera" gives
`booth-camera/video`.

| Setting                | Default      | Notes                                                                                      |
| ---------------------- | ------------ | ------------------------------------------------------------------------------------------ |
| Source                 | first device | Or the test pattern.                                                                       |
| Delivery               | H.264 video  | JPEG stills: for very low frame rates, or panels that can't play H.264.                    |
| Picture size on panels | 640 × 360    | Scaled once on the server, keeping the picture's shape (bars if it differs).               |
| Frames per second      | 15           | For JPEG stills, 1–2 is usual: each still is a whole picture (10–30 kB at 640 × 360).      |
| Bitrate                | 600 kbit/s   | H.264 only. Each panel watching receives this much.                                        |
| Most panels at once    | 6            | Panels beyond it are told the limit is reached.                                            |
| Encoder                | Software     | Quick Sync, NVENC, VideoToolbox or VA-API where the server has one; falls back to libx264. |
| Capture size / rate    | device's     | Ask the device for a format, e.g. `1920x1080` and 30. Some capture cards need it.          |

## How it works

The driver lists devices (`ffmpeg -list_devices` on Windows and macOS, `ffmpeg -sources v4l2`
or `/dev` on Linux), checks every 15 s that the configured one is still plugged in (an unplugged
device is a lost connection, retried with backoff), and declares one entity, `video`, with the
[`video` capability](../../docs/driver-interface.md#live-video). It never touches the pictures.

The **server** runs ffmpeg when the first panel opens the picture, asking the driver how to open
the source, and stops it 10 s after the last panel leaves. One ffmpeg serves every panel watching
that source: it scales once, then encodes H.264 (Main profile, a keyframe
every second, no B-frames, `-tune zerolatency`) into fragmented MP4 about five times a second,
and JPEG stills once a second for snapshots and panels without Media Source. Panels receive it
over a WebSocket of their own (see [protocol.md](../../docs/protocol.md#live-video)); a panel
that joins late gets the cached init segment and starts at the next keyframe, and one that falls
behind skips to the next keyframe instead of queueing. If ffmpeg dies it is restarted with
backoff (1 s, 2 s, 4 s … 30 s) while panels watch, and the widget says why, e.g. "The capture
device is not connected or stopped answering". No pictures for 15 s restarts it too.

Server-wide, `ENLIGHTEN_VIDEO_MAX_STREAMS` (default 4) sources may encode at once and
`ENLIGHTEN_VIDEO_MAX_VIEWERS` (default 24) panels may watch at once, so video can't take over a
small server or the AV network.

On the test PC (Windows 11, ffmpeg 9.0.1), the test pattern at 640 × 360, 15 fps and 500 kbit/s
with libx264 reached a panel about 100 ms after the stream opened, at about 450 kbit/s. Chrome
played about 0.3 s behind the newest fragment it had. With six panels watching, the one ffmpeg used
about 2.5 % of one core and the server under 1 %.

## Verified so far

- Test pattern, Windows 11, ffmpeg 9.0.1 (gyan.dev): H.264 and JPEG to the server, one ffmpeg
  shared by several panels, viewer cap, stale and restart (2026-12-24).
- Not tried: any real capture card or webcam, macOS, Linux, Docker, hardware encoders.
