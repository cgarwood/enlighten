# Working on Enlighten

Enlighten is a local control system for a church auditorium's sound, lighting, video and screens.
This file is what an agent needs that the code doesn't say. Read next:

- [PLAN.md](PLAN.md): requirements and architecture, the source of truth for scope.
- `../notes/STATUS.md`: what is built, tested and missing. **Update it when you finish a piece of
  work.** `../notes/SITE-VISIT.md` is the checklist for testing at the church. The notes are a
  separate private repository beside this one; without it, skip them.
- [docs/](docs): driver interface, protocol, dashboards, automations. Each driver's README covers
  its device; `../notes/testing/<driver>.md` is how to test it on real hardware.

## Real equipment: rules

The equipment on the AV network runs a live room. These rules come before finishing a test.

1. **Ask before anything that changes equipment**: which device, which channel, output or universe,
   and whether now is a good time. A yes covers what was asked, not the next step.
2. **Never during a service, rehearsal, stream or recording.** Ask; don't guess from the clock.
3. **Read first.** Use the probe or read-only steps, and stop if something surprises you.
4. **Write down the starting state** of everything you'll touch, and restore it.
5. Never store or overwrite scenes, shows, cues or macros on a console, or change its settings.
   Ask the person to do it.
6. Don't scan the network or try addresses you weren't given.
7. Art-Net sends whole universes: never send to one a console also uses, and read the warning in
   `../notes/testing/artnet.md` first.
8. Say plainly what was checked on hardware and what wasn't. "Accepted" isn't "it happened": have
   someone look.

Don't commit passwords, tokens, stream keys, serial numbers or the church's network addresses.
Site details go in `../notes/`.

Keep the repository generic. One site's dashboards, scripts, automations, scenes, guides, names and
photos belong in that server's own config folder (`ENLIGHTEN_DASHBOARDS`), which git doesn't track.
`examples/dashboards` is a made-up room for the simulated devices; never copy a real one into it.

### Recording findings

Follow the ProPresenter driver: record what was verified, with date, model and firmware, in the
driver's README ("Verified so far"), and the details in `../notes/testing/<driver>.md` ("Findings").
The README is public and must stand alone: don't link to the notes from it. Fix the
code where reality differs, make the fake device in `test/` behave like the real one, and add a test.
Commit as "ATEM: findings from …". Then change the 🧪 in STATUS.md, only for what was really tried.

## Running it

Node 24 and pnpm 11. `pnpm install`, then:

- `pnpm dev`: server on :3000 with simulated devices, web app on http://localhost:5173.
- `pnpm check`: types, lint, formatting and tests. Run it before each commit.
- The first visit creates the admin account. Forgotten the password? See
  "Locked out?" in the [README](README.md#signing-in-and-wall-panels).
- The database is in `packages/server/data/` and may hold device passwords. With `pnpm dev` the
  dashboards, automations and scripts are in `packages/server/data/demo-dashboards/`, a copy of
  `examples/dashboards`.
- If a server is already running on :3000 or :5173, it is the user's. Leave it alone; start another
  with a different `PORT`, `ENLIGHTEN_DB` and `ENLIGHTEN_DASHBOARDS`.

Add a device under **Admin › Devices**. Its label becomes its name in references: "Test TV" is
`test-tv`, so its entities are `test-tv/tv` and so on. Simulated devices sit alongside, labelled
"(sim)": be sure which one you're looking at.

### Sending a command without a panel

```sh
export ENLIGHTEN_USER=<admin> ENLIGHTEN_PASSWORD=<password>
# PowerShell: $env:ENLIGHTEN_USER = '<admin>'; $env:ENLIGHTEN_PASSWORD = '<password>'
node packages/server/scripts/command.ts list [text]
node packages/server/scripts/command.ts watch <entity> [seconds]
node packages/server/scripts/command.ts browse <entity> [path]
node packages/server/scripts/command.ts send <entity> <capability.action> [name=value ...]
```

`send` acts on real equipment. Ask the person to type the password in their own terminal, or to make a
temporary admin for testing. Set `ENLIGHTEN_URL` if the server isn't on http://127.0.0.1:3000.

### Read-only probes

`drivers/<name>/test/probe.ts` for atem, videohub, roku, shelly, companion, dlive and onyx connect
without the server. The first five can't change anything. The dLive and ONYX probes send only what you give with
`--send`. Home Assistant has `drivers/homeassistant/scripts/live-check.ts`.

## Decisions already made

Don't reopen these without the user.

**Architecture**

- Every driver runs in its own process, so a bad one can't take the system down. The driver interface
  is shaped like Companion's, so Companion modules can run behind it.
- An entity has at most one capability of each type. Power states are generic (`on`, `off`,
  `standby`, `turning-on`, `turning-off`, `unknown`).
- Fast, lossy data (meters, timecode) goes through telemetry, not the state store.
- Panels never talk to equipment. Panels drop a pending command after 4 s, so drivers must confirm
  sooner or show the asked-for state meanwhile.
- No Material styling in the UI. No custom widget JavaScript.

**Drivers**

- _ONYX_: one telnet connection, never two. The church uses ONYX Manager's telnet; Manager copes
  with a few clients, not many. OSC and MIDI Show Control are deliberately unused (they need a paid
  licence). Manager's active list lags by the fade time, hence the "fade allowance".
- _Generic drivers_ (MIDI, Art-Net, HTTP, RossTalk): what to send is written in automations, scripts
  and buttons, not set up per device. For input, the automation triggers **are** the listeners;
  nothing is declared twice. Art-Net reports only changes on watched channels.
- _Companion modules_ ([driver](drivers/companion-module/README.md)): quick, basic access to gear
  nobody here can test. Native drivers stay the goal, so don't polish single modules. Never start a
  module with `isFirstInit: true`: it then ignores its settings and contacts its default address.
- _TVs_: every TV driver uses `tvEntities()` and the shared input ids in `packages/core/src/tv.ts`,
  so other brands can follow Roku.
- _ProPresenter_: live things are entity state, libraries are `browse` requests, and pictures go
  through the server. Small widgets, not one big remote.
- _Home Assistant_: filter by id patterns or a label; real installs have thousands of entities.
  `switch` and `input_boolean` map to `switch`, not `power`.

**Dashboards and automations**

- YAML files are the source of truth, and the editor writes the same files. It rewrites whole files in
  its own style, turns comments into `notes:`, keeps `!include` links, and leaves files that say
  `editor: false` alone. Changes are drafts until published.
- Automations follow Home Assistant's YAML, but with `entity` for `entity_id` and Jexl for Jinja.
- Locks belong to panels, not dashboards or rooms: each panel locks by a variable (or other entity)
  or never, and the server enforces it. Its PIN opens that panel for a while and never changes the
  variable. A dashboard's Lock button and `idle` only cover the screen.

## Working habits

- Several agents may share this working tree. Stage only your own files; never `apps/mockups/`.
- Commit when the user asks. Messages are plain: "ATEM: …", "Dashboard editor: …".
- After changing UI, look at it in a headless browser at tablet size; a few screenshots are enough.
- Anything built from a document but not tried on hardware is 🧪, not ✅.
