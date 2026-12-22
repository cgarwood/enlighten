# Testing the RossTalk driver with a real device

For an agent (or person) with Ross equipment (Carbonite, XPression, DashBoard) or something else
that speaks RossTalk. The church's main auditorium has none on PLAN.md's equipment list, so skip
this unless there is some. Record the results under [Findings](#findings).

**Before you start:** a RossTalk command can switch live video or fire graphics. Ask for one that
is safe, and when. Allow incoming TCP 7788 in this computer's firewall for step 2.

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md).
`CMD` stands for `node packages/server/scripts/command.ts`; the device is labelled `Ross`.

1. **Send.** Add a "RossTalk" device labelled `Ross` with the equipment's address. Then
   `CMD send ross/rosstalk rosstalk.send 'command=GPI 5'`, with the agreed command. "Accepted" only
   means it was written to the connection: check the equipment did it. Send another after two
   minutes, as the idle connection closes after one.
2. **Receive.** Turn on receiving, point the equipment at this computer on port 7788, and run
   `CMD watch ross/last-message 60` while it sends. Is the text exactly what was sent? Does it keep
   the connection open or reconnect each time?
3. **Trigger.** Use the automation from the [README](README.md#examples) and check it runs once per
   command.
4. **Refuse.** Set "Accept commands only from" to another address: commands are refused, with a
   line in the log.
5. **Offline.** Turn the equipment off and send: it fails within 5 s with a clear reason, and works
   again once it is back.

## Findings

Nothing yet. Record the date, equipment, software version, line endings and connection behaviour.
