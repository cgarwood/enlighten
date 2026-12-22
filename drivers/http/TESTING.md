# Testing the HTTP driver with a real device

For an agent (or person) with a device that has a web API. This driver is generic and tested
against a local web server, so test it when there is a device to control, not for its own sake.
Record the results under [Findings](#findings).

**Before you start:** ask what each request does, and start with one that only reads. Keep
passwords and keys in the device's secret fields, not in YAML files or notes.

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md).
`CMD` stands for `node packages/server/scripts/command.ts`; the device is labelled `HTTP`.

1. Get one harmless `GET` working with `curl` first, login included.
2. Add an "HTTP / REST" device labelled `HTTP` with its base URL and login.
3. `CMD send http/http http.request method=GET path=/<path>`. Then `CMD watch http/last-response 5`
   shows the status it answered.
4. A wrong path fails with the device's status, such as `404 Not Found`.
5. With permission, send one that changes something:
   `CMD send http/http http.request method=POST path=/<path> 'body={"on":true}'`.
   Windows PowerShell strips the inner quotes; use Git Bash, or put it in a script.
6. Set a health check path and unplug the device: it shows disconnected within about 35 s.

Watch for: self-signed HTTPS certificates (refused), digest authentication (not supported),
answers slower than 4.5 s, and redirects (not followed).

## Findings

Nothing yet. Record the date, device, firmware, login type and what worked.
