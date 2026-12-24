# Testing video capture on real hardware

For an agent (or person) at a server with a webcam or USB capture card. The driver and the
server's relay were built from ffmpeg's documentation and tested with ffmpeg's test pattern and
recorded device lists. Record the results under [Findings](#findings), fix the code where reality
differs, and add the device list ffmpeg printed to `src/devices.test.ts`.

## Before you start

- A capture card fed from the switcher shows whatever is on the program output. Watching it
  changes nothing on the switcher, but **ask before plugging or unplugging anything** in the rack,
  and never during a service, rehearsal, stream or recording.
- Opening a capture device takes it away from any other program using it (OBS, a streaming PC).
  Ask whether anything else uses it first.
- Check `ffmpeg -version`: 4.4 or newer. Record the version and where it came from.

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md).
Below, `CMD` stands for `node packages/server/scripts/command.ts`, and the device is labelled
`Booth Camera`.

## Steps

### 1. Listing (read-only)

1. List devices the way the driver does, and save the output (it has no serial numbers, but
   check):
   - Windows: `ffmpeg -hide_banner -list_devices true -f dshow -i dummy`
   - macOS: `ffmpeg -hide_banner -list_devices true -f avfoundation -i ""`
   - Linux: `ffmpeg -hide_banner -sources v4l2`, and `ls /dev/video*`
2. Admin › Devices › Add › Video capture: does the Source list match? Is anything listed that
   isn't a camera (a virtual camera, an audio-only device, a metadata node)?
3. List the card's formats: `ffmpeg -hide_banner -list_options true -f dshow -i "video=<name>"`
   (Windows), `-f v4l2 -list_formats all -i /dev/video0` (Linux). Record them.

### 2. One panel

1. Add the device with its defaults, labelled `Booth Camera`. `CMD list booth-camera`: `video`,
   online, state `idle`.
2. Put a `video` widget on a test dashboard and open it on an iPad (Safari) and on a desktop
   browser. Record: time to the first picture, the delay (film a clock in front of the camera,
   or a stopwatch on the program output, next to the panel), whether it plays smoothly.
3. Server log: the ffmpeg command, and any warnings ("real-time buffer too full" means dropped
   frames: try Capture size / rate).
4. `CMD watch booth-camera/video 30` while opening and closing the page: `starting`, `live`,
   viewers counted, `idle` about 10 s after the last panel closes.
5. JPEG: set the widget's `format: jpeg`, and the device's Delivery to JPEG stills at 2 fps.

### 3. Load

1. Open the picture on four panels at once. `ps`/Task Manager: exactly **one** ffmpeg, and its CPU.
   Record CPU at 640 × 360 and 1280 × 720, software and (if the server has one) hardware encoder.
2. Set Most panels at once to 2 and open a third: it says the viewer limit is reached.
3. Put one panel on a weak Wi-Fi spot: does it stay near live (it should skip, not fall behind)?

### 4. Failures

1. **With permission**, unplug the capture card while a panel watches: the widget should say the
   device is not connected within a few seconds, and the device show "… was unplugged" within
   15 s. Plug it back in: the picture should return by itself.
2. Open the card in another program first (OBS), then in Enlighten: record the message.
3. Choose a hardware encoder the server doesn't have: the log should say it fell back to libx264
   and the picture should still come.
4. Rename ffmpeg away (or set `ENLIGHTEN_FFMPEG` to a wrong path) and restart: the device should
   say "ffmpeg was not found".

### 5. Docker (Linux)

Pass `/dev/video0` and `group_add: video` as `docker-compose.yml` describes, and repeat step 2.

## Findings

None yet.
