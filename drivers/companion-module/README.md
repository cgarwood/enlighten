# Companion modules

Runs [Bitfocus Companion](https://bitfocus.io/companion) connection modules as Enlighten drivers,
without Companion. There are about 900 of them, so this gives basic access to a lot of equipment
Enlighten has no driver for. Where there is a native driver, use that: it knows what a fader or a
power button is, and a module doesn't say.

To use a Companion you already run, see the [Companion driver](../companion/README.md) instead.

## Installing a module

Download the module's package, a `.tgz` file. Then, as an admin, open **Admin › Devices ›
Companion modules**, choose **Install module** and pick the file. The module is then a type under
**Admin › Devices › Add device**, marked "(Companion module)". A module can be removed on the same page
once no device uses it.

Without a browser, on the server's machine; restart the server after:

```sh
pnpm --filter @enlighten/server admin install-module <full path to file.tgz>

# In Docker
docker compose cp <file.tgz> enlighten:/tmp/module.tgz
docker compose exec enlighten node packages/server/src/cli.ts install-module /tmp/module.tgz
```

Modules are kept in `companion-modules` in the data folder (`ENLIGHTEN_MODULES`).

**Only install modules you trust**, from Companion's own store or the module's developers. A module
is a program: see [What a module can reach](#what-a-module-can-reach).

One version of each module can be installed. Another version can give the same action a different
meaning (Videohub's inputs count from 0 in version 2.6.0 and from 1 in 3.3.0), so upgrading is done by hand:
note which automations, scripts and buttons use the module, disable its devices, delete its folder,
install the new version, enable the devices again and check each use. The devices keep their settings.

## Settings

The form is the module's own, with its defaults filled in. **Check the address before adding the
device**: some modules' default is an address that may belong to something on your network. Two
settings are ours:

| Setting            | Meaning                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------- |
| Variables to show  | Names, separated by commas, with `*` for anything: `input_*, output_1_input`. At most 200 are shown. |
| Feedbacks to watch | A list of feedbacks, each with a name and its options. See below.                                    |

**Feedbacks** are chosen from a list once the device is added and connected: open its settings, then
**Watch a feedback**. Before that, or with **Edit as text**, write them as
`name = feedback option=value`, separated by semicolons: `led-live = input_bg input=2 output=1`. Put
text with spaces in quotes; inside those, write `\"` for a quote and `\\` for a backslash. Text that
can't be read isn't saved. Feedbacks that only describe how a button looks aren't in the list.

## Entities

| Entity            | Capability         | What it is                                                                |
| ----------------- | ------------------ | ------------------------------------------------------------------------- |
| `module`          | `module`, `browse` | Runs any of the module's actions, and lists what the module has.          |
| `var.<id>`        | `sensor`           | A variable. Lower case, with `-` for characters names can't have.         |
| `feedback.<name>` | `sensor`           | A feedback you named in the settings: true or false, or the value it has. |

```yaml
- action: module.run
  target: { entity: videohub/module }
  data: { action: route, options: { source: 2, destination: 1 } }
```

```yaml
triggers:
  - trigger: state
    entity: videohub/feedback.led-live
    to: true
```

Options you leave out get the module's defaults. An unknown action or option, or a choice that
doesn't exist, is refused with a message listing what there is.

Both editors know what a running module can do:

- **Dashboards**: choose the module's entity and `module.run` in a widget's **Tap** (under Behaviour),
  then pick the action and its options.
- **Automations and scripts**: **Add module action** writes the step for you. In a step that is already
  there, the names and choices are suggested as you type, or with Ctrl+Space.

To list the names of actions, options, feedbacks and variables from the command line (see
[CLAUDE.md](../../CLAUDE.md#sending-a-command-without-a-panel) for signing in):

```sh
node packages/server/scripts/command.ts browse videohub/module                # what there is
node packages/server/scripts/command.ts browse videohub/module actions
node packages/server/scripts/command.ts browse videohub/module actions/route  # its options
```

## How it behaves

- "Accepted" means the module took the action, not that the equipment did it. Older modules (API 1.11
  and earlier) don't even report a failure. Follow a variable or feedback to be sure.
- The module makes and keeps its own connection. The device is as connected as the module says.
- **Settings a module changes by itself are kept**, in two ways. What its form has, such as the
  Videohub's number of inputs, changes there. Anything else, such as a token from pairing, is stored
  with the passwords: it isn't shown, and an export leaves it out unless you include secrets. To
  make a module forget it, remove the device and add it again.
- If a module crashes, only its device goes offline, and it is started again.
- Each device takes about 70 to 80 MB of memory for the module, plus its driver's process.

## What a module can reach

A module runs in a process of its own under Node's permission model. It can read its own files and
the libraries it runs on. It can't read Enlighten's data, write files or start programs, and it isn't
given Enlighten's environment variables. **It can reach anything on the network**: Node can't limit
that. It also has the settings and passwords you enter for its device.

## What doesn't work yet

- **OSC through Companion**, and UDP ports shared between modules.
- Modules that need files, other programs or native add-ons: that part fails.
- Companion variables such as `$(internal:time)` in options: they are sent as written.
- Presets, and feedbacks that only describe how a button looks.
- Settings for colours: the module's default holds.

A module that says how to find its device (`bonjourQueries` in its manifest) has it offered under
**Admin › Devices**, with the module's "found device" setting filled in as `address:port`. A native
driver for the same device is offered first.

- Modules for surfaces (Stream Decks and the like), and those for a module API above 2.2.

## How it works

`manifest.ts` reads a module's `companion/manifest.json` and describes it as a driver; none of the
module's code runs for that. `process.ts` runs the module and speaks the message protocol of
`@companion-module/base` 1.x, which 1.x modules speak themselves. For a 2.x module, `runner-v2.ts`
wraps Bitfocus's `@companion-module/host` and speaks the same messages. `fields.ts` turns its input
fields into settings and checks options, and `driver.ts` makes entities of the rest.

A module is always told it is not being started for the first time (`isFirstInit: false`). Otherwise
it replaces its settings with its defaults and contacts whatever has that address.

## Verified so far

Against fakes only; **never with real equipment**, and not in Docker.

- 2026-12-21, Windows 11, Node 24.20.0: `bmd-videohub` 2.6.0 (API 1.11) and 3.3.0 (API 2.0) with our
  fake Videohub: settings, routing, variables, a feedback, a refused choice and reconnecting.
- 2026-12-22, same computer: 3.3.0 corrected its own input and output counts, which were saved, and
  its actions were picked in both editors. Its package was installed in the browser, and a feedback
  was chosen in the device's settings and followed a route. Keeping a token was tried with made-up
  modules only.
- `test/driver.test.ts` runs a made-up 1.x and 2.x module; `packages/server/test/companion-modules.test.ts`
  installs one and uses it through the server.

To try a module on its equipment, see [TESTING.md](TESTING.md).
