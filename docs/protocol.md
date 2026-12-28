# Client protocol

How panels, admin pages and other clients talk to an Enlighten server. Live state and commands
go over one WebSocket; configuration goes over a small REST API.

Message types are defined in [`packages/core/src/protocol.ts`](../packages/core/src/protocol.ts).

## Who can connect

Both need a signed-in person or an adopted panel, identified by an HttpOnly cookie:

- **People** sign in with `POST /api/auth/login`, which sets `enlighten_session`. A session
  lasts 30 days from its last use.
- **Wall panels** never sign in. A tablet asks to pair, shows a code, and an admin enters that
  code (see [Adopting a panel](#adopting-a-panel)). The tablet then holds `enlighten_panel`, a
  long-lived token that is renewed each time it loads the app.

| Role       | WebSocket (state and commands) | REST                                  |
| ---------- | ------------------------------ | ------------------------------------- |
| Panel      | Yes                            | `GET /api/settings`, its own status   |
| Technician | Yes                            | The above, plus changing own password |
| Admin      | Yes                            | Everything                            |

Not yet enforced: limiting a panel or technician to the dashboards assigned to them. That
arrives with dashboards.

Every REST route is admin-only unless the table below says otherwise. A request without a
valid cookie gets `401`; one whose role is too low gets `403`.

Browsers send cookies with requests made by other pages on the same host, even on another
port. So a `POST`, `PUT` or `DELETE`, or a WebSocket upgrade, that carries an `Origin` header
is refused with `403` unless the origin is the server's own (scheme, host and port), or is
listed in `ENLIGHTEN_TRUSTED_ORIGINS`.

Commands record who sent them (user or panel) in the server log.

## Entity ids

Every entity has an id of the form `site/room/device/entity`, each part a lowercase id segment:

```
example-church/main-room/k3x9q2mw/ch3
```

The site and room ids are set when the server first starts (from `ENLIGHTEN_SITE_NAME` and
`ENLIGHTEN_ROOM_NAME`) and never change, so ids stay stable; their display names can be
changed. The device part is a generated id; the entity part comes from the driver.

The `room` part names the server, not one of the rooms it holds: a server can hold several rooms
(Admin › Rooms), and moving a device from one to another doesn't change its entities' ids. An
entity's room is in its definition instead (below).

## WebSocket

Connect to `/ws`. Every message, in both directions, is a JSON object with a `type`.

### On connect

Without a valid cookie, the server closes the connection at once with code **4401**. It does
the same to an open connection when its session ends: sign-out, a password or role change, the
user being disabled or removed, or the panel being removed. A client that gets 4401 should
check `GET /api/auth/status` instead of reconnecting.

Otherwise the server sends `welcome` straight away:

```json
{
  "type": "welcome",
  "protocol": 1,
  "serverTime": 1797550000000,
  "site": { "id": "example-church", "name": "Example Church" },
  "room": { "id": "main-room", "name": "Main Room" },
  "configVersion": "3f9a1c07-4"
}
```

`configVersion` changes whenever dashboards or automations do, and is also sent with
`dashboards-changed { configVersion }`. If it differs after a reconnect, that message was missed:
fetch what is shown again.

A panel then gets `lock`, and again whenever it changes: whether it is locked (see
[automations](automations.md#locking-panels)). While `locked`, the server refuses the panel's
commands, except its emergency buttons'. `since` is the server time it locked. `pinLength` is there
if it has a PIN, with `relockMinutes`, how long that opens it. While the PIN has it open, `openUntil`
is when it locks again. `null` in either means until it next locks. People get
`{ "type": "lock", "locked": false }`. Everyone gets `panel-locks-changed` when some panel locks or
opens: lists of panels and the overview should be fetched again.

```json
{ "type": "lock", "locked": true, "since": 1797550000000, "pinLength": 4, "relockMinutes": 15 }
```

A panel or person that may not change some [variables](automations.md#variables) (their "who
may change it" leaves it out) then gets `read-only`, with why, and again whenever that changes
(an empty `entities` when nothing is read-only any more). Show those entities greyed out; the
server refuses commands to them with `not_allowed`. `variables-changed` tells pages that list
variables to fetch them again.

```json
{
  "type": "read-only",
  "entities": { "example-church/main-room/enlighten/variable.service_type": "Technicians only" }
}
```

A client may send `{ "type": "hello", "protocol": 1 }`. If the server speaks a different
protocol version it replies with an `unsupported_protocol` error and closes the connection.

### Subscribing to state

```json
{ "type": "subscribe", "entities": ["example-church/main-room/k3x9q2mw/ch1"] }
{ "type": "subscribe", "entities": "*" }
```

The server answers with a `snapshot` of the entities that exist now, then sends changes as they
happen:

| Message                                                                              | Meaning                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `snapshot { entities }`                                                              | Current definition, state and availability of each entity.                                                                                                                                                                         |
| `state { entityId, capability, state }`                                              | The confirmed new state of one capability (the whole capability state).                                                                                                                                                            |
| `availability { entities }`                                                          | Entities that went offline or came back, with the reason.                                                                                                                                                                          |
| `entities { upsert, remove }`                                                        | Entities added, redefined or removed (e.g. a device was disabled).                                                                                                                                                                 |
| `device-status { deviceId, status, message?, condition, conditionReason?, behind? }` | Sent to every client, subscribed or not. `status` is the connection as the driver reports it; `condition` is what it means: `online`, `connecting`, `starting`, `off`, `maybe-off`, `problem` or `disabled` (see [Power](#power)). |

A subscription to an id that doesn't exist yet stays in place: when the device connects, its
entities arrive as `entities` upserts. An id that was asked for but isn't in the snapshot doesn't
exist (any more): drop it, or a panel that was offline keeps showing it. `unsubscribe` takes the same form as `subscribe`.

An offline entity keeps its last known state; show it, but disabled, with the reason.

An entity's `definition.name` is the name to show: the **friendly name** an admin gave it under
Admin › Entities, else the driver's. When a friendly name is set, `definition.driverName` holds
the driver's. `definition.room` and `definition.zone` (each `{ id, name }`) say where it is: its
own room and zone if an admin gave it one, else its device's. Enlighten's own entities (scripts,
scenes, checklists) are in the room their YAML's `room:` names. Without rooms, both are absent.

```json
{
  "id": "…/ch3",
  "key": "ch3",
  "name": "Pastor mic",
  "driverName": "Input 3",
  "room": { "id": "main-room", "name": "Main room" },
  "zone": { "id": "q4m2x8ka", "name": "Stage" },
  "deviceId": "k3x9q2mw",
  "capabilities": {}
}
```

When an admin changes names, rooms or zones, or moves a device, the entities affected arrive again as `entities` upserts,
and every client gets `{ "type": "entity-labels-changed" }`, so pages that list them (Admin ›
Entities, the editors' entity pickers) can fetch them again.

### Commands

```json
{
  "type": "command",
  "id": "c42",
  "command": {
    "entityId": "…/ch1",
    "capability": "mute",
    "action": "set",
    "params": { "muted": true }
  }
}
```

`id` is any string up to 64 characters, chosen by the client. The server answers with
`command-result`:

```json
{ "type": "command-result", "id": "c42", "ok": true }
{ "type": "command-result", "id": "c42", "ok": false,
  "error": { "code": "unavailable", "message": "Cannot connect" } }
```

`ok: true` means the device **accepted** the command, not that it has happened. The confirmed
result arrives as a `state` message. A panel should:

1. show the requested value at once, marked as pending;
2. clear the pending mark when a `state` message matches the request, or when `command-result`
   arrives and the current state already matches;
3. on a failed `command-result`, or if nothing matching arrives within a few seconds, go back
   to the device's real state and show the error.

Error codes: `unknown_entity`, `unsupported`, `invalid_params`, `not_found`, `unavailable`,
`device_error`, `timeout` (the server waits up to 5 s for a device), `locked` (this
panel is locked), `busy` (e.g. a script that is already running), `not_allowed` (a variable
this panel or person may not change).

While a fader is dragged, send at most about 20 commands a second. The server also coalesces
`level.set` commands per entity: while one is on its way to the device, newer ones replace each
other, so only the latest is sent next.

### Browsing

An entity with the `browse` capability (a presentation library, a media bin) is read on
demand, a level at a time:

```json
{ "type": "browse", "id": "b7", "entityId": "…/library", "path": null }
{ "type": "browse-result", "id": "b7", "ok": true,
  "result": { "path": null, "title": "Libraries", "items": [
    { "path": "lib:…", "label": "Songs", "folder": true } ] } }
```

`path` is `null` (or left out) for the top level, otherwise an item's `path` from an earlier
result. An item with `folder: true` opens with another `browse`; one with `fire: true` is
fired with the command `browse.fire { path }`. `parent` says where "back" goes, and `active`
marks what is live on the device. A failure answers `ok: false` with an `error` as for
commands (`not_found` when the item is gone). The server waits at least 10 s for the device.

A level that offers `search` can be searched: send `query` (up to 200 characters) with the
`browse`, and the result comes back with `query` set. Music sources also give a level `kind`,
`detail`, `image` and `fire` (firing the level's own `path` plays it), and items `detail` and
`durationMs`; see [Music libraries](driver-interface.md#music-libraries).

Items and sequence items can carry an `image`: a path to fetch from
`GET /api/devices/<device>/assets/<path>` (signed in). It answers an image with
`cache-control: private, max-age=86400`; the path changes when the picture does. `404` if the
device has no such picture, `503` if it is offline, `504` if it didn't answer.

### Telemetry

High-rate, lossy readings (audio meters) use a separate subscription:

```json
{ "type": "telemetry-subscribe", "entities": ["…/ch1", "…/ch2"], "maxRateHz": 20 }
```

The server batches the latest frame per entity into one message per interval:

```json
{
  "type": "telemetry",
  "frames": [{ "entityId": "…/ch1", "capability": "meter", "values": [-18.5, -19.2] }]
}
```

Frames are dropped, never queued, when a client's connection has a backlog, so meters can never
delay `state` or `command-result` messages. `telemetry-unsubscribe` stops them.

### Clocks and server time

A `clock` capability's state is a reference point, not a ticking value:

```json
{ "kind": "countdown", "ms": 300000, "at": 1797550000000, "rate": -1, "durationMs": 300000 }
```

Its value at server time `t` is `ms + rate × (t − at)`. To display it, estimate server time
from `welcome.serverTime`, refined with `ping`:

```json
→ { "type": "ping", "id": "p1" }
← { "type": "pong", "id": "p1", "serverTime": 1797550000123 }
```

`serverTime + roundTrip / 2 − Date.now()` is the offset to add to the browser's clock.

### Noticing a dead connection

When Wi-Fi drops or a tablet sleeps, neither side is told. The server sends a WebSocket ping
every 15 s, which browsers answer by themselves, and drops a client that misses a whole round. A
page can't see those, so a client should send its own `ping` every few seconds and on waking,
and reconnect if the server then stays silent. The web app asks every 10 s and waits 8 s (3 s on
waking), so old values never look live for more than about 18 s.

### Errors

A message that isn't valid JSON or doesn't match the protocol gets
`{ "type": "error", "code": "bad_message", "message": "…" }`; the connection stays open.

## Live video

A `video` entity's pictures never go over the state WebSocket. Each picture a panel shows has
a WebSocket of its own, with the same cookies and `Origin` rule as the state one:

```
GET /api/video/<entity id, URL-encoded>/stream?format=h264   (or format=jpeg)
```

Any signed-in person or panel may watch. The server sends text messages (JSON) and binary ones:

```json
← { "type": "status", "state": "starting" }
← { "type": "start", "format": "h264", "mode": "h264", "mime": "video/mp4; codecs=\"avc1.4d401e\"", "width": 640, "height": 360, "fps": 15 }
← (binary) init segment: ftyp + moov
← { "type": "status", "state": "live" }
← (binary) a media fragment (moof + mdat), from a keyframe on, about five a second
```

- **`h264`**: fragmented MP4 for the browser's Media Source (`ManagedMediaSource` on iPad and
  iPhone, `MediaSource` elsewhere). After each `start`, reset the player, create a SourceBuffer
  for `mime` and append the binary messages in order. A new `start` means a new encode (ffmpeg
  restarted, or the settings changed). Keyframes come every second, so a panel starts within
  about a second, and plays about a second behind the room.
- **`jpeg`**: each binary message is one whole JPEG; draw the latest. A source whose `mode` is
  `jpeg` sends these whatever was asked for: `start.format` says which arrived.
- **`status`**: the source's state: `starting`, `live`, `stale` (pictures stopped a few seconds
  ago), `error` with a `reason` (the server retries with backoff while anyone watches), `idle`.
  The same values are the entity's `video` state, with `viewers`.

A panel that can't keep up is skipped ahead to the next keyframe rather than sent a growing
backlog. Instead of streaming, the server may send
`{ "type": "refused", "reason", "message" }` and close the socket: `not-found` (4404), the
source is offline (`unavailable`, 4503), or a limit is reached (`viewer-limit`, `stream-limit`,
4429). The limits are each source's own viewer cap (its settings) and two server-wide ones:
`ENLIGHTEN_VIDEO_MAX_STREAMS` sources encoding at once (default 4) and
`ENLIGHTEN_VIDEO_MAX_VIEWERS` panels watching at once (default 24). The encode stops 10 s after
the last panel leaves; the web app lets go of its streams while the page is hidden.

`GET /api/video/<entity id>/snapshot` (any signed-in person or panel) answers the latest still
as `image/jpeg`, starting the source for a moment if nobody is watching; `504` if no picture
arrives within 8 s.

## REST API

All bodies are JSON. Validation failures return `400` with `{ error, details? }` or, where a
form field is at fault, `{ error, fields: { fieldId: "message" } }`.

### Signing in

| Method and path           | Access | Purpose                                                                                                                                                                                                       |
| ------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`         | Anyone | `{ ok: true }`                                                                                                                                                                                                |
| `GET /api/auth/status`    | Anyone | `{ setupRequired, setupStep?, principal }`. `principal` is `{ kind: "user", user }`, `{ kind: "panel", panel: { id, name } }` or `null`. `setupStep` (admins only) is where an unfinished first-run setup is. |
| `POST /api/auth/setup`    | Anyone | `{ username, displayName?, password }`: creates the first admin and signs them in. Works only while there are no accounts.                                                                                    |
| `POST /api/setup/site`    | Admins | `{ siteName, roomName }`: names the site and makes its first room, during first-run setup only (`409` after). Sets the ids in entity ids too, until there are devices or dashboards.                          |
| `PUT /api/setup/step`     | Admins | `{ step }`: `site`, `devices` or `dashboard`; `null` finishes the first-run setup. `204`.                                                                                                                     |
| `POST /api/auth/login`    | Anyone | `{ username, password }` → status, and sets the session cookie. `401` if wrong. After 10 failures from one address in 15 minutes, `429` with `Retry-After`.                                                   |
| `POST /api/auth/logout`   | Anyone | Ends the session. `204`.                                                                                                                                                                                      |
| `POST /api/auth/password` | People | `{ currentPassword, newPassword }`. Signs the user out everywhere else. `204`.                                                                                                                                |

Usernames are compared case-insensitively. Passwords are 8–256 characters, stored as scrypt
hashes; session and panel tokens are stored only as SHA-256 hashes.

### Adopting a panel

1. The tablet calls `POST /api/pairing`. It gets `{ status: "pending", code, expiresAt }` and an
   `enlighten_pairing` cookie, and shows the code. Codes look like `K7PQ-4XMN` and expire after
   10 minutes.
2. An admin calls `POST /api/panels` with `{ code, name }`. The code is matched ignoring case,
   spaces and dashes.
3. The tablet polls `GET /api/pairing` every few seconds. Once adopted, it gets
   `{ status: "adopted", panel }` and its `enlighten_panel` cookie, exactly once. If it gets
   `{ status: "expired" }`, it starts again.

`GET /api/pairings` lists the tablets waiting (address, user agent, times) but not their
codes, so the admin has to read the code off the tablet itself. Each address can have 3
requests waiting at once, and 20 in all.

| Method and path          | Access | Purpose                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/pairing`      | Anyone | Start pairing (above).                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /api/pairing`       | Anyone | Poll pairing (above).                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/pairings`      | Admin  | Tablets waiting to pair.                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /api/panels`        | Admin  | Adopted panels: `{ id, name, room?, formerNames?, createdAt, adoptedBy?, lastSeenAt?, connected, lock? }`. `lock` is `{ when, relockMinutes, hasPin, locked, openUntil?, unreadable? }`; without it, nobody has chosen yet and the panel never locks.                                                                                                                                           |
| `POST /api/panels`       | Admin  | `{ code, name, lock? }`: adopt → `201`. `404` if no tablet shows that code.                                                                                                                                                                                                                                                                                                                     |
| `PUT /api/panels/:id`    | Admin  | `{ name?, room?, lock? }`: rename (lists that use its old name still include it), set its home room (`null` clears), which picks its start dashboard, or its lock: `{ when, pin?, relockMinutes? }`. `when` is `{ entity: '<device id>/<entity key>', is }` (`true`/`false`, or a choice's option) or `null` for never. A `pin` left out is kept; `null` removes it. `404` for an unknown room. |
| `POST /api/panel/unlock` | Panel  | `{ pin }`: open this panel → `204`; `403` for a wrong PIN, `429` after too many.                                                                                                                                                                                                                                                                                                                |
| `POST /api/panel/lock`   | Panel  | End what the PIN opened early. `204`.                                                                                                                                                                                                                                                                                                                                                           |
| `DELETE /api/panels/:id` | Admin  | Remove; the tablet is disconnected at once and must pair again. `204`.                                                                                                                                                                                                                                                                                                                          |

### Users

| Method and path         | Access | Purpose                                                                                                                                               |
| ----------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/users`        | Admin  | Every account.                                                                                                                                        |
| `POST /api/users`       | Admin  | `{ username, displayName?, role, password }` → `201`. Roles: `admin`, `technician`.                                                                   |
| `PUT /api/users/:id`    | Admin  | `{ displayName?, role?, disabled?, password? }`. A role or password change, or disabling, signs them out everywhere (except the admin's own session). |
| `DELETE /api/users/:id` | Admin  | `204`. `409` if it would leave no active admin (also for demoting or disabling).                                                                      |

Locked out of every admin account? On the server, `node packages/server/src/cli.ts
reset-password <username>` (or `create-admin <username>`) prints a new password.

### Configuration

All admin-only, except `GET /api/settings`, which any signed-in person or panel may read.

| Method and path                                | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/system`                              | The server's condition: `{ version, hostname, uptime, now, timeZone, memory, disk? }`, uptime in seconds, sizes in bytes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/settings`                            | Site and room ids and names.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `PUT /api/settings`                            | `{ siteName?, roomName? }`: rename (ids don't change).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /api/drivers`                             | Each driver's manifest, including its config fields.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /api/drivers/:id/config-fields`           | The settings form for a new device. A driver with `dynamicConfig` has none in its manifest and is asked for it, which takes a moment; `502` if it has no usable answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/modules`                             | Installed Companion modules (`modules`, with the labels of the devices using each) and what is wrong with folders that can't be used (`problems`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /api/modules`                            | Install one from its package, sent as `application/octet-stream` → `201`. `400` says what is wrong with it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `DELETE /api/modules/:id`                      | `204`, or `409` while a device uses it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/devices`                             | Every device with its live status and `condition`, its [power](#power) settings, entity count, and `room?`/`zone?` ids. Secret values are never returned; `secretsSet` lists which have one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /api/devices/:id`                         | One device.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET /api/devices/:id/config-fields`           | The settings form of a device.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /api/devices`                            | `{ driverId, label?, enabled?, config?, secrets?, room?, zone?, poweredBy?, startupSeconds?, mayBeOff? }` → `201` with the device. A zone implies its room.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `PUT /api/devices/:id`                         | `{ label?, enabled?, config?, secrets?, room?, zone?, poweredBy?, startupSeconds?, mayBeOff? }`. Settings and secrets not given keep their stored value. Changing only the room, zone (`null` clears) or power settings doesn't restart the device; `400` if the zone isn't in the room.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /api/devices/:id/usage`                   | What refers to it, as `{ kind, name }[]`: dashboards, automations, scripts, scenes, panels it locks (`panel`) and devices it powers (`device`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `DELETE /api/devices/:id`                      | `204`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /api/discovery`                           | Devices found on the network: `{ available, enabled, problem?, found, moved, ignored }`. `found` are those not set up yet, each `{ key, name, address, options }`, where an option is a driver and the settings to start its form with, the best first. `moved` are devices that can't be reached and were seen elsewhere: `{ deviceId, label, address, config }`. `discovery-changed` on the WebSocket says to ask again.                                                                                                                                                                                                                                                                                                        |
| `PUT /api/discovery`                           | `{ enabled }`: look for devices or not.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /api/discovery/search`                   | Ask the network now → `204`; `409` while it is off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/discovery/ignore`                   | `{ key }`: stop offering a device. `unignore` undoes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /api/discovery/update`                   | `{ deviceId, address }`: use the new address of a `moved` device. `409` if that is no longer the address seen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /api/devices/:id/sign-in`                 | `{ redirectUri }` for a driver with `signIn` (Spotify): the address to register with the service.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /api/devices/:id/sign-in`                | Starts signing in → `{ url, redirectUri }`, the service's sign-in page. The device must be running.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/devices/:id/sign-in/finish`         | `{ url }`, the address the service sent the browser back to, pasted from another computer → `204`. Each start works once, within 10 minutes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /api/sign-in/callback`                    | Public: where the service sends the browser back. Finishes signing in and shows a page saying whether it worked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET /api/entities`                            | `{ rooms, zones, entities }`: the rooms and zones (each zone with its `room`) in order, and every entity the devices report now, plus those with a friendly name, room or zone whose device hasn't reported them (`reported: false`). Each has `id`, `deviceId`, `deviceLabel`, `key`, `driverName`, `name?` (friendly name), `room?` and `zone?` (its own, by id), `deviceRoom?` and `deviceZone?` (its device's) and `capabilities`. Not the server's own entities (scripts and the like), which are named in their YAML.                                                                                                                                                                                                       |
| `PUT /api/entities/:id`                        | `{ name?, room?, zone? }` for the URL-encoded entity id: a friendly name, and a room or zone of its own instead of its device's (a zone implies its room). `null` or `""` clears one; one left out stays as it is. Stored by device id and entity key, so a renamed or offline device keeps them; removing the device removes them. `404` for an unknown device, room or zone.                                                                                                                                                                                                                                                                                                                                                    |
| `GET /api/rooms`                               | Signed in. Rooms in order: `{ id, name, zones: { id, name }[], quickActions }[]`, quick actions being entity ids.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /api/rooms`                              | `{ name }` → `201`. The id is made from the name and never changes. `409` if another has that name (ignoring case).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `PUT /api/rooms/:id`                           | `{ name?, quickActions? }`: rename, or set the entity ids (up to 12) the overview offers as buttons.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /api/rooms/order`                        | `{ ids }`: put them in this order; those left out follow in their old order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `DELETE /api/rooms/:id`                        | `204`. Its zones go; its devices, entities and panels are in no room.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /api/rooms/:id/zones`                    | `{ name }` → `201`. Zone names are unique within a room.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /api/rooms/:id/zones/order`              | `{ ids }`: the room's zones in this order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /api/zones`                               | Every zone, `{ id, name, room }[]`, in order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `PUT /api/zones/:id`                           | `{ name }`: rename.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `DELETE /api/zones/:id`                        | `204`. Its devices and entities stay in its room.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /api/overview`                            | Signed in. The building overview: `{ site, rooms }`, each room `{ id, name, zones, devices, entities, routines, checklists, quickActions, lockedPanels, panels }`: its devices with their status, the ids of its entities, its scripts and automations, its checklists, its quick actions `{ entityId, name }`, how many panels have it as home and how many of those are locked. Things in no room come last as a room with `id: null`; a server without rooms has only that one. Live state comes over the WebSocket.                                                                                                                                                                                                           |
| `GET /api/variables`                           | Every [variable](automations.md#variables) in order: its definition (`id`, `name`, `type` and the type's settings, `change`, `panels?`, `initial?`, `notes?`), `entityId`, `value`, `changedAt?`, `changedBy?` and `formerIds`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /api/variables`                          | A definition → `201` with the variable. Types: `boolean`; `number` with `min`, `max`, `step?`, `unit?`, `mode?` (`slider`/`stepper`); `text` with `maxLength?`, `pattern?`; `choice` with `options`; `datetime` with `hasDate`, `hasTime`. `change` is `anyone` (default), `technicians`, `admins` or `panels` (with `panels`, names or ids). `400` says what is wrong; `409` if the id is taken.                                                                                                                                                                                                                                                                                                                                 |
| `PUT /api/variables/:id`                       | The whole new definition. The value is kept where it still fits, else clamped or reset to the initial value. A new `id` renames it; the old id is kept in `formerIds` and keeps working in config.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /api/variables/order`                    | `{ ids }`: put them in this order; those left out follow.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/variables/:id/usage`                 | What refers to it, as `{ kind, name }[]`, like a device's usage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `DELETE /api/variables/:id`                    | `204`. Values change through commands, like any entity's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/config/export?includeSecrets=true`   | The whole configuration as one JSON file, with rooms (`rooms`), zones (`zones`), each device's `room` and `zone`, friendly names and own rooms (`entities`, by device id and key) and variables (`variables`: each definition with its `value`, `formerIds`, `changedAt` and `changedBy`). Secrets are left out unless asked for; `secretsSet` then names those that have a value.                                                                                                                                                                                                                                                                                                                                                |
| `POST /api/config/import?restoreSettings=true` | Replace every device with those in an export, keeping their ids. Without `restoreSettings`, the receiving server keeps its own site and room, so a room's setup can be cloned into another room. Devices the file has no secrets for keep the ones stored here. Rooms, zones, friendly names and variables are replaced by the file's (a file from before rooms puts everything in one room named after its settings' room) (a variable's value is kept where it fits its definition); a file from before they existed keeps those stored here. → `{ ok, devices, missingSecrets }`, the last listing devices that still need a password as `{ id, label, secrets }[]`. A file that can't be used is a `400` and changes nothing. |
| `GET /api/automations`                         | Automations, scripts and scenes (`key`, `kind`, `name`, `entityId`…), the server's `timeZone`, and config `issues`. Their live state comes over the WebSocket like any entity's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `/api/automation-editor/…`                     | Admins: the YAML files behind them. `GET files`, `refs`, `file?file=`, `uses?file=`, `history`, `history/:id?file=`; `PUT`/`DELETE draft`; `POST check`; `POST publish` (`{file, base, text, overwrite?, stop?}`; a refusal is a 409 with a `reason`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

#### Power

What powers a device tells one that is off from one with a problem:

- `poweredBy`: up to 10 of `<device id>/<entity key>`, entities with `power` or `switch`. While any
  is off, a device that can't be reached is `off`. Devices can't power each other in a circle.
- `startupSeconds` (0–3600, `null` for 120): how long it may take to connect after its power comes
  on, or after the server starts. Until then it is `starting`.
- `mayBeOff`: not reaching it is normal, so it is `maybe-off`.

A connected device is always `online`. `problem` is the only condition that needs someone; with
`behind` it is part of that device's problem: what powers it can't be reached. `conditionReason` is
for people ("Off: Rack power"), and is also the reason on the device's offline entities.
