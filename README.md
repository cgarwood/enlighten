# Enlighten

Enlighten is a locally hosted control system for a room's sound, lighting, video and screens.
Volunteers run a service from simple touch panels; an admin configures devices and dashboards
from a browser. See [PLAN.md](PLAN.md) for goals, architecture and roadmap.

Licensed under the [Apache License 2.0](LICENSE).

> Status: early development (Milestone 1, "walking skeleton").

## Requirements

- Node.js 24 LTS
- pnpm 11 (`corepack enable` picks up the version pinned in `package.json`)

## Development setup

```sh
pnpm install
pnpm test        # Vitest, all packages
pnpm lint        # ESLint
pnpm typecheck   # tsc / vue-tsc in every package
pnpm format      # Prettier
```

## Repository layout

| Path        | Contents                                                      |
| ----------- | ------------------------------------------------------------- |
| `packages/` | Shared libraries: `core` (types, protocol), `server`          |
| `drivers/`  | Device drivers, each run in its own process by the server     |
| `apps/web`  | Browser UI: operator panel and admin pages                    |
| `docs/`     | Design documents, including the driver interface and protocol |
