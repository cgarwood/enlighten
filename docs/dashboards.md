# Dashboards

Dashboards are YAML files in the server's **dashboards folder** (`ENLIGHTEN_DASHBOARDS`,
default `data/dashboards`; demo mode uses `data/demo-dashboards`, a copy of
[`examples/dashboards`](../examples/dashboards) made on first start, so delete it to reset).
The server reloads them when a file is saved and open panels update at once. Admins can also
edit them in the **visual editor** (see "The visual editor" at the end), which writes the
same files.

The idea: sensible defaults, everything overridable, and most things able to follow the live
state of any entity.

```
entities.yaml                 aliases for entities, shared by every dashboard
themes/<theme>.yaml           tokens, CSS and widget defaults
themes/<theme>.css            optional restyling; images here resolve next to it
templates/<template>.yaml     parameterised widgets
help/<topic>.md               help topics, Markdown (see "Help")
help/_<section>.md            sections that topics !include
<dashboard>/dashboard.yaml    one dashboard per folder (the folder name is its id)
anything else                 free to !include
```

`!include path/to/file.yaml` pulls another file in anywhere (relative to the including
file, never outside the folder); that is how two dashboards share a page. YAML anchors,
aliases and `<<` merge keys work too.

**Problems** are listed on the admin _Dashboards_ page and in the server log, each
with its file, line and path (`pages[0].widgets[3].bind.level`). If a dashboard picks up an
error, panels keep showing its last good version until it is fixed.

## Entities and references

Config never needs full entity ids. Anywhere an entity is expected, write one of:

| Form         | Example                              | Meaning                                                                                 |
| ------------ | ------------------------------------ | --------------------------------------------------------------------------------------- |
| alias        | `vip1`                               | from `entities.yaml`, or the dashboard's own `entities:`                                |
| `device/key` | `dlive-sim/ip-1`                     | the device's label as a slug ("dLive (sim)"), or its id                                 |
| full id      | `example-church/main-room/k3x9/ip-1` | as the server names it                                                                  |
| built in     | `script.room_off`, `variable.note`   | every automation, script, scene, checklist and variable ([automations](automations.md)) |

Renaming a device doesn't break references: its former names keep working until another device
takes them. Two devices can't have the same name. A widget whose reference names nothing shows
"Not set up".

Point aliases at devices once in `entities.yaml` and use only aliases on dashboards: moving a
room from the simulator to real gear, or swapping a device, then means editing one file.

### Names people see

Aliases are short names for config; panels never show them. Where a widget shows an entity's
name, the first of these wins:

1. the widget's own `title` (or label);
2. the entity's **friendly name**, set under **Admin › Entities** ("Pastor mic");
3. the name the driver gives it ("Input 3").

Friendly names live in the server's database, not in the config folder, so every dashboard,
automation progress screen and log uses the same one, and renaming a device keeps them. The same
page can put an entity in a **room** of its own; otherwise it is wherever its device is (Admin ›
Devices). Rooms are set up under **Admin › Rooms**. The editor's entity pickers list entities by
room, and match what is typed against friendly names, driver names and rooms. In templates, an entity's `name` is the
name it shows.

## Rooms and the building overview

A server can run several rooms. They organise things, like Home Assistant's areas; they don't
fence anything off, so a dashboard may show another room's entities and a script may switch
another room's equipment. A server with no rooms works as before.

- A dashboard can say which room it is for, with `room: kids-room` (the room's id, as Admin ›
  Rooms shows it). The dashboard list groups dashboards by room, the title bar shows the room's
  name, and a panel whose home room is set (Admin › Panels) opens that room's dashboard first.
- The **building overview** (`/overview`, the Overview link in a technician's menu; an admin's home
  page has the same cards) has a card per room: its
  devices' health, what is on, scripts running, checklists under way, whether its
  panels are locked, and the room's quick actions (chosen under Admin › Rooms; with more than
  four, the card shows the first three). Tapping a card opens
  the room: its entities by device, with power and switch toggles. Things that are in no
  room have a card of their own.
- A button reaches it with `tap: { action: overview }`, or `{ action: overview, room: kids-room }`
  for one room; the overview then has a Back button to the dashboard.

## Dashboard file

