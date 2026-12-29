# Writing an Enlighten driver

A driver teaches Enlighten to talk to one kind of device: a mixer, a switcher, a router, a
media player. It turns the device's protocol into **entities** with typed **capabilities**,
reports their live state, and carries out commands.

The types live in [`packages/core/src/driver.ts`](../packages/core/src/driver.ts). The
[simulator driver](../drivers/simulator/src/index.ts) is the simplest complete example (its
fake devices are in [profiles](../drivers/simulator/src/profiles), one file each);
[Videohub](../drivers/videohub/src/index.ts) shows a real TCP protocol and
[ATEM](../drivers/atem/src/index.ts) shows wrapping an existing library, and
[ProPresenter](../drivers/propresenter/src/index.ts) shows an HTTP API with a streaming status
feed and clocks, and [Home Assistant](../drivers/homeassistant/src/index.ts) shows a device
whose entities come and go at run time.

## How a driver runs

Each configured device runs in **its own child process**. A small host inside that process
loads your driver and connects it to the server over IPC. You never see the IPC; you call
methods on a context object and implement a few methods yourself.

That isolation is deliberate: if your driver throws an uncaught exception, leaks memory or
blocks its event loop, only that device goes offline. The server restarts the process with
backoff (1 s doubling to 30 s), kills it if it stops answering heartbeats for 15 s, and stops
restarting it after more than 5 crashes in a minute. Every other device keeps running.

Because the process boundary is the trust boundary, the server validates everything a driver
sends (entity definitions, state, telemetry) and drops what is malformed, with a warning in the
log. Likewise, a driver only ever receives commands that have already been checked against the
entity, capability, action and parameter schema.

## A minimal driver

```ts
import { DriverError, defineDriver } from '@enlighten/core';

export default defineDriver({
  manifest: {
    id: 'acme-amp', // stable: stored with every device, never rename it
    name: 'Acme amplifier',
    version: '0.1.0',
    categories: ['audio'],
    keywords: ['amp', 'power amplifier'],
    configFields: [
      { type: 'textinput', id: 'host', label: 'IP address', minLength: 1 },
      { type: 'number', id: 'port', label: 'Port', default: 4000, min: 1, max: 65535 },
    ],
  },

  create(ctx) {
    let client: AcmeClient | undefined;

    return {
      async init(config) {
        client = await AcmeClient.connect(String(config.host), Number(config.port));
        client.on('close', () => ctx.connectionLost('Amplifier closed the connection'));
        client.on('volume', (v) => ctx.updateState('main', 'level', { value: v }));

        ctx.setEntities([{ key: 'main', name: 'Main output', capabilities: { level: {} } }]);
        ctx.updateState('main', 'level', { value: await client.getVolume() });
      },

      async destroy() {
        client?.close();
        client = undefined;
      },

      async handleCommand(command) {
        if (command.capability !== 'level') throw new DriverError('unsupported', 'Level only');
        await client!.setVolume(command.params.value); // resolves when the amp accepts it
      },
    };
  },
});
```

`categories` says where the driver is listed when an admin adds a device; the choices are
`DriverCategories` in `driver.ts`, and without one it is under "Other". `keywords` are never shown, only
searched: put in what people call the device and its model names, where the name and description don't
already say so.

The package exports the driver as its default export, and the manifest separately under
`./manifest`, so the server can list the driver without loading its code:

```json
"exports": { ".": "./src/index.ts", "./manifest": "./src/manifest.ts" }
```

Then add it to [`packages/server/src/drivers/registry.ts`](../packages/server/src/drivers/registry.ts).

[`packages/driver-kit`](../packages/driver-kit/src/index.ts) has what drivers share: `connectTcp`,
`fetchDevice` (HTTP with a time limit and errors a panel can show), and `reasonOf`, which finds
the useful part of an error. Use them where they fit; add to them once a second driver needs the
same thing.

## Lifecycle

