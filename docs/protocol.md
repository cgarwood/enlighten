# Client protocol

How panels, admin pages and other clients talk to an Enlighten server. Live state and commands
go over one WebSocket; configuration goes over a small REST API.

Message types are defined in [`packages/core/src/protocol.ts`](../packages/core/src/protocol.ts).
Milestone 1 has no authentication: anyone who can reach the server can use both.

## Entity ids

Every entity has an id of the form `site/room/device/entity`, each part a lowercase id segment:

```
example-church/main-auditorium/k3x9q2mw/ch3
```

The site and room ids are set when the server first starts (from `ENLIGHTEN_SITE_NAME` and
`ENLIGHTEN_ROOM_NAME`) and never change, so ids stay stable; their display names can be
changed. The device part is a generated id; the entity part comes from the driver.

## WebSocket

Connect to `/ws`. Every message, in both directions, is a JSON object with a `type`.

### On connect

The server sends `welcome` straight away:

```json
{
  "type": "welcome",
  "protocol": 1,
  "serverTime": 1797550000000,
  "site": { "id": "example-church", "name": "Example Church" },
  "room": { "id": "main-auditorium", "name": "Main Auditorium" }
}
```

A client may send `{ "type": "hello", "protocol": 1 }`. If the server speaks a different
protocol version it replies with an `unsupported_protocol` error and closes the connection.

### Subscribing to state

```json
{ "type": "subscribe", "entities": ["example-church/main-auditorium/k3x9q2mw/ch1"] }
{ "type": "subscribe", "entities": "*" }
```

The server answers with a `snapshot` of the entities that exist now, then sends changes as they
happen:

| Message                                        | Meaning                                                                 |
| ---------------------------------------------- | ----------------------------------------------------------------------- |
| `snapshot { entities }`                        | Current definition, state and availability of each entity.              |
| `state { entityId, capability, state }`        | The confirmed new state of one capability (the whole capability state). |
| `availability { entities }`                    | Entities that went offline or came back, with the reason.               |
| `entities { upsert, remove }`                  | Entities added, redefined or removed (e.g. a device was disabled).      |
| `device-status { deviceId, status, message? }` | Sent to every client, subscribed or not.                                |

A subscription to an id that doesn't exist yet stays in place: when the device connects, its
entities arrive as `entities` upserts. `unsubscribe` takes the same form as `subscribe`.

An offline entity keeps its last known state; show it, but disabled, with the reason.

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

Error codes: `unknown_entity`, `unsupported`, `invalid_params`, `unavailable`, `device_error`,
`timeout` (the server waits up to 5 s for a device).

While a fader is dragged, send at most about 20 commands a second. The server also coalesces
`level.set` commands per entity: while one is on its way to the device, newer ones replace each
other, so only the latest is sent next.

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

### Errors

A message that isn't valid JSON or doesn't match the protocol gets
`{ "type": "error", "code": "bad_message", "message": "…" }`; the connection stays open.

## REST API

All bodies are JSON. Validation failures return `400` with `{ error, details? }` or, for
device config, `{ error, fields: { fieldId: "message" } }`.

| Method and path                                | Purpose                                                                                                                                                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/health`                              | `{ ok: true }`                                                                                                                                                                                   |
| `GET /api/settings`                            | Site and room ids and names.                                                                                                                                                                     |
| `PUT /api/settings`                            | `{ siteName?, roomName? }`: rename (ids don't change).                                                                                                                                           |
| `GET /api/drivers`                             | Each driver's manifest, including its config fields.                                                                                                                                             |
| `GET /api/devices`                             | Every device with its live status and entity count. Secret values are never returned; `secretsSet` lists which have one.                                                                         |
| `GET /api/devices/:id`                         | One device.                                                                                                                                                                                      |
| `POST /api/devices`                            | `{ driverId, label?, enabled?, config?, secrets? }` → `201` with the device.                                                                                                                     |
| `PUT /api/devices/:id`                         | `{ label?, enabled?, config?, secrets? }`. Secrets not given keep their stored value.                                                                                                            |
| `DELETE /api/devices/:id`                      | `204`.                                                                                                                                                                                           |
| `GET /api/config/export?includeSecrets=true`   | The whole configuration as one JSON file. Secrets are left out unless asked for.                                                                                                                 |
| `POST /api/config/import?restoreSettings=true` | Replace every device with those in an export, keeping their ids. Without `restoreSettings`, the receiving server keeps its own site and room, so a room's setup can be cloned into another room. |
