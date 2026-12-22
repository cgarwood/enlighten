# RossTalk

Sends RossTalk commands to a Ross device (Carbonite, XPression, a DashBoard panel), and
receives RossTalk commands so automations can react to them. Nothing is set up per command:
what to send is written where it is sent, and what to react to is the automation's trigger.

| Entity         | Capability | What it is                                                        |
| -------------- | ---------- | ----------------------------------------------------------------- |
| `rosstalk`     | `rosstalk` | Sends a command (`rosstalk.send`); received commands arrive here. |
| `last-message` | `status`   | The last command received and who sent it, for setting up.        |

Refer to the first as `<device>/rosstalk`, e.g. `rosstalk-1/rosstalk`.

## Config

| Field                     | Meaning                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------- |
| Send to: IP address, port | The device to send to (port 7788). Leave empty to only receive.                             |
| Receive RossTalk commands | Listen for RossTalk on the port given (7788), so other devices can send Enlighten commands. |
| Accept commands only from | IP addresses, separated by commas; others are refused. Empty accepts any sender.            |

Sending opens one TCP connection on the first command and keeps it for a minute after the last.
A device that is off or unreachable fails that command (and the device shows a warning) but
doesn't stop Enlighten receiving. Lines received may end with CR LF, LF or CR; a sender that
closes the connection without a final line break still has its last command read.

In Docker, publish the receiving port (`'7788:7788'` under `ports:`) or use host networking.

## Examples

```yaml
# Recall memory 3 on the Carbonite when the service starts
- action: rosstalk.send
  target: { entity: carbonite/rosstalk }
  data: { command: MEM 3:1 }
```

```yaml
# A Carbonite custom control sends "GPI 5" to Enlighten
triggers:
  - trigger: rosstalk
    entity: rosstalk-1/rosstalk
    text: GPI 5
actions:
  - action: run.start
    target: { entity: script.walk_in }
```

A trigger can filter on `command` (`GPI`, upper case), `args` (`5`) or the whole `text`
(`GPI 5`), each one value or a list; text compares without case. Templates read them as
`trigger.command`, `trigger.args` and `trigger.text`.

## Tests

`src/protocol.test.ts` covers line parsing; `test/driver.test.ts` runs the driver against
local TCP peers. Neither proves how a given Ross device frames lines or whether it keeps a
connection open; try the real device before relying on it in a service.

See [TESTING.md](TESTING.md) for the plan to check it with real gear.
