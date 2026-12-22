# Testing a Companion module with real equipment

For an agent (or person) with access to a device that a module controls. Each module is somebody
else's program, so a result holds for that module and version only. Record it under
[Findings](#findings).

**Before you start:**

- Read [CLAUDE.md](../../CLAUDE.md)'s rules for real equipment. Ask before connecting, and again
  before each action you run.
- **There is no read-only mode.** A module connects when its device is added, and some send commands
  as they connect. Read the module's source or help first, and best use a spare device.
- Some equipment takes few connections. Is Companion, or a native driver, already connected to it?
- Don't run several modules at once to see what happens.

`CMD` stands for `node packages/server/scripts/command.ts`; the device is labelled `Gear`. Use Git Bash
or another POSIX shell: Windows PowerShell drops the quotes inside `options=`.

1. **Install** the module (see the [README](README.md#installing-a-module)) and restart. Note its version
   and the API version in its `companion/manifest.json`.
2. **Settings.** Choose it under Admin › Devices. Does every setting it needs show? **Replace the default
   address with the one you were given** before pressing Add.
3. **Connect.** Is the status right? Look through the server's log for warnings: "wants to … which
   Enlighten doesn't support yet" and "asks for …" say what won't work.
4. **Look.** `CMD list gear` and `CMD browse gear/module actions`. Do the variables match the equipment?
   Change something on the equipment itself: does its variable follow?
5. **Run one agreed action.** Write down the state first.
   `CMD send gear/module module.run action=route 'options={"source":2,"destination":1}'`. Have someone
   look at the equipment. Then put it back.
6. **A feedback.** Add one under "Feedbacks to watch". Does it follow?
7. **Trouble.** With permission, unplug the device's network and plug it back in. Does it go offline,
   and come back? Restart the server: does it connect again with the same settings? If the module had
   to be paired with the device, is it still paired?

## Findings

Nothing on real equipment yet. Record the date, module and version, API version, the device's model and
firmware, and what was and wasn't tried.
