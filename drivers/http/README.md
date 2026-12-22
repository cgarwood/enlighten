# HTTP / REST

Sends HTTP requests to a device or service with a web API, like Home Assistant's
`rest_command`. The device's settings say where it is and how to log in; what to send is
written where it is used, in an automation or on a dashboard button.

| Entity          | Capability | What it is                                                    |
| --------------- | ---------- | ------------------------------------------------------------- |
| `http`          | `http`     | Sends a request (`http.request`).                             |
| `last-response` | `status`   | The last request and its outcome, e.g. `POST /api/x: 200 OK`. |

## Config

| Field                   | Meaning                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------- |
| Base URL                | e.g. `http://10.0.0.20:8080/api`. Requests give a path under it. A login in the URL is refused.           |
| User name, password     | Basic authentication, if the device needs it.                                                             |
| Bearer token            | Sent as `Authorization: Bearer …`.                                                                        |
| API key header, API key | A key sent in a header of your choosing, such as `X-API-Key`.                                             |
| Request timeout         | Seconds to wait for an answer (at most 4.5: the server gives every command 5 s).                          |
| Health check path       | Optional. Requested every 30 s; while it fails the device shows as disconnected and requests aren't sent. |

Passwords, tokens and keys are secrets: stored apart from the rest and left out of exports.

## Requests

```yaml
- action: http.request
  target: { entity: projector-api/http }
  data:
    method: POST # default GET, or POST when there is a body
    path: /power # under the base URL
    query: { input: hdmi1 } # added to the URL
    headers: { X-Reason: service } # added to (or replacing) the defaults
    body: { on: true } # an object or list is sent as JSON; text as text/plain
```

A request succeeds when the device answers 2xx or 3xx. Redirects are not followed, and a path
can't name another host or climb out of the base URL with `..`, so a dashboard button can only
reach what is under it. A 4xx or 5xx answer
fails the action with the status (`POST /api/power: 403 Forbidden`); no answer within the
timeout fails it as timed out. Templates work in any field:
`body: { level: '{{ trigger.value / 127 }}' }`.

The response body isn't used yet. Reading values from a device (a sensor polled over HTTP)
isn't supported yet.

## Tests

`src/request.test.ts` covers how requests are built, including that a path can't leave the
device; `test/driver.test.ts` runs the driver against a local web server.

See [TESTING.md](TESTING.md) for trying it with a real device.
