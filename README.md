# Enlighten

Enlighten is a locally hosted control system for a room's sound, lighting, video and screens.
Volunteers run a service from simple touch panels; an admin configures devices and dashboards
from a browser. See [PLAN.md](PLAN.md) for goals, architecture and roadmap.

Licensed under the [Apache License 2.0](LICENSE).

> Status: early development. There is a server, six drivers (simulator, Blackmagic Videohub,
> Blackmagic ATEM, ProPresenter, Allen & Heath dLive, Home Assistant), one fixed operator panel, sign-in with admin and technician roles, wall-panel
> adoption, and admin pages for devices, rooms, entities (friendly names), variables,
> panels and users, with a building overview of every room.
> Dashboards come next.

## Requirements

- Node.js 24 LTS. The server and drivers run as TypeScript directly, with no build step.
- pnpm 11: `corepack enable` picks up the version pinned in `package.json`.
- A C++ toolchain only if `better-sqlite3` has no prebuilt binary for your platform.

## Development

```sh
pnpm install
pnpm dev
```

`pnpm dev` starts the server on http://localhost:3000 (restarting on changes) with simulated
devices, and the web app on http://localhost:5173 (hot reload, proxying `/api` and `/ws` to the
server). Open http://localhost:5173.

The first time, Enlighten asks you to create an admin account. The account is kept in
`packages/server/data/`, so this happens once. On an empty server (`pnpm start` or Docker, without
the simulated devices) setup then goes on to name the site and its first room, add devices and make
a first dashboard.

The simulated devices answer commands after a short delay, so you can see the panel's pending
state. "Simulator" has six mixer channels with meters, a four-source switcher, a projector and a
countdown. The others each stand in for a real device with the same entities as its driver, so
dashboards built against them work on the real hardware:

