# Enlighten: requirements and architecture

Dec 17, 2026 · @Charles V Garwood

## Overview and goals

Enlighten is a locally hosted control system that lets untrained volunteers run a room’s sound, lighting, video and screens from simple touch panels, without touching the dLive surface, the Onyx desk or the ATEM. It combines Bitfocus Companion’s broad device control, Home Assistant’s entity and automation model, and Q-SYS-style end-user panels. Phase 1 targets a single auditorium. The project will be open source under the Apache 2.0 license.

**Goals**

- Volunteers can run a service from an iPad: mic mutes and levels, music playback, lighting looks, screen sources and slides.
- An admin with some technical knowledge builds and assigns dashboards in the UI, with no code.
- Every panel shows live state from the equipment, not just the last button pressed.
- Automations handle power sequencing, schedules and room presets.
- Enlighten keeps working when the internet drops. The building is usually online, but no core function depends on it.

**Design principles**

- **Local control first.** Use a device’s local API instead of its cloud API wherever one exists. Cloud-only features such as Spotify show as unavailable when the internet is down; everything else keeps running.
- **Abstract the gear.** Panels bind to named entities (“Pastor mic, level”), not device addresses (“dLive input 3 fader”). Swapping a device means re-pointing an entity, not rebuilding panels.
- **State is the source of truth.** Every driver pushes state into one store. Panels, automations and integrations all read the same live values.
- **Safe by default.** Panels are limited to what their role allows, faders have ceilings, and panels can be locked during a service.
- **Several rooms, one server.** One server can run a whole building. Rooms (and zones inside them) organise devices, entities, dashboards and panels, like Home Assistant’s areas; they are for finding things, not walls, so one room’s panels and scripts can work another room’s equipment, within the usual permissions and the service lock.

## Scope and deployment

One server runs one room or several; phase 1 is one main room. A building’s other rooms, such as a children’s or youth room, are added to the same server as rooms. A single-room install needs no rooms set up at all.

**Deployment model**

- One server per building (or per part of it), with its own devices, dashboards, users and automations. Admin › Rooms lists the rooms and their zones; a device is put in a room or zone, its entities follow it, and an entity can be put somewhere else.
- A building overview shows each room’s device health, what is on, running scripts, checklist progress, locked panels and quick actions, and leads into each room.
- Entity IDs are namespaced (`site/room/device/entity`). The `room` part names the server, not one of its rooms, so moving a device between rooms never changes an id. A second server could still be linked later without a data migration.
- No redundancy or failover is required.

**Host hardware**

| Host | Fit |
| --- | --- |
| Mini PC (N100-class or better) | Recommended. Comfortable headroom for Companion modules and a co-hosted Home Assistant. |
| Server VM | Fine wherever the building already has a hypervisor on the AV network. |
| Raspberry Pi 5 (8 GB, SSD) | Adequate for phase 1. Each Companion module runs as its own process in phase 2, so memory is the limit to watch. |

The server ships as a Docker image and a standalone installer. It needs a fixed IP on the AV network and reachability to every device it controls.

**Out of scope for phase 1:** linking several servers, remote access from outside the building, Dante, mixer routing and EQ, and alerting.

## Users, panels and safeguards

Wall panels are adopted devices that never log in; people log in only from phones and laptops.

**Roles**

| Role | Signs in from | Can do |
| --- | --- | --- |
| Panel (adopted device) | Wall iPad or Android kiosk, no login | Use the dashboards assigned to that device |
| Technician | Phone, laptop, desktop | Open any panel their account is granted, including ones assigned to wall devices; override a panel lock with permission |
| Admin | Laptop, desktop | Everything: devices, entities, dashboards, users, automations, backup and restore |

**Device adoption**

1. A new tablet opens the server URL and shows a pairing code.
2. An admin approves the code in the admin UI, names the device (“Booth left”, “Stage right wall”) and assigns its dashboards.
3. The device stores a long-lived token. Admins can revoke or reassign it at any time.

Kiosk lockdown uses Guided Access on iPad and a kiosk browser (for example Fully Kiosk Browser) on Android. The UI installs as a PWA.

**Safeguards**