| Method                           | When it is called                             | What to do                                                                                              |
| -------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `create(ctx)`                    | Once per process                              | Build your instance. Don't connect yet.                                                                 |
| `init(config, secrets)`          | To connect, and again after every reconnect   | Connect, call `setEntities`, report initial state, then resolve. Reject if the device can't be reached. |
| `handleCommand(command)`         | While connected                               | Send the command. Resolve when the device has accepted it.                                              |
| `getConfigFields()`              | Only with `dynamicConfig`; also before `init` | Return the settings form (see [Config fields](#config-fields)). Don't contact anything.                 |
| `configUpdated(config, secrets)` | Optional; when the admin edits the device     | Apply the change in place. If omitted, the host calls `destroy()` then `init()`.                        |
| `destroy()`                      | Before every reconnect, and on stop           | Close sockets, clear timers, remove listeners. Must not throw.                                          |
| `subscriptionsChanged(list)`     | Optional; after `init`, and on each change    | Note which events automations watch for, if that saves work (see [Events](#events)).                    |

**Reconnecting is the host's job, not yours.** If `init` rejects, or you call
`ctx.connectionLost(reason)`, the host calls `destroy()`, waits with exponential backoff, and
calls `init()` again. Don't write your own retry loop, and turn off any retry loop in a library
you use (see the ATEM driver), so every device follows one policy and one status display.

**Wrapping code that reconnects by itself.** If that can't be turned off, set
`managesConnection: true` in the manifest. `init` then only starts the driver, and may resolve before
the device is connected. The device is as connected as your last `ctx.updateStatus`: until you report
`ok` or `unknown_warning` its entities are offline and commands are refused. The host retries only
when `init` rejects. This is meant for hosting Companion modules; other drivers shouldn't need it.

**Status.** The host reports `connecting` before each `init`, `ok` when it resolves, and
`connection_failure` with the error message when it rejects. Call `ctx.updateStatus` yourself
only for something more specific, such as `authentication_failure`, `bad_config` or an
`unknown_warning` like "firmware is out of date". A failure status you set before `init`
rejects is kept.

A device with an `unknown_warning` counts as connected: its entities stay online and take
commands. Report `ok` once the problem is gone, or the warning stays. If the device can't be used,
say `disconnected` or one of the failure statuses instead. A warning reported during `init` is
shown once `init` resolves, and dropped if it rejects.

**Off or broken?** Not the driver's question: report that the device can't be reached, and the server
works out whether that is a problem from what powers it (an outlet, set in Admin › Devices). When
its power comes on, the host calls `init` at once and then every few seconds.

## The context

| Call                                        | Purpose                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `log(level, message)`                       | Write to the server log, tagged with the device.                                                                          |
| `updateStatus(status, message?)`            | Report connection status (see above).                                                                                     |
| `saveConfig(config, secrets?)`              | Change the device's own settings, such as a token from pairing. See [Config fields](#config-fields).                      |
| `setEntities(entities)`                     | Declare the device's full set of entities, replacing the previous set. Call it again whenever the device's shape changes. |
| `updateState(key, capability, state)`       | Report the **confirmed** state of one capability. Send the whole capability state, not a patch.                           |
| `setEntityAvailability(key, availability)`  | Take one entity offline while the device stays connected (e.g. a router output locked by someone else).                   |
| `publishTelemetry(key, capability, values)` | Send a high-rate, lossy reading such as a meter.                                                                          |
| `emitEvent(key, capability, event)`         | Report an incoming message (a MIDI note, a GPI) for automations to react to. See [Events](#events).                       |
| `connectionLost(reason)`                    | Ask the host to reconnect.                                                                                                |

Calling `updateState` with the same value repeatedly is fine: the server only forwards real
changes.

## Entities and capabilities

An entity is one controllable thing, named for a person running a service: "Channel 3", "LED
wall", "Program". Its `key` is unique within the device and must be a lowercase id segment
(`[a-z0-9][a-z0-9._-]*`). The server turns it into a full id,
`site/room/device/key`, e.g. `example-church/main-room/k3x9q2mw/ch3`.

An entity has **at most one capability of each type**. A mixer channel is one entity with
`level` and `mute`; an ATEM M/E is four entities (program, preview, cut, auto). If a device
has two of the same thing, make two entities.

If the device gives a thing its own colour or picture, as ProPresenter does for macros, pass
them on: `color` (`#rrggbb`) and `image` (an asset path, see
[Browsing and pictures](#browsing-and-pictures)) on the entity definition. Panels use them as
the widget's accent and icon unless the dashboard sets its own.

| Capability      | State                                                                      | Actions                                                           | Notes                                                                                                |
| --------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `level`         | `{ value: 0–1, db? }`                                                      | `set { value }`                                                   | Normalized fader position. Report `db` if the device gives one.                                      |
| `mute`          | `{ muted }`                                                                | `set { muted }`, `toggle`                                         |                                                                                                      |
| `power`         | `{ state }`                                                                | `set { state: on/off/standby }`, `toggle`                         | States: `on`, `off`, `standby`, `turning-on`, `turning-off`, `unknown`.                              |
| `source-select` | `{ selected, options[] }`                                                  | `select { option }`                                               | Options are in state because devices rename them live.                                               |
| `transport`     | `{ state: playing/paused/stopped, shuffle?, repeat? }`                     | `play`, `pause`, `stop`, `next`, `previous`, `seek`, …            | List supported actions in metadata; `seek { ms }`, `shuffle { on }`, `repeat`.                       |
| `trigger`       | none                                                                       | `fire`                                                            | Cut, auto, a macro, a cue.                                                                           |
| `now-playing`   | `{ title?, artist?, album?, artworkUrl?, image? }`                         | none                                                              | Position goes on a `clock`; `image` is an asset path.                                                |
| `status`        | `{ value, severity }`                                                      | none                                                              | Read-only text.                                                                                      |
| `clock`         | see below                                                                  | `start`, `stop`, `reset`, `setDuration { ms }`                    | Set `controllable: true` in metadata if it takes actions.                                            |
| `meter`         | telemetry                                                                  | none                                                              | See below.                                                                                           |
| `switch`        | `{ on }`                                                                   | `set { on }`, `toggle`                                            | An on/off flag that isn't a device's power (a relay, a helper).                                      |
| `sensor`        | `{ value: number/string/boolean/null }`                                    | none                                                              | Read-only reading; `unit` and `deviceClass` in metadata.                                             |
| `number`        | `{ value }`                                                                | `set { value }`                                                   | `min`, `max`, `step`, `unit`, `mode?` (slider/stepper) in metadata; reject values outside the range. |
| `text`          | `{ value }`                                                                | `set { value }`                                                   | Length limits, `pattern` and `password` in metadata.                                                 |
| `datetime`      | `{ value: ISO 8601 or null }`                                              | `set { value }`                                                   | `YYYY-MM-DD`, `HH:MM[:SS]` or both; `hasDate`, `hasTime` in metadata.                                |
| `climate`       | `{ mode, action?, current?, target?, targetLow?, targetHigh?, humidity? }` | `setMode { mode }`, `setTarget`                                   | Unit, range and `modes` in metadata.                                                                 |
| `color`         | `{ mode: temperature/hs/null, kelvin?, hue?, saturation? }`                | `setTemperature { kelvin }`, `setHs`                              | A light's colour; supported `modes` and kelvin range in metadata.                                    |
| `sequence`      | `{ index, count, title?, items?[] }`                                       | `next`, `previous`, `go { index, id? }`                           | Slides, a playlist, a cue list. `goTo: false` in metadata if it only steps.                          |
| `message`       | `{ visible, text, fields[] }`                                              | `show { fields? }`, `hide`                                        | An audience message with fields to fill in (`{name}` in `text`).                                     |
| `browse`        | none                                                                       | `fire { path }`                                                   | A tree read on demand; see [Browsing](#browsing-and-pictures).                                       |
| `run`           | `{ state, message?, startedAt?, endedAt?, steps[] }`                       | `start`, `stop`                                                   | A routine's progress. The server's automations and scripts use it.                                   |
| `checklist`     | `{ items[], done, total, complete }`                                       | `check`, `uncheck`, `reset`                                       | A list people tick off; meta has its sections. The server's checklists use it.                       |
| `midi`          | events                                                                     | `noteOn`, `noteOff`, `controlChange`, …                           | Send MIDI; incoming MIDI is reported as events.                                                      |
| `dmx`           | events                                                                     | `set { channel, value(s), fade? }`, `blackout`                    | Send DMX; changes on watched channels are reported as events.                                        |
| `rosstalk`      | events                                                                     | `send { command }`                                                | Send a RossTalk line; received lines are reported as events.                                         |
| `http`          | none                                                                       | `request { method?, path?, body?, … }`                            | A request to the device's web API.                                                                   |
| `remote`        | none                                                                       | `press { key, repeat? }`                                          | Remote-control keys; shared key names, accepted `keys` in metadata.                                  |
| `companion`     | none                                                                       | `press`, `down`, `up`, `rotate { direction }`, `setStep { step }` | Companion's buttons; each action takes `page`, `row` and `column`.                                   |
| `module`        | none                                                                       | `run { action, options? }`                                        | Anything a hosted Companion module can do, by the module's own names.                                |
| `button`        | `{ text, color, background, pressed, image? }`                             | `press`, `hold`, `release`, `rotate { direction }`                | A button on another system, as drawn there. Repeat `hold` each second while held.                    |
| `video`         | `{ state, viewers, reason?, since? }`, written by the server               | none                                                              | A live picture; implement `videoSource`. See [Live video](#live-video).                              |

The catalog, with full schemas, is in
[`packages/core/src/capabilities.ts`](../packages/core/src/capabilities.ts).

### TVs and other shared layouts

Some kinds of device come from many makers. For those, core fixes the entity layout as well
as the capabilities, so a dashboard or script written for one brand works with another: swap
the device and keep the entity keys. TV drivers build their entities with `tvEntities()` from
[`packages/core/src/tv.ts`](../packages/core/src/tv.ts):

| Key      | Capabilities                                | When                              |
| -------- | ------------------------------------------- | --------------------------------- |
| `tv`     | `power`, `source-select` (inputs), `remote` | always (each one the TV supports) |
| `volume` | `level`, `mute`                             | only if the TV reports its volume |
| `apps`   | `source-select` (installed apps)            | smart TVs                         |

- **Inputs** use shared ids from `tvInputId()`: `hdmi1`, `hdmi2`, `av1`, `component1`,
  `vga1`, `displayport1`, `usb1`, `tuner`, labelled with the TV's own (possibly renamed)
  input names. No input is selected while the TV is off or shows an app or its home screen.
- **Volume** is a separate entity, so a toggle bound to `tv` always means power. A TV that
  can only step its volume (Roku) has no `volume` entity; its remote's `volume-up`,
  `volume-down` and `mute` keys do that.
- **Remote keys** use the shared names in `RemoteKeys` (`home`, `back`, `up`, `select`,
  `play-pause`, `volume-up`, …). Map them to the device's codes and list the ones it accepts in
  the `remote` metadata; add any keys only your device has, named the same way.
- **Apps** use the platform's own ids, which differ between brands, plus `home` for the home
  screen.

The [Roku driver](../drivers/roku/src/index.ts) is the reference.

Wireless microphone receivers share a layout too. Each channel `n` is `rx-<n>` (`mute` if the
receiver has one, `meter`) and the sensors `rx-<n>-battery` (%), `-runtime` (minutes), `-pack`
(`live`, `muted`, `on` if the transmitter doesn't say, `off` if none is received), `-rf` (0–4 bars),
`-rf-level` (dBm) and `-frequency` (MHz). The channel strip widget takes the battery, pack and RF bars.
The [Shure driver](../drivers/shure/README.md) is the reference.

### Commands and confirmation

`handleCommand` should resolve when the device **accepts** the command, for example when a
Videohub answers `ACK`, and throw a `DriverError` when it refuses. It should not report the new
state itself. The panel shows the change as pending until your driver reports the device's
confirmed state through `updateState`, normally because the device sent its own update.
That way the panel shows what the device actually did, not what was asked for.

Throw `DriverError(code, message)` with one of these codes; the message is shown to the user:

| Code             | Meaning                                              |
| ---------------- | ---------------------------------------------------- |
| `invalid_params` | The device doesn't have that input, preset, etc.     |
| `unsupported`    | This entity can't do that.                           |
| `not_found`      | The item asked for no longer exists (browse, asset). |
| `unavailable`    | The device or entity can't take commands right now.  |
| `device_error`   | The device refused (e.g. `NAK`).                     |
| `timeout`        | The device didn't answer.                            |

Any other thrown error is reported as `device_error`. The server also times commands out
after 5 s whatever the driver does.

### Browsing and pictures

Some things are too big to push as state: a presentation library, a media bin. An entity with
`browse` is read a level at a time. Implement `handleBrowse({ entity, path })` and return
`{ path, title, parent?, items[] }`; `path` is `null` for the top level, and each item's `path`
is a string you make up and get back, either to open it (`folder: true`) or in
`browse.fire { path }` (`fire: true`). Validate every path you are given: it comes from a
panel. Throw `DriverError('not_found', …)` for one that no longer exists. An item can instead
describe an `option` of an action (its type, choices and default), which the module host uses to give
the editors their forms.

Pictures (slide thumbnails, artwork) go in `image` on a browse item or a sequence item, as a
path into the device: `presentation/<uuid>/3/<version>`. A media bin's items can also say what they
are with `media` (`video`, `image` or `audio`) and `durationMs`, which panels show on the tile. Implement `fetchAsset(path)` to return
`{ contentType, data }`; the server serves it at `/api/devices/<device>/assets/<path>`, caches
it for an hour (64 MB in all) and allows only images, up to 8 MB each. Put a version in the
path, such as a hash of the content, whenever the picture can change, because panels cache it
for a day.

#### Music libraries

A music source (Spotify, ProPresenter's audio bin, the simulator's player) browses in a shape the
`music-library` widget understands, so the widget works with any of them:

- The top level lists playlists (`folder: true`, plus `fire: true` if one can be played whole),
  optionally under `header` items.
- A playlist's level sets `kind` ("Playlist"), `detail` ("12 songs · 48 min"), `image`, and
  `fire: true` when firing the level's own `path` plays it from the start. Its items are tracks:
  `label` the title, `detail` the artist, `durationMs`, `fire: true`, and `active: true` on the
  one playing now.
- `search: { placeholder? }` on the top level says the source can search. The panel then sends
  `query` with a browse request; return a level with `query` set and the matches grouped under
  `header` items ("Playlists", "Songs"). Queries are at most 200 characters.

Firing a track plays it in its playlist, so playback carries on with the next track. See the
[Spotify driver](../drivers/spotify/src/library.ts) and ProPresenter's `audio-library`.

### Signing in to an online account

A driver for an online service (Spotify) can ask the admin to sign in with OAuth instead of
typing a password. Set `signIn: { label, help? }` in the manifest and implement two methods:

- `beginSignIn({ redirectUri, state })` returns `{ url }`, the service's sign-in page. Build it
  with the given `redirectUri` and `state`; with PKCE, keep the verifier by `state`.
- `finishSignIn({ redirectUri, state, url })` gets the address the service sent the browser back
  to. Check its `state`, exchange the code, and save the token with
  `ctx.saveConfig({}, { refreshToken })` (a `secret-text` field marked `hidden`).

The server makes the one-time `state` (ten minutes), refuses another device's, and serves the
redirect at `http://127.0.0.1:<port>/api/sign-in/callback`, a loopback address that services
accept without HTTPS. When the admin's browser is on another computer that page can't load, so
Admin › Devices has a box to paste the address into. The device must be running (it may be
reporting `authentication_failure`). Report "not signed in" with that status rather than
rejecting `init`, so the host doesn't keep reconnecting.

### Clocks

A clock is sent as a reference point plus a direction, not as a stream of ticks:

```ts
{ kind: 'countdown', ms: 300_000, at: Date.now(), rate: -1, durationMs: 300_000 }
```

The current value is `ms + rate × (now − at)`. Panels compute it every frame, so the display is
smooth with no traffic while the clock runs. Send a new reference point when the clock starts,
stops, seeks or is reset, and when the device's own value drifts from the prediction by more
than the clock's tolerance (`toleranceMs` in metadata). The server's copy is therefore never
off by more than that tolerance plus network delay.

Set `overrun: true` when a countdown passes zero. If the device itself reports an event such
as "timer complete", report it the moment it arrives; automations should act on what the
device reports rather than on a predicted time.

Clocks are not frame-accurate across devices: every command crosses the network. Devices that
must follow timecode exactly should read it directly; Enlighten can display it.

### Events

Some devices don't have state so much as things that happen: a key pressed on a MIDI
controller, a GPI from a vision mixer, a lighting console moving a channel. A capability with
an `event` schema (`midi`, `dmx`, `rosstalk`) reports them with `ctx.emitEvent`, and
automations react with a trigger of the same name (`trigger: midi`, with filter fields such as
`channel: 3, note: 19`; see [automations](automations.md#midi-dmx-and-rosstalk)).

Events are not stored and not sent to panels. Nobody configures a device with what to listen
for: when an automation's trigger is armed, the server sends the device that trigger's filter,
and the host in the driver's process drops every event that no filter matches before it
leaves the process. So call `emitEvent` for every message you receive; the unwatched ones cost
a function call. The host also caps a device at 200 events a second.

A driver that would do real work to produce events nobody wants can implement
`subscriptionsChanged(subscriptions)`, which receives the current filters after every `init`
and whenever they change. The Art-Net driver uses it to compare only the DMX channels some
trigger watches, and only reports a channel when its value changes.

### Live video

A camera or capture card is an entity with `video`. Its metadata says what panels receive:
`mode` (`h264` or `jpeg`), `width`, `height`, `fps`, and optionally `maxViewers` and `source`
(what it shows). The driver never handles the pictures. The server runs ffmpeg itself, once per
source however many panels watch, and asks the driver how to open the source each time it starts
one: implement `videoSource(entityKey)` and return a `VideoSource`
([`packages/core/src/video.ts`](../packages/core/src/video.ts)):

```ts
async videoSource(key) {
  return {
    input: ['-f', 'dshow', '-rtbufsize', '64M', '-i', 'video=Cam Link 4K'], // ends with -i
    label: 'Cam Link 4K',
    mode: 'h264',
    width: 640, height: 360, fps: 15,
    bitrateKbps: 600,
    encoder: 'libx264', // or h264_qsv, h264_nvenc, h264_videotoolbox, h264_vaapi
    maxViewers: 6,
  };
}
```

`input` is only ffmpeg's input side; scaling, encoding and fragmenting are the server's. Throw a
`DriverError('unavailable', …)` when the source can't be opened now. Only the server knows who is
watching, so it writes the entity's `video` state (`idle`, `starting`, `live`, `stale`, `error`
with a `reason`, and `viewers`); drivers don't report it. Treat a device that is unplugged as a
lost connection (`connectionLost`), so the device shows why and the host retries; the server stops
the encode meanwhile and tells the panels. A new kind of source (NDI, DeckLink) is a driver that
returns different input options: see [drivers/video-capture](../drivers/video-capture/README.md).

### Telemetry

Audio meters and other high-rate readings go through `publishTelemetry`, never `updateState`.
They are not stored, never trigger automations, and may be dropped: the host sends at most one
frame per entity every 16 ms, and the server sends each client at most what it asked for (20
a second by default), skipping frames when a client falls behind. A `meter` frame is one number
per channel listed in the entity's `meter` metadata, in its `unit`.

## Discovery

If the device announces itself on the network, say how in the manifest, and **Admin › Devices** offers
it with its settings filled in. Rules are plain data: your driver isn't run to find anything.

```ts
discovery: [
  {
    mdns: { type: 'blackmagic', txt: { class: 'AtemSwitcher' } }, // _blackmagic._tcp
    id: '{txt.unique id}',
    config: { host: '{address}' },
  },
  // or: { ssdp: { st: 'roku:ecp' }, id: '{usn}', config: { host: '{address}', port: '{port}' } }
],
```

- **What to match.** `mdns` takes the service `type` without underscores, `protocol` (default `tcp`)
  and optionally `name`, `port` and `txt` values, where `*` stands for anything. `ssdp` takes a search
  target. Any rule that matches will do. Match narrowly: a wrong offer is worse than none.
- **What to fill in.** `config` holds settings by id. Texts may use `{address}`, `{port}`, `{host}`,
  `{name}`, `{usn}` and `{txt.<key>}`; a list gives alternatives, and the first whose values were all
  announced is used. A setting that is just `{port}` is a number.
- **`id`** is what stays the same when the address or name changes, such as a serial number. With it,
  Enlighten can offer the new address when a device that worked can't be reached any more. Without
  one, leave it out: the device is then recognised by its address only.
- **`name`** is what to call the device. The default is the announced name.

The server ([`discovery/`](../packages/server/src/discovery/service.ts)) listens in a process of its own
and asks by multicast every five minutes; it never tries addresses. It adds and changes nothing
without an admin. Announcements come from anyone on the network, so treat them as hints: the driver
must still check what it connects to.

To see what a device announces, use `dns-sd -B _services._dns-sd._udp` on a Mac, or
`avahi-browse -art` on Linux. Test a rule in
[`match.test.ts`](../packages/server/src/discovery/match.test.ts), and say in the driver's README whether
it has been seen from a real device.

## Config fields

`manifest.configFields` is a subset of Bitfocus Companion's config fields
(`@companion-module/base` 2.x), with the same names and properties, so a Companion module's
fields render in the same form:

| `type`        | Properties                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `textinput`   | `default?`, `minLength?` (1 = required), `regex?` (`"/pattern/flags"`)                                                 |
| `secret-text` | `default?`, `minLength?`. Stored separately, passed as `secrets`, never shown again or exported unless the admin asks. |
| `number`      | `default`, `min`, `max`, `step?`                                                                                       |
| `checkbox`    | `default`                                                                                                              |
| `dropdown`    | `choices: { id, label }[]`, `default`                                                                                  |
| `static-text` | `value` (help text in the form)                                                                                        |

All fields also take `id`, `label`, `tooltip?`, `description?`, `width?` (columns out of 12) and
`hidden?` (kept with the settings but not shown).
The server validates config against these fields before saving and before starting the
driver.

A driver can change its own settings with `ctx.saveConfig(config, secrets?)`. Only the values given
change, and `init` gets them the next time; the driver isn't restarted. For something an admin
shouldn't see, use a `secret-text` field marked `hidden`. The server checks only the kind of values
here, not the form's limits, so give ones the form accepts.

If the form is only known once your code runs, set `dynamicConfig: true` in the manifest, leave
`configFields` empty and return the form from `getConfigFields()`. To add a device, the server loads
the driver in a process of its own and calls `create` and `getConfigFields`, but never `init`: nothing
may be contacted before an admin has saved the settings. It checks the form and refuses one with
unknown field types or repeated ids.

## How this maps to Companion

The interface follows Companion's module model, so that Companion modules can run behind it. The
[module host](../drivers/companion-module/README.md) does that:

| Companion `InstanceBase`                      | Enlighten                                                            |
| --------------------------------------------- | -------------------------------------------------------------------- |
| `getConfigFields()`                           | `manifest.configFields`, or `getConfigFields()` with `dynamicConfig` |
| `init(config, isFirstInit, secrets)`          | `init(config, secrets)`                                              |
| `configUpdated(config, secrets)`              | `configUpdated(config, secrets)`                                     |
| `destroy()`                                   | `destroy()`                                                          |
| `saveConfig(config, secrets)`                 | `ctx.saveConfig(config, secrets)`, but only what is given changes    |
| `updateStatus(status, message)`               | `ctx.updateStatus(status, message)`; same status values              |
| `log(level, message)`                         | `ctx.log(level, message)`                                            |
| `setActionDefinitions` + action callbacks     | Capability actions, handled in `handleCommand`                       |
| `setFeedbackDefinitions`, `checkFeedbacks`    | Entity state, reported with `updateState`                            |
| `setVariableDefinitions`, `setVariableValues` | Read-only capabilities such as `status` and `now-playing`            |

Where they differ: Companion modules reconnect by themselves, while Enlighten drivers leave it
to the host (unless they set `managesConnection`); and Enlighten actions are typed capability actions
rather than free-form actions. The module host passes a module's own actions through `module.run`.
Device-specific actions of native drivers that fit no capability are not covered yet. Named things
that are simply fired, such as ATEM macros, are a `trigger` each.

## Testing a driver

- Put protocol parsing in pure functions and test them against examples from the device's
  documentation.
- Test the driver with `recordingContext()` from `@enlighten/driver-kit/testing` and either a fake
  device server (see the Videohub tests) or a fake of the library you wrap (ATEM). The recorder
  follows the server's rules: it throws on entities, states and events the server would refuse.
  The same module has `eventually`, `until`, `freeTcpPort` and a base class for fake TCP devices.
- Say in the test file what a fake can't prove: a fake built from the same documentation as the
  driver won't catch a misreading of that documentation. Only real hardware will.
- Run it for real with `pnpm dev`, then add the device on the Devices page.