```yaml
title: Main Room # required
room: main-room # the room it is for (Admin › Rooms); optional
theme: main # themes/main.yaml; `default` if there is one
home: audio # first page to open; defaults to the first page
tokens: { accent: '#38bdf8' } # override theme tokens for this dashboard
breakpoints: { phone: 700, desktop: 1400 } # widths in CSS px
shell:
  nav: rail # rail | bottom | none, or per size: { phone: bottom, tablet: rail }
  title_bar: true
  clock: true
  logo: themes/logo.png # relative to the dashboards folder, or a URL
access:
  panels: all # or a list of adopted panel names / ids; a renamed panel stays included
  technicians: all # or a list of usernames; admins always see every dashboard
entities: { mic1: vip1 } # aliases for this dashboard only
defaults: { channel-strip: { max: 0.92 } } # see "Defaults"
standby: { ... } # see "Standby screen"
lock: { ... } # see "Lock screen"
help: { topics: [main/*, shared/*] } # see "Help"
pages: [...] # required
```

On phones a `rail` becomes a bottom bar unless `nav` says otherwise for `phone`.

## Pages

```yaml
- id: audio # required; used in the URL
  title: Audio # required
  icon: audio
  color: $c-audio # rail accent
  nav: true # false: hidden from the rail, still reachable by a navigate action
  columns: 12 # grid columns, or per size { tablet: 12, phone: 4 }
  rows: 2 # a number divides the height evenly; `auto` (default) scrolls
  gap: 16
  tokens: {}
  defaults: {}
  visibility: ... # a condition; hides the page from navigation
  help: main/audio # the help topic Help opens at on this page
  widgets: [...]
```

## Layout

Every page and every `group` is a grid. A widget's `at` is `[column, row, width, height]`
(1-based, in cells), or one per screen size:

```yaml
at: [1, 1, 2, 8] # tablet and desktop
at: { tablet: [1, 1, 2, 8], phone: [1, 1, 4, 6], desktop: false } # false hides it there
size: [2, 8] # used when there is no `at`: widgets flow in order
```

Tablets and desktops borrow each other's values. **Phones never borrow**: unless a page or
widget gives a `phone:` value, a phone shows widgets in order, 4 columns wide, scrolling.

## Widgets

Keys every widget takes:

| Key                         | Notes                                                                     |
| --------------------------- | ------------------------------------------------------------------------- |
| `type`                      | required                                                                  |
| `id`                        | optional, stable; generated from the position if absent                   |
| `entity`                    | the entity its slots use (see each type)                                  |
| `bind`                      | `{ slot: entity }` for slots that use another entity                      |
| `title`, `subtitle`, `icon` | dynamic; title defaults to the entity's name where it makes sense¹        |
| `color`                     | dynamic; the widget's accent (`--c`), e.g. `$c-audio`                     |
| `background`, `class`       | dynamic; on the widget's card                                             |
| `style`                     | `{ css-property: dynamic value }` on the widget's card                    |
| `tokens`                    | token overrides for this widget and its children                          |
| `visibility`                | condition; hidden widgets leave their cell empty                          |
| `disabled`                  | condition; greyed and untouchable                                         |
| `confirm`                   | `true` or the question to ask before acting                               |
| `tap`                       | an action or list of actions, replacing the widget's own                  |
| `lock`                      | `readonly` / `normal`: behaviour while the panel is locked (not used yet) |
| `at`, `size`                | see Layout                                                                |

