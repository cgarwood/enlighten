# Automations, scripts, scenes, checklists and the service lock

Automations make the room do things by itself: power up at 7:00 on Sundays, lock the stage
panels at 9:55, warn the booth when the rack runs hot. Scripts are sequences a panel button
starts ("Sunday service", "Room off"). Scenes are target states recalled together ("Service
defaults"). Checklists are lists people tick off ("Between services"). All of them are YAML files in the room's config folder, next to the dashboards, and
the format follows Home Assistant's automation and script YAML, so it will look familiar if
you have written those.

```
data/dashboards/              the config folder (ENLIGHTEN_DASHBOARDS)
  entities.yaml               aliases, shared by dashboards and automations
  automations/<id>.yaml       automations
  scripts/<id>.yaml           scripts
  scenes/<id>.yaml            scenes
  checklists/<id>.yaml        checklists
  service-lock.yaml           which panels the service lock applies to
```

A file holds one item, whose id is the file name (`scripts/room_off.yaml` is `room_off`), or a
list of items that each give an `id`. Files and folders whose names start with `_` are skipped,
for pieces other files pull in with `!include`. The server reloads when you save. The admin
**Automations** page lists what loaded, its live state and every problem with its file and
line. Like a dashboard, an item whose new version has errors keeps running its last good
version until they are fixed, so a typo saved on a Sunday morning doesn't cancel the 9:55 lock.

### Editing in the browser

The **Automations** page also edits these files, so nobody needs access to the server: **Edit**
on an item, **Edit its rules** for the service lock, or **New automation**, **script**, **scene** or
**checklist**. It is a text editor for the same YAML, comments included. It suggests entities,
actions, and trigger and condition types as you type, and marks problems on their lines.

What you type is kept as a draft that changes nothing in the room until you **Publish**. A file
with errors can't be published; warnings, such as an entity that doesn't exist yet, can. It asks
first if the file changed on the server meanwhile, or if publishing would stop something that is
running. The last 50 publishes are kept (**Versions**, or **History** on the page): opening an
old one puts its text in the editor, also for a file that was deleted. Drafts and history live in
`.drafts/automations/` and `.history/automations/` in the config folder.

Automations and scripts also open as a **form** (scenes, checklists and the service lock's
rules stay YAML). **Form** and **YAML** at the top switch between the two on the same draft. The form lists
triggers, conditions and steps as cards: tap one to unfold it, drag its handle or use the arrows
to move it, and add each kind from the menu under its list. Steps inside `if`, `choose`, `repeat`,
`parallel` and groups are cards of their own. A command step picks the entity, then one of its
actions, then that action's parameters, as a dashboard button does, including a Companion module's
actions; parameters with templates are edited as YAML. Template fields are checked as you type,
and **Insert entity** writes `state('…')` for you. A wait's **Then** says what a timeout does,
and **Retry** offers the earlier steps it can resend from. Problems show on the card and field
they are about, and **Show next** goes from one to the next.

The form follows the same rules as the dashboard editor: the first change made in it rewrites the
whole file in the editor's own style, so comments become `notes:` on the routine, step, trigger or
condition they were about, and `!include` links are kept. A file whose top (or any item of a list
file) says `editor: false` opens as YAML only, and the form never rewrites it. Put that in files
whose layout or comments matter more than the form.

The [examples](../examples/dashboards) folder has a working set for the simulated devices:
`pnpm dev` loads it.

## Everything is an entity

Each item is an entity of the built-in **Enlighten** device, so panels and other automations
use it like any other entity, by name:

| Entity            | Capabilities    | Use                                                                                   |
| ----------------- | --------------- | ------------------------------------------------------------------------------------- |
| `service-lock`    | `switch`        | The room's service lock (see [below](#the-service-lock)).                             |
| `automation.<id>` | `switch`, `run` | `switch`: whether it is on. `run.start` runs its actions now; `run.stop` stops it.    |
| `script.<id>`     | `run`           | `run.start`, `run.stop`.                                                              |
| `scene.<id>`      | `trigger`       | `trigger.fire` recalls it.                                                            |
| `checklist.<id>`  | `checklist`     | `checklist.check`, `checklist.uncheck`, `checklist.reset` (see [below](#checklists)). |
| `variable.<id>`   | by its type     | A value the server keeps, defined under Admin › Variables (see [below](#variables)).  |

These names work everywhere an entity reference does, with no alias needed: in dashboards
(`entity: script.room_off`), in templates (`state('service-lock')`) and in automations. The
long form is `enlighten/script.room_off`.

A `run` state says how the routine is doing: `state` is `idle` (never run), `running`, `done`,
`failed` or `cancelled`, with `message`, `startedAt`, `endedAt`, and `steps`, the top-level
actions with their status (`waiting`, `doing`, `done`, `failed`, `skipped`; `todo` for an open
[manual step](#manual-steps)) and a failed one's
`message`. A step whose wait [retried](#retrying-a-wait) has `retry` (the latest, e.g.
`{ attempt: 1, of: 2 }`) and `attempts`, each retry's time and reason. `reason` is what started it. When a trigger goes off but starts nothing, `skipped`
says why (a condition, or it was already running) until the next run. After a run, the
state shows how it ended until the next run starts. An automation's main value is its switch
(on or off); a script's is its run state, so `state('script.room_off') == 'running'` works.

From a dashboard:

```yaml
- type: preset # the standby screen's big button: starts it and shows its progress
  entity: script.sunday_service
  title: Sunday service
  page: audio
- type: button
  title: Room off
  tap: { action: call, entity: script.room_off, call: run.start }
- type: button
  entity: scene.service_defaults # a button on a trigger fires it
  title: Service defaults
  confirm: true
- type: toggle
  entity: service-lock
  title: Lock stage panels
```

## Automations

```yaml
alias: Rack too hot # its name in panels and logs (default: the id)
description: Warn the booth when the rack runs hot.
mode: single # see Run modes
triggers:
  - trigger: numeric_state
    entity: rack-temperature
    above: 35
    for: 5m
conditions:
  - condition: state
    entity: amp-rack
    state: 'on'
actions:
  - action: text.set
    target: { entity: stage-message }
    data: { value: "Rack is at {{ state('rack-temperature') | round(1) }} °C" }
```

When any trigger fires and every condition holds, the actions run. `initial_state: false`
loads it turned off; after that the server remembers whether each automation is on.

Turning an automation off (its switch) stops its triggers and any run in progress. `run.start`
runs its actions straight away and **skips its conditions**, as Home Assistant's "run actions"
does.

## Rooms

Automations, scripts, scenes and checklists can say which room they belong to with `room:` (a
room's id), so the building overview shows them on that room's card and the dashboard editor
lists them under it:

```yaml
alias: Kids room off
room: kids-room
```

It is only for organising: a script in one room may act on any other.

## Scripts

```yaml
alias: Room off
mode: restart
sequence:
  - alias: Amplifiers off # shown on the progress screen; amplifiers go off first, on last
    action: switch.set
    target: { entity: amp-rack }
    data: { on: false }
  - delay: 10s
  - alias: Racks off
    action: switch.set
    target: { entity: stage-rack }
    data: { on: false }
```

`sequence` is a list of [actions](#actions). Scripts also take `description`, `icon`, `mode`
and `max`.

## Triggers

Every trigger takes `enabled: false` to switch it off without deleting it. Entities are written
as in dashboards: an alias, `device/key`, or a full id; most triggers take one or a list.

| Trigger         | Keys                                                                                    | Fires when                                                             |
| --------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `state`         | `entity`, `value`, `from`, `to`, `not_from`, `not_to`, `for`                            | The value changes (matching `from`/`to` if given).                     |
| `numeric_state` | `entity`, `value`, `above`, `below`, `for`                                              | The value goes into the range.                                         |
| `time`          | `at` (`HH:MM[:SS]`, one or a list), `weekday`                                           | The server's clock reaches `at`, on `weekday`s (`sun`…`sat`) if given. |
| `template`      | `value_template`, `for`                                                                 | The template turns true.                                               |
| `device`        | `device` (id or label slug), `to: connected/disconnected/problem`, `for`                | The device connects or disconnects, or has a problem (see below).      |
| `startup`       |                                                                                         | The server has started.                                                |
| `midi`          | `entity`, `type`, `channel`, `note`, `controller`, `program`, `value`, `above`, `below` | A matching MIDI message arrives (see below).                           |
| `dmx`           | `entity`, `channel` (required), `universe`, `value`, `above`, `below`                   | A watched DMX channel changes.                                         |
| `rosstalk`      | `entity`, `command`, `args`, `text`                                                     | A matching RossTalk command arrives.                                   |

`value` is a path into the entity, such as `mute.muted` or `level.value`; without it, the
entity's main value is used (power state, switch on, mute muted, selected source, a sensor's
reading…). `from`, `to` and the rest take one value or a list. `for` waits until the new value
has held that long.

Times are in the server's time zone, which the **Automations** page shows. In Docker that is UTC
unless `TZ` is set, as [docker-compose.yml](../docker-compose.yml) does.

A state trigger doesn't fire for an entity's first value after the server starts or the
device connects: that is where the entity starts, not a change. Going offline doesn't change
an entity's value either.

A device `disconnected` also when it is switched off. For an alert use `to: problem`: it leaves out
a device whose power source is off, one that is starting up, and one marked "May be off"
(**Admin › Devices**). It fires once, not at every attempt to connect, and also after the server
starts if the device can't be reached.

### MIDI, DMX and RossTalk

The [MIDI](../drivers/midi/README.md), [Art-Net](../drivers/artnet/README.md) and
[RossTalk](../drivers/rosstalk/README.md) drivers report what they receive as events, and these
triggers react to them. There is nothing to set up on the device first: the trigger itself says
what to listen for, and the server tells the device, which passes on only what some trigger
wants. An Art-Net stream at 44 frames a second costs nothing outside its driver unless an
automation watches a channel, and then only that channel's changes cross over.

```yaml
triggers:
  # A key on a MIDI controller
  - trigger: midi
    entity: midi-1/midi
    type: noteOn
    channel: 3
    note: 19
  # A Carbonite custom control sending GPI 5
  - trigger: rosstalk
    entity: rosstalk-1/rosstalk
    text: GPI 5
  # The console's channel 512 pushed past half
  - trigger: dmx
    entity: artnet-1/dmx
    channel: 512
    above: 127
```

Every filter key takes one value or a list (`note: [60, 62, 64]`); keys left out match
anything. Text compares without case. `above` and `below` test the message's `value` and fire
only when it _enters_ the range, so a fader held up there fires once, not on every move. A
trigger with no `above`, `below` or `value` fires on every matching message, even a repeat of
the last one (the same GPI pressed twice), which a `state` trigger would not.

What each message carries (and so what a filter can test, and what `trigger.…` holds):

| Trigger    | Fields                                                                                                                                                                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `midi`     | `type` (`noteOn`, `noteOff`, `controlChange`, `programChange`, `pitchBend`, `channelPressure`, `polyPressure`, `sysex`, `start`, `continue`, `stop`), `channel` (1–16), `note`, `velocity`, `controller`, `program`, `value`, `previous`, `bytes` (SysEx) |
| `dmx`      | `universe`, `channel` (1–512), `value` (0–255), `previous`                                                                                                                                                                                                |
| `rosstalk` | `command` (upper case, e.g. `GPI`), `args` (`5`), `text` (`GPI 5`)                                                                                                                                                                                        |

A MIDI message's `value` is its main number: the velocity of a note, a controller's value, the
program, the pitch bend (-8192…8191) or the pressure. `previous` is the value before, for
controllers, pitch bend, pressure and DMX channels.

A burst of messages starts the automation as its [run mode](#run-modes) allows: with the
default `single`, messages that arrive while it runs are ignored. For an automation that should
follow a fader, use `mode: restart` or `queued`.

## Conditions

| Condition          | Keys                                                         | Holds when                                                               |
| ------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `state`            | `entity`, `value`, `state` (one or a list), `match: all/any` | The value is one of `state`. `unavailable` matches an offline entity.    |
| `numeric_state`    | `entity`, `value`, `above`, `below`                          | The value is in the range.                                               |
| `time`             | `after`, `before`, `weekday`                                 | Now is in the window (`after: '22:00', before: '06:00'` spans midnight). |
| `template`         | `value_template`                                             | The template is true.                                                    |
| `and`, `or`, `not` | `conditions`                                                 | All, any, or none of them hold.                                          |

A template on its own is a template condition: `- "{{ state('amp-rack') }}"`. `on` and `off`
match switches that are true and false, as Home Assistant writes them. Every condition takes
`alias`, and `enabled: false` (a disabled condition always holds).

## Actions

Every action takes `alias` (its name on the progress screen and in logs), `enabled: false` (skip
it) and `continue_on_error: true` (go on with the next action if this one fails). Routines,
actions, triggers, conditions and `choose` options also take `notes:`, for whoever edits the file;
nothing reads it, and the [form](#editing-in-the-browser) keeps comments there.

| Action              | Example                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------- |
| Call an entity      | `action: mute.set`, `target: { entity: [vip1, vip2] }`, `data: { muted: true }`              |
| Call a whole room   | `action: power.set`, `target: { room: kids-room }`, `data: { state: 'off' }`                 |
| Wait                | `delay: 5s` (or `90`, `00:01:30`, `{ minutes: 1, seconds: 30 }`)                             |
| Wait for a template | `wait_template: "{{ state('projector') == 'on' }}"`, `timeout: 90s`, `on_timeout`            |
| Wait for a trigger  | `wait_for_trigger: { trigger: state, entity: projector, to: 'on' }`, `timeout`, `on_timeout` |
| Stop unless         | `condition: state`, `entity: amp-rack`, `state: 'on'` (any condition)                        |
| If                  | `if: <conditions>`, `then: <actions>`, `else: <actions>`                                     |
| Choose              | `choose: [{ conditions, sequence }, …]`, `default: <actions>`                                |
| Repeat              | `repeat: { count: 3 \| while: … \| until: …, sequence: <actions> }`                          |
| In parallel         | `parallel: [<action>, { sequence: <actions> }, …]`                                           |
| A group             | `sequence: <actions>` (one step on the progress screen)                                      |
| Recall a scene      | `scene: scene.service_defaults`                                                              |
| Stop                | `stop: Nothing to do`, `error: true` to mark the run failed                                  |

**Calling an entity** sends `capability.action` with `data` as its parameters, as a panel
would: `switch.set { on }`, `level.set { value }`, `power.set { state }`,
`source-select.select { option }`, `run.start`, `trigger.fire`… (see the capability table in
the [driver interface](driver-interface.md#entities-and-capabilities)). With several entities
the commands go out together. Templates in `data` are filled in when the action runs. The step
is done when every device has accepted its command; to wait for the device to actually get
there (a projector warming up), follow it with `wait_template`.

**Calling a room.** `target: { room: kids-room }` sends the command to every entity in that room
(Admin › Rooms) that has the capability, so `power.set` reaches the projector and TVs but not the
microphones. `room` takes one id or a list, and can go with `entity`; an entity named twice gets
the command once. Only devices' entities are reached, not Enlighten's own scripts and switches.
What is in a room is looked up when the step runs, so moving a device changes what it reaches. A
room the server doesn't have is a warning when the file loads and fails the step when it runs.
Rooms can't be split by zone here.

**Sending to generic devices.** The generic drivers have one entity each, named after what it
sends, and what to send goes in `data`, as with Home Assistant's `rest_command` or MIDI
services. Nothing is defined on the device beforehand.

| Action                   | `data`                                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `midi.noteOn`, `noteOff` | `channel` (1–16), `note`, `velocity` (default 127 on, 0 off)                                                                         |
| `midi.controlChange`     | `channel`, `controller`, `value`                                                                                                     |
| `midi.programChange`     | `channel`, `program` (0–127, as sent; many devices show 1–128)                                                                       |
| `midi.pitchBend`         | `channel`, `value` (-8192…8191)                                                                                                      |
| `midi.send`              | `bytes`: a raw message, e.g. SysEx `[240, …, 247]`                                                                                   |
| `dmx.set`                | `channel`, `value` or `values` (from `channel` on), `universe`, `fade` (seconds)                                                     |
| `dmx.blackout`           | `universe`, `fade`                                                                                                                   |
| `rosstalk.send`          | `command`: one line, e.g. `GPI 5`, `CC 2:7`, `MEM 3:1`                                                                               |
| `http.request`           | `method`, `path` (under the device's base URL), `query`, `headers`, `body`                                                           |
| `companion.press`        | `page`, `row`, `column` of a [Companion](../drivers/companion/README.md) button; also `down`, `up`, `rotate`, `setStep`              |
| `module.run`             | `action` and `options` of a [Companion module](../drivers/companion-module/README.md); **Add module action** in the editor writes it |
| `power.set`              | `state: on` wakes a [Wake-on-LAN](../drivers/wake-on-lan/README.md) computer                                                         |

```yaml
- action: midi.programChange
  target: { entity: midi-1/midi }
  data: { channel: 1, program: 4 }
- action: dmx.set
  target: { entity: artnet-1/dmx }
  data: { channel: 1, values: [255, 255, 180], fade: 3 }
- action: http.request
  target: { entity: projector-api/http }
  data: { method: POST, path: /api/shutter, body: { closed: false } }
```

Dashboard buttons send the same things: `tap: { action: call, entity: midi-1/midi, call:
midi.noteOn, params: { channel: 1, note: 60 } }`. An alias in `entities.yaml` shortens the
names (`midi: midi-1/midi`).

**When something fails.** A failing action stops the run, which ends `failed`, unless it has
`continue_on_error: true`. A wait that times out does what its `on_timeout` says: `continue`
with the next action (the default, as in Home Assistant), `abort` the run, or
[`retry`](#retrying-a-wait). `continue_on_timeout: false` still works as `abort`. Either way
the progress screen marks that step with a cross. A run in which a step failed but the rest went
on ends `failed`, saying how many steps didn't finish, so the panel shows that something needs
attention. A false inline condition and `stop` end the run quietly (`done`).

### Retrying a wait

A TV that missed its power-on command won't come on however long you wait. `on_timeout: retry`
resends the step before the wait, then waits again:

```yaml
- alias: TV on
  action: power.set
  target: { entity: lobby-tv/tv }
  data: { state: 'on' }
- wait_template: "{{ state('lobby-tv/tv') == 'on' }}"
  timeout: 30s
  on_timeout: retry
  retries: 2 # resend at most twice (the default)
```

| Key                   | What it does                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `on_timeout`          | `continue`, `abort` or `retry`. Needs a `timeout`.                                                                                                                                          |
| `retries`             | How many times to resend, 1–10 (default 2). Only with `retry`.                                                                                                                              |
| `retry_from`          | Resend every step from this one to the wait: an earlier step of the same list, by its `alias` (or a top-level step's `id`). Without it, only the step just before (skipping disabled ones). |
| `continue_on_timeout` | With `retry`: `true` goes on with the next step once the retries run out. Without it the run stops (`failed`).                                                                              |

While it retries, the step shows "retry 1 of 2" on the progress screen, the automations page
and a `status` widget on the script. Each retry is in the run's step history (`attempts`) and the
log, with what was resent. When the retries run out, the run stops and says so on the panel, the
status widget and in the log, unless the step has `continue_on_timeout: true`: then the run goes
on, with the top-level step that holds the wait marked failed (even when the wait is inside its
`sequence`), and ends `failed` so someone looks. Stopping the run from a panel stops it mid-retry
too.

What can be resent, so a retry never does something surprising:

- Only steps in the **same list** as the wait: the wait's own `sequence`, `then`, `else` and so
  on. `retry_from` can't reach into a branch or out of one, and a wait alone in a `parallel`
  branch has nothing to resend (make the branch a `sequence`).
- Never **manual steps**: a person did those. Start the retry after one with `retry_from`.
- At the top level, not a step with **`after`**, and not a wait that has one: put the wait and
  what it resends in a `sequence`, and give that the `after`.
- Resent steps run as they did the first time (a resent step that fails stops the wait the same
  way), but keep their own tick on the progress screen; the wait's step shows the retry.

For anything more involved, repeat until it worked:

```yaml
- repeat:
    sequence:
      - { action: power.set, target: { entity: projector }, data: { state: 'on' } }
      - wait_template: "{{ state('projector') == 'on' }}"
        timeout: 60s
    until: "{{ state('projector') == 'on' }}"
```

**TVs.** Every TV driver has the same entities (see the
[driver interface](driver-interface.md#tvs-and-other-shared-layouts)), so this works whatever
the brand: `tv` has power, inputs and remote keys, and `apps` launches apps.

```yaml
- action: power.set
  target: { entity: [lobby-tv/tv, cafe-tv/tv] }
  data: { state: on }
- wait_template: "{{ state('lobby-tv/tv') == 'on' and state('cafe-tv/tv') == 'on' }}"
  timeout: 60s
  on_timeout: retry # resend power-on to both, twice at most
  continue_on_timeout: true # then go on without them
- action: source-select.select
  target: { entity: [lobby-tv/tv, cafe-tv/tv] }
  data: { option: hdmi1 }
- action: remote.press
  target: { entity: lobby-tv/tv }
  data: { key: volume-down, repeat: 5 }
```

## Manual steps

A step a person does, such as a switch nothing can reach yet, goes between the others:

```yaml
sequence:
  - id: video-rack
    manual: Switch on the video rack
    help: equipment/video-rack#turn-on
    after: [] # from the start, beside the steps below
  - action: switch.set
    target: { entity: stage-rack }
    data: { on: true }
  - alias: Starting the projector
    after: video-rack
    action: power.set
    target: { entity: projector }
    data: { state: 'on' }
  - manual: Turn on the sound desk
    until: "{{ state('desk') == 'on' }}"
  - manual: Check the mic batteries
    optional: true
```

| Key        | Notes                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------- |
| `manual`   | What to do. The panel shows it with a box to tick.                                                 |
| `help`     | A [help topic](dashboards.md#guides-for-manual-steps) that shows how, with `#tab` to open at a tab |
| `until`    | A template: the step ticks itself off when it is true. It can still be ticked by hand.             |
| `optional` | Nothing waits for it, and the run can end without it. It can be ticked off afterwards.             |

**Order.** A step waits for everything before it, manual steps included, so an amplifier listed
after "Turn on the sound desk" can't come on early. `after` (an earlier step's `id`, a list of
them, or `[]`) takes a step out of that order: it runs beside the others once those are done, and
the steps below don't wait for it. It works on any step. `manual`, `id` and `after` are for
top-level steps, not steps inside `if`, `parallel` and the like.

Starting such a script from a panel, with a preset or any button, opens its list. While a step
waits, every panel whose dashboard uses the script says so, and a tap opens the list there. The
list says which panel or person ticked a step. Panels held by the service lock can't tick steps
unless the script is in its `allow` list. A server restart ends a run: start it again.

When a smart plug takes over the job, replace the manual step with its `switch.set`.

## Run modes

What happens when a routine is started while it is still running, as in Home Assistant:

| `mode`             | A new start…                                     |
| ------------------ | ------------------------------------------------ |
| `single` (default) | is refused ("already running").                  |
| `restart`          | stops the running one and starts again.          |
| `queued`           | runs after the running one; up to `max` waiting. |
| `parallel`         | runs alongside; up to `max` at once.             |

`max` defaults to 10. A running routine can be stopped with `run.stop`: from a panel (the
progress screen's Cancel), the Automations page, or another automation.

## Scenes

```yaml
name: Service defaults
entities:
  vip1: { mute: true, level: 0.75 }
  program: { source-select: in-2 }
  house-lights: { power: 'on', level: 0.8 }
  stage-message: { text: '' }
```

Each capability takes its main value (`mute: true`, `level: 0.75`, `power: 'on'`,
`switch: on`, `source-select: in-2`, `transport: playing`, `sequence: 0`) or its full state
(`mute: { muted: true }`, `color: { kelvin: 3000 }`, `climate: { mode: heat, target: 20 }`).
Recalling the scene sends every entity's commands together, each entity's in the order
written. The recall fails, listing which, if any device refuses.

## Checklists

A checklist is a list people tick off, such as the room's reset between two services. Every panel
shows the same ticks, because the server keeps them, and a restart keeps them too.

```yaml
# checklists/between_services.yaml
alias: Between services
sections:
  - title: Stage
    items:
      - { id: batteries, title: Swap the handheld mic batteries, help: main/audio }
      - id: mics-muted
        title: Mute the handheld mics
        until: "{{ state('vip1') && state('vip2') }}"
  - title: Lobby
    items:
      - { id: coffee, title: Refill the coffee, optional: true }
```

| Key        | Notes                                                                              |
| ---------- | ---------------------------------------------------------------------------------- |
| `id`       | Names the item's tick, unique in the list. Change it and the item starts unticked. |
| `title`    | What to do.                                                                        |
| `help`     | A [help topic](dashboards.md#guides-for-manual-steps) that shows how, with `#tab`  |
| `until`    | A template: the item ticks itself off when it turns true.                          |
| `optional` | The list is complete without it.                                                   |

Sections have an optional `title`. A panel shows the list with the
[`checklist` widget](dashboards.md#widgets); the rows are the same as a script's manual steps.

Each tick keeps when it was made and by which panel or person (or automation). The entity's
`checklist` state lists every item (`id`, `done`, `at`, `by`, `automatic`), with `done` and
`total` (the items that aren't optional) and `complete`, which is also its main value. Its
actions:

| Action              | Does                                                                           |
| ------------------- | ------------------------------------------------------------------------------ |
| `checklist.check`   | `{ item: batteries }` ticks an item. A second tick keeps the first one's name. |
| `checklist.uncheck` | `{ item: batteries }` takes a tick back.                                       |
| `checklist.reset`   | Clears every tick.                                                             |

Unlike a script's manual step, a tick can be taken back: tap it again. An item with `until` ticks
itself when its template turns true; taken back while the template is still true, it stays
unticked until the template turns false and true again. A reset looks again, so what is still
true ticks straight away.

Automations can clear a list, and react when it is complete:

```yaml
- id: clear_checklist
  triggers: { trigger: time, at: '06:00', weekday: sun }
  actions:
    - action: checklist.reset
      target: { entity: checklist.between_services }
- id: room_ready
  triggers: { trigger: state, entity: checklist.between_services, to: true }
  actions:
    - action: text.set
      target: { entity: stage-message }
      data: { value: Room is ready }
```

The ticks live in the server's database, by the checklist's id and each item's id. An item whose
`id` leaves the file loses its tick, and so does a checklist whose file is deleted or renamed: a
renamed file starts fresh. Panels held by the service lock can't tick items unless the checklist
is in its `allow` list.

## Variables

Variables are values Enlighten keeps for the room, like Home Assistant's `input_boolean`,
`input_number`, `input_text`, `input_select` and `input_datetime` helpers or Companion's custom
variables: "Walk-in music" on or off, "Service type", tonight's attendance, the next service's
start. Panels show and set them with the usual widgets, so a feature can be switched on and off
from a toggle (a widget's `visibility` or `disabled`), and automations read them to decide what
to do.

They are defined under **Admin › Variables**, not in YAML: each has a name, an id, a type with
its settings, an initial value and a rule for who may change it. Definitions and current values
are stored in the server's database, so values survive a restart, and they travel in the
config export. Each is the entity `variable.<id>` on the Enlighten device, with the capability
of its type:

| Type          | Capability      | Settings                                    | `state('variable.x')` is                                  |
| ------------- | --------------- | ------------------------------------------- | --------------------------------------------------------- |
| On/off        | `switch`        |                                             | `true` or `false`                                         |
| Number        | `number`        | min, max, step, unit, slider or − / + shown | a number                                                  |
| Text          | `text`          | longest, a pattern it must match            | a string                                                  |
| Choice list   | `source-select` | the options                                 | the chosen option as written, e.g. `'Youth'`              |
| Date and time | `datetime`      | a date, a time of day, or both              | `'2027-01-03'`, `'09:30'`, `'2027-01-03T09:30'` or `null` |

Values are typed, so templates compare them naturally:

```yaml
"{{ state('variable.walk_in_music') }}"                 # true or false
"{{ state('variable.attendance') > 50 }}"
"{{ state('variable.service_type') == 'Youth' }}"
"{{ state('variable.next_service') >= '2027-01-03' }}"  # dates compare as text
"{{ state('variable.stage_note') | upper }}"
```

Dates and times always have one shape: `YYYY-MM-DD`, `HH:MM` (24-hour, no seconds) or
`YYYY-MM-DDTHH:MM`, in the server's local time. Because the shape is fixed, comparing them as
text puts them in time order: compare with a string of the same shape, such as `'09:30'` for a
time or `'2027-01-03'` for a date (a date and time is after its date alone). A value sent with
seconds or a UTC offset is stored in that shape.

In `state` triggers and conditions they work as other entities do: `state: 'on'` matches an
on/off variable that is on, `to: Youth` a choice, and `numeric_state` with `above` / `below`
a number.

```yaml
# automations/walk_in_music.yaml
alias: Walk-in music
triggers:
  - trigger: time
    at: '09:30'
    weekday: sun
conditions:
  - condition: state
    entity: variable.walk_in_music
    state: 'on'
  - condition: template
    value_template: "{{ state('variable.service_type') != 'Special event' }}"
actions:
  - action: source-select.select
    target: { entity: scenes }
    data: { option: scene-2 }
```

A `state` trigger on a variable fires when someone changes it:

```yaml
triggers: { trigger: state, entity: variable.service_type, to: Youth }
```

**Setting one** is an ordinary action, with templates if needed. The value must fit the
variable's settings (in range, one of the options, short enough); otherwise the step fails with
the reason. Numbers are rounded to the step.

| Type          | Action                                               |
| ------------- | ---------------------------------------------------- |
| On/off        | `switch.set` with `{ on: true }`, or `switch.toggle` |
| Number        | `number.set` with `{ value: 42 }`                    |
| Text          | `text.set` with `{ value: 'Communion today' }`       |
| Choice list   | `source-select.select` with `{ option: Youth }`      |
| Date and time | `datetime.set` with `{ value: '2027-01-03T09:30' }`  |

```yaml
- action: number.set
  target: { entity: variable.attendance }
  data: { value: "{{ state('variable.attendance') + 1 }}" }
```

**Who may change it** from a panel or an account is part of each variable: anyone (the
default), technicians (anyone signed in: technicians and admins), admins only, or a list of
panels (by name, former name or id, as in `service-lock.yaml`; signed-in admins may too). The
server enforces it: a command from anyone else is refused with the error `not_allowed`
("Only admins can change Service type"), and their panels show the widget greyed out with the
reason. Automations and scripts can always change variables. The service lock applies to them
as to any entity.

**Changing a definition** keeps the value where it still fits: a number is clamped into a new
range, text is cut to a new length, a date and time becomes its date when the time is
dropped, and a value the new settings rule out (a removed option) goes back to the initial
value. A new type starts from its initial value. **Renaming** a variable's id keeps the old id
working in dashboards and automations, as a renamed device's old name does, until another
variable takes it; the admin page shows what uses it, so you can update those when convenient.
**Removing** one shows what uses it first; those references stop working.

Variables live in the database, not the config folder, so a config folder copied to another
server needs its variables too: export and import the configuration, or add them by hand.
References to variables that don't exist are reported like any unknown entity. In demo mode
(`pnpm dev`) the server adds the example room's variables.

## The service lock

While the service lock is on, the panels it applies to can't change anything: the server
refuses their commands (error `locked`) and they show their lock screen. Each dashboard's
emergency button (the lock screen's press-and-hold) keeps working, and so do the entities in
`allow`. People who sign in, technicians and admins, are never locked: they can change
anything, including turning the lock off. Automations aren't locked either.

```yaml
# service-lock.yaml
panels: [Stage left, Stage right] # adopted panels by name or id, or `all` (default)
allow: [house-lights] # entities locked panels may still control
```

A renamed panel is still held under its former name, until another panel takes that name.

With several rooms, `rooms: [main-room]` holds every panel whose home room (Admin › Panels) is
the main room. Panels listed by name are held too; with `rooms` and no `panels`, panels of other
rooms aren't held. There is one lock for the whole server; the overview shows, per room, whether
it holds that room's panels.

Turn it on and off with the `service-lock` entity: a toggle on a panel, the Automations page,
or an automation:

```yaml
triggers: { trigger: time, at: '09:55', weekday: sun }
actions: { action: switch.set, target: { entity: service-lock }, data: { on: true } }
```

On a locked panel, entering its dashboard's `lock.pin` lets that panel off until the lock is
next turned off. A dashboard without a `lock:` section still shows a plain lock screen while
locked, with no keypad. The lock stays on across a server restart. See also the dashboard
[lock screen](dashboards.md#lock-screen), which can also lock a panel's screen by itself
(the rail's Lock button, `idle`, `when`); those locks only cover the screen.

## Templates

Templates are Enlighten's expression language, as in dashboards, not Jinja:
`{{ state('rack-temperature') | round(1) }}`, `{{ entity('vip1').mute.muted }}`,
`{{ state('projector') == 'on' && !state('service-lock') }}`. See
[dashboards: dynamic values](dashboards.md#dynamic-values).

`room('projector')` is the id of an entity's room (or `null`), `room_name('projector')` its
name, and `room_entities('kids-room')` the ids of a room's entities, so
`{{ room_entities('kids-room') | length }}` counts them. A room named in quotes that the server
doesn't have is a warning, as in a target.

In an automation, the conditions and actions can read what fired it as `trigger`:

| Trigger                   | `trigger` holds                                                         |
| ------------------------- | ----------------------------------------------------------------------- |
| `state`                   | `entity` (full id), `from`, `to`                                        |
| `numeric_state`           | `entity`, `value`                                                       |
| `time`                    | `at`                                                                    |
| `device`                  | `device` (id), `to`                                                     |
| `midi`, `dmx`, `rosstalk` | `entity` and the message's fields (see [above](#midi-dmx-and-rosstalk)) |
| `template`, `startup`     | only `trigger.trigger`                                                  |

`trigger.trigger` is always the trigger's kind. So a MIDI fader can drive a mixer level:

```yaml
alias: Pastor's mic from the MIDI fader
mode: restart
triggers:
  - { trigger: midi, entity: midi-1/midi, type: controlChange, channel: 1, controller: 7 }
actions:
  - action: level.set
    target: { entity: vip1 }
    data: { value: '{{ trigger.value / 127 }}' }
```

and one automation can tell RossTalk GPIs apart:

```yaml
triggers:
  - { trigger: rosstalk, entity: rosstalk-1/rosstalk, command: GPI, args: [1, 2] }
actions:
  - choose:
      - conditions: "{{ trigger.args == '1' }}"
        sequence: [{ scene: scene.walk_in }]
      - conditions: "{{ trigger.args == '2' }}"
        sequence: [{ scene: scene.sermon }]
```

Scripts started with `run.start` don't see the `trigger` of the automation that started them.

## Coming from Home Assistant

- Entities are named with `entity`, not `entity_id`, and target only entities (`target:
{ entity: … }`).
- An action is `capability.action` (`switch.set`, `level.set`) with `data`, not
  `domain.service`. Starting a script is `action: run.start, target: { entity: script.x }`,
  which doesn't wait for it to finish.
- `startup` replaces `trigger: homeassistant, event: start`; `device` triggers on a device
  connecting or disconnecting.
- `midi`, `dmx` and `rosstalk` triggers react to incoming protocol messages; templates read
  what fired the automation as `trigger`, as in Home Assistant (with `trigger.to` rather than
  `trigger.to_state.state`).
- A wait can `retry` on timeout (`on_timeout`, `retries`, `retry_from`), which Home Assistant
  can't; `continue_on_timeout` works as there.
- Helpers (`input_boolean`, `input_number`, `input_text`, `input_select`, `input_datetime`)
  are [variables](#variables), defined under Admin › Variables and named `variable.<id>`. A
  time trigger can't yet take its time from a variable (`at: input_datetime.x`).
- Not (yet) supported: trigger ids, `variables`, `for_each`, Home Assistant `event` triggers,
  `time_pattern`, `sun` and `zone`.