- "dLive (sim)", "ONYX (sim)", "ATEM (sim)", "Videohub (sim)"
- "ProPresenter Screens (sim)" and "ProPresenter LED (sim)"
- "Wireless (sim)": wireless mic receivers (battery, RF, pack mute)
- "Music (sim)": the Music and Spotify players
- "Power (sim)": Home Assistant switches, lights, a temperature sensor and a projector
- "Kids power (sim)": the same as "Power (sim)", for the example's second room
- "Test Pattern (sim)": ffmpeg's test pattern as a live video source (needs ffmpeg; see
  [Live video](#live-video))

The demo puts them in two rooms, Main room and Kids room; see
**Admin › Rooms** and the building overview at http://localhost:5173/overview.

A device's profile, in its settings, picks what it simulates. The profiles are in
[drivers/simulator/src/profiles](drivers/simulator/src/profiles).

```sh
pnpm check       # everything below, as run before each commit
pnpm typecheck   # tsc / vue-tsc in every package
pnpm lint        # ESLint
pnpm format      # Prettier (format:check to only check)
pnpm test        # Vitest: unit tests and a server + simulator integration test
pnpm build       # build the web app into apps/web/dist
```

The server serves the built web app too: `pnpm build`, then `pnpm --filter @enlighten/server start`
and open http://localhost:3000.

## Signing in and wall panels

- **People** sign in with a username and password. An **admin** configures everything; a
  **technician** runs panels. Admins manage accounts under **Users**.
- **Wall panels** (tablets, kiosks) never sign in. Open Enlighten on the tablet and choose
  **Pair this screen**: it shows a code. On a phone or laptop, an admin opens **Panels**, chooses
  **Adopt panel**, enters the code and names the panel. The tablet stays a panel until an admin
  removes it. A technician can sign in on a panel; signing out returns it to being the panel.
  A panel can have a home room, which picks its first dashboard.
- **Rooms.** One server can run several rooms. Under **Admin › Rooms** an admin adds rooms
  and each room's quick actions for the overview; **Admin › Devices** puts a
  device in a room, and **Admin › Entities** can put one entity somewhere else. A server
  with one room needs none of this.
- **First run.** Whoever opens a new server first creates its admin account, so do that right after
  starting it. If someone else got there first, `create-admin` below makes you one.
- **Locked out?** Reset a password (or create a new admin) on the server itself:

  ```sh
  pnpm --filter @enlighten/server admin reset-password <username>   # or create-admin <username>
  docker compose exec enlighten node packages/server/src/cli.ts reset-password <username>
  ```

Enlighten serves plain HTTP. On a shared network, put it behind an HTTPS reverse proxy (for
example Caddy) and set `ENLIGHTEN_TRUST_PROXY`, so that passwords and session cookies don't
cross the network in the clear. See [docs/protocol.md](docs/protocol.md#who-can-connect) for
what each role can do.

### Server settings

| Variable                    | Default                     | Purpose                                                                                                                                    |
| --------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `PORT`, `HOST`              | `3000`, `0.0.0.0`           | Where the server listens.                                                                                                                  |
| `ENLIGHTEN_DATA`            | `data`                      | Folder for everything the server keeps. The next three are in it unless set themselves.                                                    |
| `ENLIGHTEN_DB`              | `data/enlighten.db`         | SQLite file holding the device configuration.                                                                                              |
| `ENLIGHTEN_DASHBOARDS`      | `data/dashboards`           | Config folder: dashboards, automations, scripts, scenes, help. Demo mode uses `data/demo-dashboards`.                                      |
| `ENLIGHTEN_MODULES`         | `data/companion-modules`    | Installed [Companion modules](drivers/companion-module/README.md).                                                                         |
| `ENLIGHTEN_SITE_NAME`       | `My Site`                   | Site name, used when the database is created.                                                                                              |
| `ENLIGHTEN_ROOM_NAME`       | `Main Room`                 | Room name, used when the database is created.                                                                                              |
| `ENLIGHTEN_WEB_DIR`         | `apps/web/dist`             | Built web app to serve.                                                                                                                    |
| `ENLIGHTEN_DEMO`            | off (`--demo` also sets it) | `true` adds any missing simulated devices (one per simulator profile).                                                                     |
| `ENLIGHTEN_DISCOVERY`       | on                          | `false` to never look for devices on the network.                                                                                          |
| `ENLIGHTEN_TRUSTED_ORIGINS` | none                        | Comma-separated extra origins allowed to send changes, e.g. the proxy's `https://…` address if it differs from the `Host` the server sees. |
| `ENLIGHTEN_TRUST_PROXY`     | off                         | `true`, or the proxy's address, to trust `X-Forwarded-*` headers.                                                                          |
| `TZ`                        | the system's                | Time zone automations run in, e.g. `America/New_York`. A container is on UTC unless this is set.                                           |
| `LOG_LEVEL`                 | `info`                      | `trace`, `debug`, `info`, `warn` or `error`.                                                                                               |

The site and room names become part of every entity id, which never changes afterwards;
the names themselves can be changed with `PUT /api/settings`. First-run setup asks for both, so
the two variables only matter for filling them in beforehand. Here "room" names the server; the
rooms under Admin › Rooms are separate and can change freely. A database from before rooms
existed gets one room, named like this, holding its devices.

### Finding devices

**Admin › Devices** and the first-run setup list equipment that announces itself on the network: ATEM,
Videohub, Shelly, Roku, Home Assistant, Companion 5, ProPresenter, and devices of installed Companion
modules that say how to find theirs. Nothing is added until you choose **Add** and save. If a device you
set up can't be reached and turns up at another address, the page offers to use the new one.

The server sends a small multicast question every five minutes and never tries addresses. It can be
turned off on the Devices page, or for good with `ENLIGHTEN_DISCOVERY=false`.

If something isn't found, add it by address. The usual reasons: it is on another network or VLAN, the
server's firewall blocks Node.js, or the server runs in Docker without host networking.

### Live video

Panels can show a webcam or USB capture card plugged into the server (Admin › Devices › Video
capture), through **ffmpeg**, which Enlighten uses but doesn't include. Install it from your
system's packages (`sudo apt install ffmpeg`, `brew install ffmpeg`, or on Windows
`winget install ffmpeg` or a build from ffmpeg.org) so `ffmpeg` is on the PATH, or set
`ENLIGHTEN_FFMPEG` to its full path. Version 4.4 or newer. Without it, video devices say
"ffmpeg was not found" and nothing else is affected. The Docker image includes Debian's ffmpeg;
pass the capture devices into the container (see [docker-compose.yml](docker-compose.yml)).
Each source is encoded once however many panels watch it; `ENLIGHTEN_VIDEO_MAX_STREAMS`
(default 4) and `ENLIGHTEN_VIDEO_MAX_VIEWERS` (default 24) cap the work server-wide. See
[drivers/video-capture](drivers/video-capture/README.md).

### Windows note

The ATEM driver uses `atem-connection`, which loads a native font library. Windows Smart App
Control or other application-control policies may block that library; the ATEM device then
shows a connection error, and nothing else is affected. It loads normally on Linux and macOS
and in Docker.

## Docker

```sh
docker compose up --build
```

This builds one image with the server and the web app and serves both on
http://localhost:3000, keeping the database, dashboards and automations in the
`enlighten-data` volume. Set `TZ` in the compose file to the room's time zone, and set
`ENLIGHTEN_DEMO` to `true` there to try it with simulated devices. The port is bound to
`127.0.0.1` until you choose otherwise; see the comments in
[docker-compose.yml](docker-compose.yml).

## Repository layout

| Path                       | Contents                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/core`            | Shared types: entities, capabilities, commands, the WS protocol                                                                                                                      |
| `packages/driver-kit`      | What drivers share: connecting, HTTP requests, error texts, and test helpers                                                                                                         |
| `packages/server`          | Fastify server: state store, command routing, driver processes                                                                                                                       |
| `drivers/simulator`        | Fake devices for development, mirroring the real drivers' entities                                                                                                                   |
| `drivers/videohub`         | Blackmagic Videohub routers (TCP 9990) ([hardware tests](drivers/videohub/TESTING.md))                                                                                               |
| `drivers/atem`             | Blackmagic ATEM switchers (via `atem-connection`) ([entities](drivers/atem/README.md), [hardware tests](drivers/atem/TESTING.md))                                                    |
| `drivers/propresenter`     | ProPresenter 7 over its network API ([setup and entities](drivers/propresenter/README.md))                                                                                           |
| `drivers/dlive`            | Allen & Heath dLive over MIDI/TCP ([setup](drivers/dlive/README.md), [hardware tests](drivers/dlive/TESTING.md))                                                                     |
| `drivers/homeassistant`    | Home Assistant over its WebSocket API ([setup and entities](drivers/homeassistant/README.md))                                                                                        |
| `drivers/roku`             | Roku TVs and players over ECP (HTTP 8060) ([setup and entities](drivers/roku/README.md), [hardware tests](drivers/roku/TESTING.md))                                                  |
| `drivers/shure`            | Shure ULX-D, QLX-D, SLX-D and Axient Digital wireless receivers (TCP 2202) ([setup and entities](drivers/shure/README.md), [hardware tests](drivers/shure/TESTING.md))               |
| `drivers/shelly`           | Shelly relays, switches and plugs over the local network ([setup and entities](drivers/shelly/README.md), [hardware tests](drivers/shelly/TESTING.md))                               |
| `drivers/planning-center`  | Planning Center Services: the order of service, its notes and Services Live ([setup and entities](drivers/planning-center/README.md))                                                |
| `drivers/video-capture`    | Webcams and USB capture cards on the server, as live video for panels, through ffmpeg ([setup](drivers/video-capture/README.md), [hardware tests](drivers/video-capture/TESTING.md)) |
| `drivers/companion-module` | Runs Bitfocus Companion modules as drivers ([setup and limits](drivers/companion-module/README.md), [testing](drivers/companion-module/TESTING.md))                                  |
| `apps/web`                 | Browser UI: operator panel and admin pages (Vue 3, Tailwind)                                                                                                                         |
| `docs/`                    | [Driver interface](docs/driver-interface.md), [client protocol](docs/protocol.md), [dashboards](docs/dashboards.md), [automations](docs/automations.md)                              |

Each configured device runs its driver in a separate process, so a crashing or hung driver
takes only its own device offline. See [docs/driver-interface.md](docs/driver-interface.md)
to write one.