- **Panel lock.** Each panel locks by a variable (or another entity) being in a chosen state, or never, so stage panels cannot override the booth while the booth’s own panel stays open. The variable can be set by hand, by schedule or by automation. A PIN opens one panel for a while without changing the variable; people who sign in are never locked.
- **Fader ceilings.** Each level control has a maximum (and optional minimum) set by the admin.
- **Confirmations.** Scene recalls and other disruptive actions can require a confirm tap.
- **Reset room.** A “service defaults” action returns mutes, levels, sources and looks to a known state.
- **Audit trail.** Every command records who or what sent it: a panel, a user or an automation.

## Architecture

A single Node.js/TypeScript server holds one live state store; drivers write equipment state into it and every client reads from it over WebSocket.

*Diagram: Every panel and automation reads one live state store (architecture · clients, server, drivers)*

Clients never talk to equipment directly: every command passes through the server, and every driver reports state back into the one store. Dashed parts arrive in phase 2.

**Entity and capability model**

- A **device** is one piece of equipment with its connection settings (the dLive MixRack, the ATEM).
- A **driver** knows how to talk to one kind of device and exposes its **entities**.
- An **entity** is one controllable thing with typed **capabilities**: `level`, `mute`, `power`, `source-select`, `transport`, `trigger`, `now-playing`, `status`.
- An admin can give an entity a friendly name, so panels show “Pastor mic” instead of “Input 3”. **Rooms** and **zones** inside them group devices and entities: an entity is in its device’s room unless it is given its own. Automations can act on a whole room (“turn off everything with power in the kids’ room”).
- A **scene** captures target states across many entities (“Sunday service”, “All off”) and can be recalled from a panel or an automation.

**State sync**

- Clients subscribe to the entities on their dashboards and receive changes as they happen.
- Commands go client → server → driver. The panel updates when the device confirms the change, with a short pending state if it has not confirmed yet.
- Each entity also reports connection health, so panels can grey out controls when a device is offline.

**Drivers**

- Native drivers are TypeScript packages with a manifest: config fields, entities, actions and state.
- The driver interface deliberately mirrors Companion’s model (config fields, actions, feedbacks, variables), so the phase 2 Companion module host is a thin adapter.
- A **generic device** driver lets an admin define simple TCP, UDP, HTTP, OSC or MIDI commands in the UI for gear with no driver.
- A **Home Assistant bridge** imports HA entities (lights, climate, switches, plugs) over HA’s WebSocket API. It connects by URL and access token, so HA can run on the same host or on a separate one.

**Discovery**

- A driver’s manifest says how its device announces itself (mDNS or SSDP). One central listener matches announcements against every driver’s rules, much like Home Assistant, and offers what it finds to an admin. It never scans addresses, and never adds or changes a device by itself.
- A known device that can’t be reached and is seen at another address gets a one-click update.
- Protocols of single makers (Shure, dLive) can be added as further listeners.

**Storage, backup and export**

- Configuration lives in SQLite and is edited through the UI.
- An admin can export the whole configuration as one JSON file and import it into another instance, similar to Companion’s export. That supports backups, cloning a room setup and sharing templates between churches.
- Secrets (API keys, passwords) are stored separately and are left out of exports unless the admin opts in.

**Stack**

| Layer | Choice |
| --- | --- |
| Server | Node.js + TypeScript, Fastify, WebSocket |
| Storage | SQLite via Drizzle or Kysely |
| Admin UI | Vue 3 + Vite, Tailwind, Reka UI / shadcn-vue (headless, not Material) |
| Operator panels | Vue 3, custom touch components (faders, toggles, pickers), per-dashboard themes |
| Packaging | Docker image plus a standalone installer |

## Device support

Every device below has a usable network protocol, and most report state back. What has been verified on real hardware is in each driver’s README.