¹ Its friendly name if an admin gave it one, else the driver's (see
[Names people see](#names-people-see)).

Widgets whose entity is offline turn grey with the reason; a command the device refuses
shows its error on the widget for a few seconds.

| Type            | Slots (capabilities)                                                                                                                                | Own keys                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `group`         | —                                                                                                                                                   | `widgets`, `columns` (default 1), `rows`, `gap`, `card`, `tabs`, `defaults`                             |
| `label`         | `target` (any)                                                                                                                                      | `text`, `size` (sm/md/lg/xl), `align`                                                                   |
| `button`        | `target` (trigger, switch, power, mute, source-select)                                                                                              | `option`, `active`, `variant` (solid/soft/outline/stripe), `compact`                                    |
| `toggle`        | `target` (mute, power, switch)                                                                                                                      | `on_label`, `off_label`, `on_icon`, `off_icon`                                                          |
| `fader`         | `level`, `meter`                                                                                                                                    | `orientation`, `min`, `max`, `touch` (relative/jump), `scale` (dlive/none), `meter`, `readout`          |
| `channel-strip` | `level`, `mute`, `meter`; `battery`, `rf`, `pack` (sensors, only through `bind`)                                                                    | as `fader`, plus `low_battery` (default 20)                                                             |
| `source-picker` | `select` (source-select)                                                                                                                            | `options` (ids or `{id, label, icon, visibility}`), `columns`, `tone`, `compact`                        |
| `status`        | `target` (status, sensor, power, switch, transport, number, text, source-select, datetime, run)                                                     | `text`, `severity` (ok/warning/error)                                                                   |
| `clock`         | `clock`                                                                                                                                             | `format` (auto/mm:ss/h:mm:ss), `controls`, `compact`, `progress`, `warn_at` (s)                         |
| `light`         | `level`, `power` (power or switch)                                                                                                                  | `label`, `levels` (% list, `{value, label}` items, or `false`), `slider`, `touch` (relative/jump)       |
| `preset`        | `run` (run)                                                                                                                                         | `steps`, `page`, `note`, `open_label`                                                                   |
| `now-playing`   | `track` (now-playing), `transport`, `clock` (playhead), `playlist` (source-select); `volume` (level), `output` (source-select, only through `bind`) | `layout` (card/bar), `playlists`, `volume`, `note`                                                      |
| `slide-grid`    | `sequence` (sequence)                                                                                                                               | `columns`, `show` (image/text/both), `controls`, `sections`, `follow`                                   |
| `now-next`      | `sequence` (sequence), `playlist` (sequence, only through `bind`)                                                                                   | `show` (image/text), `controls`                                                                         |
| `cue-list`      | `sequence` (sequence)                                                                                                                               | `controls`, `numbers`, `search`, `follow`                                                               |
| `browser`       | `browse` (browse)                                                                                                                                   | `root`, `columns`, `search`                                                                             |
| `music-library` | `browse` (browse)                                                                                                                                   | `sources` (`{entity, title?}` list), `search` (default true)                                            |
| `message`       | `message` (message)                                                                                                                                 | `suggestions` (values by field name)                                                                    |
| `text-entry`    | `text` (text)                                                                                                                                       | `placeholder`, `presets`, `clear` (default true)                                                        |
| `number`        | `number` (number)                                                                                                                                   | `mode` (stepper/slider), `step`                                                                         |
| `datetime`      | `datetime` (datetime)                                                                                                                               | —                                                                                                       |
| `live-button`   | `button` (button)                                                                                                                                   | `hold`                                                                                                  |
| `checklist`     | `checklist` (checklist)                                                                                                                             | `reset` (default true)                                                                                  |
| `video`         | `video` (video)                                                                                                                                     | `fit` (contain/cover), `format` (auto/h264/jpeg), `stale_after` (s, default 3), `delayed`, `fullscreen` |

`slide-grid`, `cue-list` and `browser` are the presentation remote, styled after the
ProPresenter mockup. `slide-grid` shows a sequence's items as pictures (ProPresenter `slides`),
each with a bar in its group's colour, the live one lit and kept in view, under the
presentation's name and "Slide 3 of 12"; tapping one goes to it, and `controls` adds Previous
and Next below. `sections: true` puts group headings between runs of slides instead.
`cue-list` shows a sequence as rows under its headings (a ProPresenter `playlist` or
`announcement`). `browser` walks a `browse` entity a level at a time: a folder opens, an item
fires, and one that is both (a presentation) opens on tap and fires from its ▶ button; it shows
pictures as tiles when the items have them, tagged Video, Still or Audio and with their length
when the device says (ProPresenter does; it doesn't say whether a video loops). `root` starts it at a path the device gave and
stops "back" there. `search` adds a box that filters either list. `message` fills in an
audience message's fields and shows or hides it; `text-entry` shows a text such as a stage
message, and a tap on one of its `presets` puts it in the box to show.

`now-next` shows the slide on screen beside the next one, under the presentation's name and
"Slide 3 of 12". With `bind: { playlist: pp-playlist }` the last slide's Next names the playlist
item that follows. Tapping a slide does nothing; `controls` adds Previous and Next below.

`now-playing` shows the track, artist and artwork with play/pause and next/previous, and a
progress bar from the playhead clock that seeks when dragged (if the transport lists `seek`).
`layout: bar` is the music page's wide transport bar: it adds shuffle and repeat (when the
transport lists them), a volume fader (`volume: true`, or a `volume` slot bound to another
entity), "Playing on" with the output to choose from (`output`, e.g. Spotify's devices), and a
`note` such as "Music channel on the desk". On a narrow screen it stacks.

`music-library` is the music browser, styled after the music mockup: a tab for each of its
`sources` (any `browse` entity in the [music shape](driver-interface.md#music-libraries), such
as Spotify, ProPresenter's `audio-library` or the simulator's player), the source's playlists
down the side, and the open playlist's tracks with the playing one lit. A tap on a track plays
it within its playlist; the playlist's own button plays it from the start. `search` (when the
source can search) shows playlists and songs that match. On a narrow screen it shows one side
at a time. Pair it with a `now-playing` bar for the transport.

`checklist` shows a [checklist](automations.md#checklists) (`entity: checklist.between_services`)
in its sections, with a count and a progress bar. Each row is a script's manual-step row: a box
to tick or untick, the item, and under it who ticked it and when ("Done · Booth panel · 9:41";
"Enlighten saw it" for items that tick themselves). **How to** opens the item's help topic even
when the dashboard doesn't list it, and can tick the item from there. **Reset** asks first, then
clears every tick on every panel; `reset: false` hides it. The ticks live on the server, so every
panel shows the same list.

`number` sets a number: − and + buttons with the value and its unit between (`mode: stepper`),
or a slider (`mode: slider`), never past the entity's minimum and maximum. Without `mode` it
uses what the entity asks for (a variable's "Panels show it as"), else the stepper; `step`
overrides how much − and + change it. `datetime` sets a date, a time of day or both with the
tablet's own picker, and shows the value in words ("Sunday 3 January, 10:00").

`video` shows a live picture from a camera or capture card (a
[video capture](../drivers/video-capture/README.md) device's `video`). It plays H.264 where the
panel can (Media Source; `ManagedMediaSource` on iPad and iPhone) and JPEG stills otherwise;
`format: jpeg` asks for stills anyway, e.g. on an old panel. The picture is a second or more
behind the room, so it always carries a **Delayed** tag (`delayed: false` hides it). When no new
picture has come for `stale_after` seconds it fades and says so; it also says when the viewer
limit is reached and why the source is down. `fit: cover` fills the box, cropping the edges. A
tap fills the screen (`fullscreen: false` turns that off). In the editor it shows where the
picture goes without starting the source, and a panel lets go of the stream while its screen is
off, so the server stops encoding when nobody watches.

### Variables on panels

[Variables](automations.md#variables) (Admin › Variables) are entities named `variable.<id>`,
so the usual widgets bind to them:

| Variable type | Widgets                                                      |
| ------------- | ------------------------------------------------------------ |
| On/off        | `toggle`, `button` (toggles it), `status`                    |
| Number        | `number`, `status`; `label` with `{{ state('variable.x') }}` |
| Text          | `text-entry`, `status`, `label`                              |
| Choice list   | `source-picker`, `button` with `option: Youth`, `status`     |
| Date and time | `datetime`, `status`                                         |

Their main values are typed (true/false, a number, the text, the chosen option, a date string),
so a variable can switch a feature on and off for every panel at once:

```yaml
- { type: toggle, entity: variable.walk_in_music, title: Walk-in music }
- type: group
  title: Walk-in
  visibility: "{{ state('variable.walk_in_music') }}" # hidden while it is off
  widgets: [...]
- type: label
  text: 'Youth night: keep the house lights low.'
  visibility: "{{ state('variable.service_type') == 'Youth' }}"
- type: button
  title: Start countdown
  disabled: "{{ state('variable.attendance') < 10 }}"
```

A page can use `visibility` the same way. A variable this panel or person may not change (its
"Who may change it" leaves them out) shows greyed out with the reason, such as "Technicians
only", and the server refuses the change. The example room's **Service** page uses all five.

`live-button` is a [Companion](../drivers/companion/README.md) button drawn as Companion draws it,
following its text and colours. A tap presses and releases it; with `hold: true` it goes down on
touch and up on letting go, for buttons that act while held (`confirm` turns that off).

`group` with `tabs: true` shows one of its widgets at a time, with a tab for each named by its
title, e.g. Playlist and Library, or Macros, Looks and Stage. A `clock` with `compact: true` is
one row (name, `subtitle`, time, small start/stop and reset buttons), for a list of timers in
a group. `progress: true` adds a bar that fills as the time goes, for a clock whose length is known
(a ProPresenter timer, a playhead; not ProPresenter's video countdown, which has none), and
`warn_at: 60` turns the time amber when 60 seconds or fewer are left. Past zero it is red.

`light` is the standby screen's house-lights card: a bulb that glows while on, the level in
words, an on/off switch and level buttons (default Off, 25%, 50%, 75%, Full). Without a power
or switch capability the switch sets the level to 0 or full. `slider: true` adds a slider for any
level in between; moving it up from Off turns the light on. Like a fader it acts straight away,
without asking `confirm` or running `tap`, and moves with the finger unless `touch: jump`.

`preset` is a large "start the room" button. It starts a script on the server (`entity`), or
its own `steps` run one after another, while a progress
screen shows each one; then `page` opens (default: the home page). Without `steps` it runs `tap`
and opens `page`. See [Presets](#presets).

`button` without `tap` fires a trigger, selects `option` on a source-select, or toggles a
switch, power or mute; it is lit (`active`) while that is on, muted or selected. Without
`icon` it shows the entity's own picture, and without `color` it takes the entity's own colour,
when the device gives them (ProPresenter macros do). `variant: stripe` is left-aligned with a
bar in its colour down the left edge, as macros look in ProPresenter; `compact` makes a smaller
button for a row of minor actions, and a smaller `source-picker` for a side pane. `min`/`max`
on faders are positions 0–1: the admin's floor and ceiling.

A fader moves as far as the finger does, from where it was, so an accidental tap changes
nothing. With `touch: jump` it goes to where it is touched, which suits a dimmer more than a
mixer. On a page that scrolls, a vertical fader moves only by its knob, and a swipe beside it
scrolls.

## Dynamic values

Most visual keys (`title`, `color`, `icon`, `style` values, …) take one of three forms:

```yaml
title: VIP 1 # static
background: # a state map
  entity: vip1 # an entity, or one of the widget's slot names; default: the widget's entity
  value: mute.muted # a path into the entity; default: its main value
  map: { true: $danger, default: $surface } # keys are matched as text
subtitle: "{{ state('vip1-pack') == 'muted' ? 'Pack switch is OFF' : 'Handheld' }}" # template
```

A template that is only `{{ … }}` gives the expression's own value; otherwise the results are
interpolated into the text. Expressions are [Jexl](https://github.com/TomFrost/Jexl), a small
sandboxed language: they can read values and call what is listed here, nothing else.
`a ? b : c` picks between two values, also straight after a call or transform:
`{{ state('variable.walk_in_music') ? 'Walk-in' : 'Service' }}`. (Plain Jexl 2.3 refuses that;
Enlighten carries a small fix in `patches/jexl@2.3.0.patch`.)

| Name                                                                                                             | Value                                                              |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `entity(ref)`                                                                                                    | the entity: `{ name, online, reason, value, <capability>: state }` |
| `state(ref)`                                                                                                     | `entity(ref).value`                                                |
| `self`, `slots.<name>`                                                                                           | the widget's entity, each slot's entity                            |
| `room(ref)`, `room_name(ref)`                                                                                    | the id and name of the entity's room, or `null`                    |
| `room_entities(room)`                                                                                            | the ids of the entities in a room, by its id (`[]` if none)        |
| `now()`                                                                                                          | ms since 1970 (doesn't re-evaluate on its own)                     |
| `min(…)`, `max(…)`                                                                                               |                                                                    |
| `\| upper`, `lower`, `round(n)`, `fixed(n)`, `percent`, `db`, `default(x)`, `clamp(a, b)`, `length`, `join(sep)` | transforms                                                         |

An entity's **main value** is, by the first capability it has: power state, switch on, mute
muted, transport state, selected source, status text, sensor / number / text / datetime value,
level, climate mode.

## Conditions

`visibility`, `disabled` and a button's `active` take a boolean, a template, a state map, or a
condition:

```yaml
visibility: { entity: vip1-battery, below: 20 } # one of: state, not, above, below, in
active:
  match: all # all (default) | any
  conditions:
    - { entity: vip1, value: mute.muted, state: true }
    - "{{ state('scenes') == 'scene-2' }}"
```

A missing or unknown entity makes a condition false.

## Actions

```yaml
tap: { action: call, entity: vip1, call: mute.set, params: { muted: true } } # capability.action
tap: { action: navigate, page: music }
tap: { action: standby } # show the standby screen
tap: { action: lock } # lock the panel (on a panel with a PIN)
tap: { action: help, topic: main/power } # open help; without `topic`, at the page's topic
tap: { action: overview, room: kids-room } # the building overview; `room` opens one room
tap: { action: none }
tap: [...several, run in order]
```

`entity` defaults to the widget's. A widget with `confirm` asks once before running them.

A button with a `tap` shows how its commands are doing: outlined until the devices confirm (or
until the script it started ends), then why it failed if it did. It is greyed out only when
nothing it acts on can be reached, so "Room off" still works with one device missing.

## Themes and tokens

```yaml
# themes/kids.yaml
extends: main # optional: build on another theme
color_scheme: light
css: kids.css # or a list; loaded after the built-in styles, so its rules win
fonts: [https://fonts.googleapis.com/…] # optional; needs the internet, falls back offline
tokens: { surface: 'rgba(255,255,255,.55)', radius: 26px, target: 68px }
defaults: { channel-strip: { scale: dlive } }
```

Tokens become CSS custom properties (`--surface`) and can be set by the theme, dashboard,
page or a single widget (`tokens:`), each level overriding the one before. Anywhere a colour
or style value is written, `$name` is shorthand for `var(--name)`.

Built-in tokens: `bg`, `surface`, `surface-2`, `surface-3`, `line`, `line-2`, `text`, `muted`,
`dim`, `on`, `warn`, `danger`, `pending`, `accent`, `c-power`, `c-audio`, `c-light`, `c-video`,
`c-graphics`, `c-wall`, `radius`, `radius-sm`, `gap`, `target` (minimum touch height),
`rail-width`, `font`, `wallpaper`, `wallpaper-dim`, `wallpaper-fallback`.

Theme CSS restyles components through their class names: `.dash`, `.rail`, `.nav`,
`.topbar`, `.card`, `.label`, `.btn` (`.active`, `.solid`), `.fader` (`.v`, `.bar`, `.thumb`),
`.meter`, `.strip`, `.rf`, `.picker`, `.player`, and per widget `.w-<type>`. The root also
carries `theme-<id>`, `page-<id>`, `bp-<size>` and `nav-<kind>` classes. Put images in the
theme's CSS (`.dash { --wallpaper: url('wallpaper.jpg') }`) so they resolve next to it.

## Defaults

Defaults fill keys a widget doesn't set, keyed by widget type or `*` for all:

```yaml
defaults:
  '*': { lock: readonly }
  channel-strip: { scale: dlive, max: 0.92 }
```

They cascade **theme → dashboard → page → group(s) → widget**; the nearer level wins, and the
widget's own keys win over all. `style`, `tokens` and `bind` merge key by key; every other key
is replaced. A default only applies to types that have the key.

## Templates

```yaml
# templates/mic-strip.yaml
params:
  input: { required: true }
  title: { required: true }
  icon: { default: mic }
widget:
  type: channel-strip
  entity: ${input}
  title: ${title}
  icon: ${icon}
  bind: { battery: '${input}-battery' }
```

```yaml
- use: mic-strip
  with: { input: vip1, title: VIP 1 }
  at: [1, 1, 2, 2] # any other key overrides the template's
```

`${name}` is replaced anywhere in the template; a value that is only `${name}` takes the
parameter as is (a number, a list). Templates may use other templates.

## Standby screen

What a panel shows while the room is off: logo, site and room, a large clock and date, a
status line with buttons on the left, and a column of widgets on the right (usually a `light`
and some presets). It covers the whole screen, rail included.

```yaml
standby:
  # Opens when this turns true (and on load while it is). Any condition.
  when:
    conditions:
      - { entity: stage-rack, state: false }
      - { entity: amp-rack, state: false }
  idle: 10m # also open after this long untouched (only while `when` is true, if given)
  logo: themes/logo.png # default: shell.logo
  name: Example Church # default: the site's name
  room: Main Room # default: the room's name
  status: # the line under the date; both dynamic
    text: "{{ state('stage-rack') ? 'Some systems are on' : 'All systems off' }}"
    severity: "{{ state('stage-rack') ? 'ok' : 'off' }}" # off / ok / warning / error
  links: # buttons beside the status; default: Advanced controls → home page
    - { title: Advanced controls, icon_end: right, tap: { action: navigate, page: power } }
  button: # the rail button that opens standby, after running `tap`; `false` hides it
    title: All off
    icon: power
    color: $danger
    confirm: Turn the room off?
    tap: [...]
  width: 540 # px of the widget column
  columns: 1 # the widget column is a grid like a page: columns, rows, gap
  tokens: {}
  defaults: {}
  widgets: [...]
```

Standby closes when someone goes to a page: a link, a preset, a `navigate` action. Tapping the
logo in the rail opens it again. `links` and `button` take `title`, `icon`, `icon_end`,
`color`, `confirm`, `visibility` and `tap`.

### Presets

```yaml
- type: preset
  title: Sunday service
  subtitle: Full audio, stage lights, cameras, ProPresenter
  icon: music
  color: $c-video
  page: audio # opened when the steps are done
  note: This takes about a minute. You can leave this screen.
  open_label: Open dashboard # the button that leaves the progress screen early
  steps:
    - title: Powering audio rack
      do: { action: call, entity: amp-rack, call: switch.set, params: { on: true } }
    - title: Starting the projector
      do: { action: call, entity: projector, call: power.set, params: { state: 'on' } }
      until: { entity: projector, state: 'on' } # wait for the device, not just the command
      timeout: 90s # default 30s
```

A step runs its `do` actions, then waits for `until` or, without one, for the devices to
confirm its commands. A step that times out or is refused is marked with a cross and the next
one starts anyway; the progress screen then stays open instead of opening `page`. Cancel stops
the remaining steps (what was sent stays sent).

The steps run in the panel, so leaving the progress screen doesn't stop them (the title bar
shows a chip to reopen it), but closing the dashboard does.

**A script instead of steps.** Bound to a script, the preset starts it on the server and the
progress screen follows it, step by step (each step's `alias`); it keeps going whatever happens
to the panel, and other panels can watch it too. Cancel stops the script. If it is already
running, the panel follows that run. Prefer this for anything that powers a room up or down.

```yaml
- type: preset
  entity: script.sunday_service # scripts/sunday_service.yaml
  title: Sunday service
  page: audio
```

## Lock screen

```yaml
lock:
  idle: 30m # also lock after this long untouched
  button: true # Lock in the rail, on a panel with a PIN (default: true)
  title: Controls are locked
  message: The production team locked this panel at {time}. Ask someone in the booth.
  hint: Enter the production PIN
  status: # a pulsing pill under the message; hidden when the text is empty
    text: Sunday service is live
    visibility: { entity: stage-rack, state: true }
  emergency: # press and hold; works while locked
    title: House lights to full
    done: House lights are at full # shown once the lights report it
    failed: Use the wall switch by the side door. # what to do if it didn't work
    hold: 2s
    tap: { action: call, entity: house-lights, call: level.set, params: { value: 1 } }
```

The lock screen shows while the **panel is locked**: the server then refuses the panel's
commands, except those of the `emergency` button. What locks a panel, its PIN and how long that
opens it are set per panel, under Admin › Panels; see
[automations: locking panels](automations.md#locking-panels). A dashboard without `lock:` still
shows a plain lock screen while its panel is locked.

On a panel with a PIN, the screen also locks from the rail's Lock button or a `lock` action, or
after `idle`. The browser remembers that, so reloading the tablet doesn't open it. Such a lock
keeps hands off the controls, but the server doesn't refuse that panel's commands. On a panel the
PIN opened, they hand it back to the panel's own lock instead.

`{time}` in `message` is when this panel locked; `title`, `message`, `hint` and `status.text` are
dynamic. The keypad shows only on a panel with a PIN. The server checks the PIN (panels never
receive it) and allows 10 wrong tries per panel every 5 minutes.

Its top shows the same logo, site and room as the standby screen (standby's `logo`, `name` and
`room`, or the shell's logo and the server's names).

## Help

Help topics are Markdown files in `help/`, written by whoever sets up the room. Panels show
them in a sheet opened from the **?** in the title bar or a `help` action: topics down the side,
the open one beside them.

```
help/
  _sections/production-team.md   a section: only used through !include
  shared/status.md               topic shared/status
  front/getting-started.md       topic front/getting-started
  front/audio.md
  backstage/getting-started.md
  backstage/monitors.md
```

A topic's id is its path under `help/` without `.md`. Files and folders whose names start with
`_` are **sections**, not topics: pieces several topics share, such as a phone number or how to
change mic batteries.

```markdown
---
title: Microphones and sound # default: the first # heading, else the file name
category: Using the room # topics with the same category are listed together under it
order: 20 # sorts topics a pattern matched; lower first, no order last
pages: [audio] # Help opens here on these pages (page ids)
---

# Microphones and sound

Batteries are in the green drawer at the back of the booth.

!include ../_sections/silent-mic.md
```

The front matter (between the `---` lines) is optional. A line that is only
`!include path.md` is replaced by that file: relative to the file it is in, inside `help/`,
with its own front matter dropped. Sections can include other sections. Include lines inside
code blocks are left alone.

Each dashboard picks its topics:

```yaml
help:
  topics: [front/*, shared/*] # ids or patterns; default: every topic
  title: Help # the sheet's heading
  button: true # the ? in the title bar
# help: false   no help on this dashboard
```

`*` matches within one folder and `**` across folders. The side list follows `topics` in order,
a pattern's matches sorted by `order` then title; topics of one category are then brought
together where the category first appears. So two panels in one room, say the main doors and
backstage, list their own folder plus `shared/*`, and the text they have in common lives once in
a section or a shared topic.

Help opens at the topic the page names (`help:` on the page), else the first topic whose
`pages` lists the page, else the first topic.

Markdown is [CommonMark](https://commonmark.org) with tables and strikethrough. Raw HTML is
shown as text. A link to another topic's file (`[Power](power.md)`) switches topics; other links
open in a new tab. Images and other files next to the Markdown (`![Wall plate](plate.jpg)`) are
served from the dashboards folder, so they need to be a type panels may load (images, CSS,
fonts).

A picture in a paragraph of its own gets its text (`![Its switch is on the right](rack.jpg)`) as a
caption.

### Guides for manual steps

A script's [manual step](automations.md#manual-steps) can open any topic as its guide, whether or
not the dashboard lists it. Keep them in a folder of their own (`help/equipment/`) that the
dashboards' `topics` leave out, or they show in Help too. Two more front matter keys are for guides:

```markdown
---
title: Video rack
icon: video
tabs: true # each ## section is a tab
---

## Turn on

## Turn off
```

`help: equipment/video-rack#turn-off` opens at that tab: the heading in lower case, with hyphens.
Text before the first `##` shows on every tab.

A topic with a problem (unknown front matter key, missing include) is listed under _Dashboard
config_ and left out of help; unlike other problems, it doesn't hold dashboards at their last
good version.

## Theme classes for screens

Theme CSS can restyle all three screens: `.screen`, `.wall`, `.glass`, `.standby` (`.brand`,
`.logo`, `.name`, `.room`, `.time`, `.date`, `.status`, `.state`, `.link`, `.side`), `.boot`
(`.step` with `.doing`/`.done`/`.failed`, `.btn.open`), `.checklist` (`.cl-panel`, `.cl-step` with `.manual`), `.guide` (`.guide-panel`), `.lockscreen` (`.lockmark`, `.live`, `.emergency`, `.pin`, `.dots`, `.key`),
`.light-w` (`.lit`, `.bulb`, `.levels`) and `.preset`. Help is `.help-btn` (in the title bar),
`.help`, `.help-panel`, `.help-side`, `.help-title`, `.help-topics`, `.help-category`,
`.help-body` and `.help-close`. The dashboard root gets `is-standby` and
`is-locked` while they show.

## The visual editor

_Admin › Dashboards › Edit_ opens a dashboard in the editor: the real dashboard, with live
state, in a phone, tablet or desktop frame. Click a widget to select it, drag it to move it,
drag its corner to resize it; the property sheet on the right has every key it accepts. Drag
a widget onto a group to put it in the group, or out of one onto the page. The left side has
the outline (pages, standby and lock screens, the widgets on each), the widgets and templates
to add (click to add, or drag onto the canvas), the dashboard's settings and its theme.
Widgets placed over each other at the size shown are outlined in red.

**Drafts.** Changes go to a draft (`.drafts/<dashboard>.json` in the dashboards folder) that
panels never see, saved as you go. **Publish** writes the files. Publishing:

- stops if a file changed on disk since the draft first changed it, and asks before
  replacing that change;
- writes each file, reads it back, and refuses if it doesn't say what the draft does;
- checks the whole folder with the draft on top and refuses if that adds an error;
- keeps the files it replaces in `.history/<time>/`. _Dashboards › History › Roll back_ puts
  them back, and the rollback is kept the same way. The last 50 are kept.

Add `.drafts/` and `.history/` to `.gitignore` if the folder is in git.

**The editor owns the files it saves.** It writes a file from its contents in one fixed
style: keys in a set order (notes first, child widgets last), short lists and maps on one
line, blank lines between sections and pages. Hand edits to a file the editor saved are fine;
the next publish puts them back in that style. Specifically:

- **Comments become notes.** The first time the editor saves a hand-written file, each
  comment moves into `notes:` on the nearest dashboard, page, widget, standby or lock screen
  (a comment about one key keeps the key's name: `subtitle — Warn when…`). The publish
  dialog says how many, and lists any it couldn't place, which are dropped.
- **Anchors, aliases and `<<` merge keys** are written out in full.
- **`!include` stays an include.** A page or widget from a shared file is marked _shared_.
  Changing it asks whether to change it for this dashboard only (the include is replaced by
  a copy) or everywhere (the shared file is edited, and the publish dialog lists the other
  dashboards it changes). _Make shared…_ moves a widget or page into `shared/<name>.yaml`
  and includes it where it was; _Add › Shared pieces_ includes one.
- **Templates** are added from _Add › Templates_; the property sheet shows their parameters,
  and any other key you set overrides the template's. _Edit_ next to a template changes the
  template itself (its description, parameters and widget) for every widget that uses it.
  _Save as template…_ turns the selected widget into `templates/<name>.yaml` and leaves a use
  of it in its place.

```yaml
notes: Why this widget is set up this way. Panels never show notes.
```

`notes:` is accepted on dashboards, pages, widgets, the standby and lock screens, themes and
templates.

**Keeping a file hand-written.** `editor: false` at the top of a file (a dashboard, theme,
template, or a shared page or widget) makes the editor show it read-only and never write it,
for files you'd rather format yourself or keep tidy in git:

```yaml
editor: false
title: Main Room
```

The editor leaves `help/`, `automations/`, `scripts/`, `scenes/` and `checklists/` alone.
