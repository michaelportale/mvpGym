# gym-next

An iPhone-first strength-training app for a small circle of people (the owner, a partner,
friends), with a planned public API and MCP server that AI agents will use the same way the app
does.

That is the design, not the full current state. What exists today is `core/` (units, UUIDv7
ids, exercise model + 678-entry catalogue, workouts/sets, routines, e1RM, linear and double
progression, PRs, and friend-card projection) and a `server/` skeleton with `GET /health` over
SQLite. Still planned, per [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): validated mutations
and offline push/pull sync, auth and scoped tokens, the read/write MCP server, precomputed
friend cards on the server, and the Expo iPhone app.

Status: **P1 complete (`core/` domain logic); P2 (`server/`) next.** See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design.

## Requirements

- Node 24 (see `.nvmrc`)

## Commands

| Task                                        | Command                                                      |
| ------------------------------------------- | ------------------------------------------------------------ |
| Install                                     | `npm install`                                                |
| Everything CI runs (typecheck, lint, tests) | `npm run check`                                              |
| Tests                                       | `npm test`                                                   |
| Typecheck                                   | `npm run typecheck`                                          |
| Lint                                        | `npm run lint`                                               |
| Format (writes files)                       | `npm run format`                                             |
| Start the server                            | `npm start -w server` (env: `HOST`, `PORT`, `DATABASE_PATH`) |

## Private testing

For personal testing, bind the server to loopback on the host Mac and proxy it with
Tailscale Serve. Pick an unused local port and an unused tailnet HTTPS port. For example:

```sh
HOST=127.0.0.1 PORT=3100 DATABASE_PATH="$HOME/.gym-next/app.db" npm start -w server
# In a second terminal on the same Mac:
tailscale serve --bg --https=8443 http://127.0.0.1:3100
```

Open `/health` on the HTTPS URL printed by Serve from a device on your tailnet.

## Ownership

Copyright © 2026 Michael Portale. The application source is private and proprietary.
The exercise catalogue comes from `yuhonas/free-exercise-db` under the Unlicense.
See [NOTICE.md](NOTICE.md) for its source and pinned revision.
