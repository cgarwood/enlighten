# Testing the Companion driver with a real Companion

For an agent (or person) with access to a running Companion. Record the results under
[Findings](#findings).

**Before you start:** a Companion button can do anything: switch live video, turn off projectors.
Best is Companion on a spare computer. On the church's, ask for a page with harmless buttons (one
that only sets a custom variable, say) and press only those. Restarting a connection drops that
equipment's control for a moment, so ask for each one. Changing Companion's settings is the
person's job, not yours.

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md).
`CMD` stands for `node packages/server/scripts/command.ts`; the device is labelled `Companion`.

1. **Look (read-only).** `node drivers/companion/test/probe.ts --host <ip>` lists the connections.
   Compare with Companion's Connections page. Add `--variables atem:pgm1_input` with names from its
   Variables page.
2. **Live buttons (read-only).** With "Enable Button Subscriptions API" on, add `--buttons 1
--save <folder>`. Do the saved pictures match page 1? Does a change of feedback show at once?
   Leave it running for a minute: does the connection last?
3. **Add the device**, with a variable, a custom variable and the test page. Note Companion's version.
4. **Press.** `CMD send companion/companion companion.press page=9 row=0 column=0`, with the agreed
   button. Try an empty place: it should be refused. Then `down`, `up`, `rotate` and `setStep`.
5. **Hold.** Put the test button on a dashboard with `hold: true`. Hold it for 10 s: one press, one
   release. Hold it and turn off the tablet's Wi-Fi: released within a few seconds?
6. **Variables.** Set a custom variable from a `text-entry` widget, also to nothing and to
   something with quotes and accents. Do the types in the README hold?
7. **Trouble.** Turn the subscriptions setting off and on, then quit Companion and start it again.
   Is the reason clear, and does everything come back?

## Findings

Nothing yet. Record the date and Companion's version.