| Device | Protocol | Phase 1 capabilities | Feedback | Phase |
| --- | --- | --- | --- | --- |
| Allen & Heath dLive | A&H MIDI over TCP to the MixRack | Input fader level, input mute, DCA level, DCA mute, scene recall | To verify: what the MixRack sends unprompted vs. what must be queried | 1 |
| Blackmagic ATEM | `atem-connection` (npm) | Program/preview source, cut/auto, keyer on/off, macros | Full live state | 1 |
| ProPresenter 7 (one or more machines) | Official REST API with streaming status | Next/previous slide, trigger presentation or cue, clear layers, looks, timers | Current slide, layers, timers | 1 |
| Blackmagic Videohub | Text protocol, TCP port 9990 | Route input to output, labels | Full routing table, pushed on change | 1 |
| Roku TVs | ECP (HTTP, port 8060) | Power, input, app launch, keypress | Polled: power, active app | 1 |
| Onyx | Telnet remote | Cuelist go, release, pause; playback level | To verify: active cuelist status | 1 |
| Music | Spotify Web API and/or Music Assistant (WebSocket API) | Play, pause, next, playlist select, volume | Now playing, position, state | 1 |
| Mac and Windows computers | Workstation agent (see [Workstation agent](#workstation-agent)) | Power, apps, windows, screens, sound, messages, preset commands and input | Running apps, locked, idle time, signed-in user, sound, health | 1 |
| Bitfocus Companion | Companion HTTP API (button press) | Press existing Companion buttons during migration | None | 1 (bridge) |
| Home Assistant | HA WebSocket API | Lights, switches, smart plugs, climate | Full live state | 1 |
| Wake-on-LAN | Magic packet | Wake PCs (lighting PC, ProPresenter machines) | None (pair with a ping check) | 1 |
| Companion modules | Module host (`@companion-module/base` IPC) | Long-tail device support | Variables, boolean feedbacks | 2 |
| sACN / Art-Net output | E1.31 / Art-Net | Simple stored lighting looks for rooms without a console | Not applicable | 2 |
| dLive routing and EQ | A&H MIDI over TCP | Patching, EQ, dynamics | To verify | 2 |
| Dante | No official open API; community reverse-engineered tools | Subscription routing | Limited | 3 |

**Notes on typical setups**

- **Music.** Spotify’s Web API controls Spotify on whichever computer or speaker is playing; it needs internet and a Premium account. Music Assistant plays Spotify, other services and local files, and is controlled over the local network. Either can be used, or both. When the internet is down, panels show Spotify as unavailable and local files keep playing.
- **Several ProPresenter machines.** One might run the side screens (slides, lower thirds) and another an LED wall backdrop. Each is its own device, so a panel can target any of them, and a power-on sequence can wake them all.
- **Onyx DMX output.** Where the Onyx PC stays on but the interface that outputs DMX (an NX-Wing, for example) does not, a smart plug (through Home Assistant) lets the power-on sequence bring it up.
- **Companion migration.** A room may already use Companion for TVs, ProPresenter graphics, ATEM inputs, keyers and lighting. Native drivers cover all of these in phase 1. The Companion button bridge keeps anything not yet migrated working.
- **Stream Deck.** A Companion module for this system (phase 2) exposes its entities as Companion actions, feedbacks and variables, which gives Stream Deck support through Companion.

## Workstation agent

A small app on each production computer (Mac or Windows) lets Enlighten see and control it. A `workstation` driver on the server connects to it, one device per computer.

**First version**

| Area | What it does |
| --- | --- |
| Power | Wake (Wake-on-LAN, built into the driver), sleep, restart, shut down. Macs should sleep rather than shut down, because Wake-on-LAN generally can’t start a Mac that is off. One `power` entity, which stays available while the computer is off |
| Session | Lock; report locked, idle time and who is signed in |
| Apps | Launch, quit and relaunch named apps; report running or not responding, so an automation can react when one closes |
| Windows | Bring an app to the front, minimize or maximize it, move it to a chosen screen |
| Screens | Sleep the displays now, even when an app keeps them awake; keep them awake while the room is on |
| Commands | PowerShell, shell and AppleScript, with output and exit code |
| Input | Keys, text, mouse move, click and scroll |
| Messages | Show a note on the computer’s screen |
| Sound | Volume, mute and output device |
| Health | Disk space, CPU, memory, uptime, pending restart |

**Rules**

- **Never lose someone’s work.** Before a sleep, restart or shutdown, the computer shows a prompt with “Keep this PC on”. If nobody answers, a setting decides whether it stays on (to begin with) or goes ahead: one for all computers, which each computer can override. The panel says what happened. Apps are asked to close normally; one that won’t is reported, not forced.
- **Commands and input are preset by an admin.** What to run, type or click is written on the server, in an automation, a script or a dashboard button. A panel can only set off what is written there; it can’t send its own text, keys or coordinates.
- **The server enforces that**, not the panel. Panels can otherwise send any valid command with any parameters, so for commands and input the server accepts one from a panel or technician only if the same entity, action and parameters are in a published dashboard they may open. Anything else is refused and logged. Values a panel supplies, such as script inputs, are never inserted into a command.
- **No passwords in dashboard buttons.** A dashboard is sent to the panel, so a command that needs a secret goes in a script.
- **People sign in themselves.** No automatic login and no unlocking: getting past a lock would take a forced restart or a component in the Windows sign-in path.
- **Sleeping displays affects every output**, including projectors and LED walls, so sequences do it only once the room is off.

**How it is built**

- An Electron app, so nothing else needs installing. It runs in the signed-in user’s session, not as a service: apps, windows, AppleScript and input all need that session. Nothing works while nobody is signed in, except waking the computer.
- The agent’s core is plain Node with no Electron imports, so it could move into a service later. Input sits behind a small interface so the library can be swapped.
- The agent listens and the driver connects, over an encrypted connection, after pairing with a code.
- Releases need code signing: Windows can block unsigned programs and native modules, and macOS permissions (Accessibility, Automation) are more reliable for a signed app.

**Build order**

1. A throwaway test app on Windows and a Mac: input, window focus, display sleep, lock detection and macOS permissions.
2. Pairing, power with the prompt, session and apps.
3. The server’s check on preset commands, then commands and input.
4. Windows, screens, messages, sound and health.

**Later:** display checks (a missing output or wrong resolution), file drop, screenshots on request, global hotkeys.

**Not included:** MIDI connections between computers. They stay direct and don’t pass through Enlighten; the agent can launch a tool that manages them like any other app.

## Dashboards and UI

Admins build dashboards in a grid editor by placing widgets and binding each one to an entity; operators see only the finished panel.

**Widgets (phase 1)**

| Widget | Binds to | Notes |
| --- | --- | --- |
| Fader | `level` | Vertical or horizontal; admin-set ceiling and floor; optional meter later |
| Mute / toggle | `mute`, `power` | Large touch target, colour shows live state |
| Button | `trigger`, scene, automation | Optional confirm tap |
| Source picker | `source-select` | ATEM program, Videohub route, TV input |
| Now playing | `now-playing`, `transport` | Track, artist, play/pause/next, playlist select |
| Slide control | ProPresenter | Next, previous, clear, current slide |
| Lighting looks | Onyx cuelists, HA lights | Row of look buttons with the active one lit |
| Status | `status`, device health | Device online/offline, lock state, sequence progress |
| Label / group | None | Headings, separators, instructions for volunteers |

**Builder**

- Grid layout that adapts to tablet, phone and desktop sizes, with a preview of each.
- Per-dashboard themes (colours, size of touch targets, light or dark) with no Material styling.
- Dashboards are assigned to adopted devices and granted to technician accounts.
- Lock rules are set per control: which controls go read-only when the panel is locked.

**Operator experience**

- Every control shows live state and a clear disabled look when locked or when its device is offline.
- No hidden menus, long-presses or gestures needed for routine tasks.
- A visible lock indicator, so volunteers know why a control is not responding.

**Example volunteer panel: dLive inputs**

| Channel | Source | Panel controls |
| --- | --- | --- |
| VIP1 | Wireless handheld mic | Fader, mute |
| VIP2 | Wireless handheld mic | Fader, mute |
| Headset | Headset mic | Fader, mute |
| Video playback | ProPresenter computer | Fader, mute |
| Music | Spotify or Music Assistant | Fader, mute, paired with the now-playing widget |

Each fader gets a ceiling set by the admin.

## Automation

Automations are ordered step sequences with triggers and conditions, built in a form-based editor rather than a node graph.

**Building blocks**

- **Triggers:** schedule (time, day of week), panel button, entity state change, server startup, device connected or disconnected.
- **Conditions:** entity state (including the variables that lock panels), time window.
- **Steps:** set an entity, recall a scene, press a Companion button, wait a fixed time, wait until a state is true (with a timeout), set a variable (such as one that locks panels), run another automation.
- **Failure handling:** each wait-until step chooses what happens on timeout: continue, retry or abort. Aborts show on the status widget and in the log. Each device stores a default start-up wait and timeout, which sequences use unless a step overrides them.
- **Run modes:** an automation cannot start twice at once unless the admin allows it. A running sequence can be cancelled from a panel.

**Example: Sunday power-on**

Trigger: Sunday at 7:00, or the “Room on” button.

1. Wake the Onyx PC and the ProPresenter machines (Wake-on-LAN); wait until they all answer, using each device’s timeout.
2. Turn on the NX-Wing smart plug; wait its start-up time (a few seconds).
3. Power on the Roku TVs; wait until each reports on, timeout 60 s, then continue.
4. Recall the dLive “Service default” scene.
5. Set the ATEM program to the ProPresenter input; set Videohub routes to defaults.
6. Fire the Onyx “Walk-in” cuelist.
7. Start the walk-in playlist at a set volume.

A matching “Room off” runs in reverse with longer delays before amplifier and DMX power-down. Each computer asks whoever is using it before it sleeps or shuts down, and one that is kept on doesn’t hold up the rest. Every wait and timeout is configurable per device and per step, because a PC or Mac that decides to install updates can take minutes, while the NX-Wing is up in seconds. A step that times out follows its failure rule instead of stalling the whole sequence.

**Panel lock example:** at 9:55 on Sundays, turn on the variable the stage panels lock by; at 11:30, turn it off.

## Roadmap

Phase 1 ships what one main room’s panels need: the volunteer controls used alongside the desks on Sundays, and everything needed to run a small event or group meeting from panels alone. Phases 2 and 3 add other rooms, more equipment and building-wide features. No dates are set yet.

*Diagram: Phase 1 delivers small events run from panels in one main room (roadmap · 3 phases, 2 gates)*

Each phase starts once the gate before it is met: phase 2 waits for a small event or group meeting run from panels alone, with no one at the sound desk, lighting desk or switcher, phase 3 for a second room run from the same server.

**Later milestones (not yet assigned to a phase)**

*Guest media upload by QR code or URL.* An admin or technician opens an upload session for an event; a panel or screen shows a QR code and short URL, and anyone on the building network can send photos or videos to be shown on screens.

- **Sessions.** Each session has a short-lived token, an expiry, a size limit and allowed file types. Closing the session kills the link.
- **Review queue.** Uploads land in a queue, not on screen. A technician approves, rejects or reorders them from a panel; an admin can allow auto-approve for trusted sessions.
- **Targets.**
  - *Workstation agent (Windows or Mac):* the agent grows a media role and writes approved files into a folder on the presentation machine. For ProPresenter this is a hot folder, which imports anything dropped into it straight into the media bin.
  - *ATEM media pool:* `atem-connection` can upload stills and clips (`uploadStill`, `uploadClip`). The server converts and scales files to the switcher’s video format first (ffmpeg); clips are limited by the pool’s frame memory, so stills are the realistic default.
- **Processing.** The server checks file type, strips metadata, makes thumbnails for the review queue and transcodes to what the target accepts.
- **Networking.** The server serves the upload page like any other page. How guests reach it (guest versus production Wi-Fi) is a deployment matter for the building, not something the server handles at first.

*Live video on kiosks.* Some panels benefit from seeing a feed (the program output on a booth tablet, the stage camera at the door), even delayed or at a low frame rate.

- **Sources.** Any camera or capture device the server’s operating system recognises: a webcam, an HDMI or SDI capture card that presents itself as a standard (UVC) device, or a switcher’s USB output, through DirectShow, AVFoundation or Video4Linux2. The admin picks it from a list of detected devices (the `video-capture` driver), so a room can add a capture card later without other changes. A test pattern needs no hardware. NDI (ProPresenter outputs, NDI cameras) and Blackmagic DeckLink cards, which need their own drivers and SDKs, are later kinds of source behind the same interface.
- **Pipeline.** The server runs the system’s ffmpeg (never bundled; `ENLIGHTEN_FFMPEG` or the PATH), one process per source shared by every panel watching it: scaled once, low resolution, low bitrate H.264 with a keyframe every second, plus JPEG stills. The driver only describes how to open the source; ffmpeg runs in its own process, so a failing one can’t take the server down, and is restarted with backoff while anyone watches. Hardware encoders (Quick Sync, NVENC, VideoToolbox, VA-API) are optional, with libx264 as the fallback.
- **Delivery.** Fragmented MP4 over a WebSocket of its own per picture, into the browser’s Media Source (ManagedMediaSource on iPad and iPhone), about a second behind; late joiners get the cached init segment and start at a keyframe, and slow ones skip ahead rather than queue. JPEG stills over the same socket are the fallback for very low frame rates and browsers without Media Source, and a snapshot endpoint serves the latest still. WebRTC was set aside: lower delay, but far more moving parts for a picture that is allowed to lag.
- **Budget.** The admin sets resolution, frame rate, bitrate and a cap on concurrent viewers per source, and the server caps encodes and viewers overall, so kiosks cannot saturate the AV network. The stream stops shortly after the last panel stops watching, and panels let go of it while their screen is off.
- **Widget.** A video widget binds to a source, with a clear “Delayed” label, a stale indicator when frames stop, “viewer limit reached”, the reason when the source is down, and tap for full screen.

## Risks and open questions

The largest technical unknowns are dLive feedback, Onyx feedback and Dante; each has a fallback that keeps phase 1 on track.

| Risk | Impact | Mitigation |
| --- | --- | --- |
| dLive sends little state unprompted | Faders on panels drift from the desk | Query on connect and poll the bound channels; test against a real MixRack early |
| Onyx Telnet gives limited status | Look buttons cannot show which look is live | Track the last look sent; check what the current Onyx release reports for active cuelists |
| Companion module API changes between versions | Module host breaks on upgrade | Pin a supported API version; test a fixed set of modules |
| Dante has no official open control API | Routing feature may be fragile | Keep Dante in phase 3; evaluate community tools before committing |
| The workstation agent can run commands on production computers | Someone on the network takes over a computer | Pairing and encryption; commands and input preset by an admin and checked by the server |
| Windows or macOS blocks the agent’s input library | No keyboard or mouse control | Test it before building on it; sign releases; keep the library replaceable |
| Spotify needs internet | Music fails when the connection drops | Show Spotify as unavailable; keep a playlist of local files in Music Assistant as fallback |
| Pi 5 runs out of memory with many Companion modules | Slow or unstable server | Recommend a mini PC for rooms using the module host |
| Guest uploads expose the server or put unwanted content on screen | Security hole or an embarrassing moment mid-service | Expiring session tokens; the upload page exposes nothing else; nothing reaches a screen without approval |
| NDI needs the proprietary NDI SDK | Licence conflict with an Apache 2.0 project; harder packaging | Keep NDI support an optional plug-in the admin installs; offer capture-card input as the open path |
| Video encoding load on small hosts | Server slows down while a feed is open | One encode per source, low resolution, stop when unwatched; recommend a mini PC (hardware encode) for video |

**Open questions**

- [x] Project name: Enlighten.
- [x] License: Apache 2.0.
- [x] First panel inputs: VIP1, VIP2, Headset, Video playback, Music.
- [x] ProPresenter: a room can have several machines, each its own device.
- [x] Onyx: each look is a cuelist.
- [x] Home Assistant: same host or separate; the bridge supports both.
- [x] Start-up times: configurable per device and per step.
- [x] Media upload networking: handled by the building's network setup, not the server, at first.
- [x] Media upload into ProPresenter: hot folders import dropped files into the media bin automatically.
- [x] Workstation commands and input: preset by an admin on the server; panels only set them off.
- [ ] Workstation agent: do window focus, display sleep and input work on macOS as they do on Windows?
- [x] Live video: rooms differ in what their switcher can output, so the server takes any camera or capture device. A switcher without USB video needs a capture card.
