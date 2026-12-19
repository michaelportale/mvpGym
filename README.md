# mvpGym

mvpGym is an iPhone-first strength-training app that you host yourself, with an API and an MCP
server so AI agents can read your training and help plan it, under scopes you choose.

<!-- Screenshots: add 2-3 simulator captures to docs/screenshots/ and list them here. -->
| Today        | Logging a session | Progress     |
| ------------ | ----------------- | ------------ |
| _screenshot_ | _screenshot_      | _screenshot_ |

## Why I built it

I kept paying for more fitness subscriptions, and none of them did what I wanted. None of them
connected to an AI assistant, and none let me change how the app counts, plans or shows my
training. So I built my own: the data lives on my server, the app works the way I train, and an
MCP server with scoped agent tokens lets an assistant like Claude read my history and propose
changes without ever getting more access than I grant.

## Features

- **Offline logging.** Every set is saved on the phone first and synced later; the gym's reception never matters.
- **Routines and progressions.** Plans with linear, double, Triple, Greyskull and pyramid progressions, and a preview of the next session.
- **Machine-aware loads.** Gyms and machines record what a number means (per side, per hand, stack setting, total), so loads compare correctly.
- **Progress.** Estimated 1RM, all-time bests, strength-balance ratios and checks that flag an implausible entry.
- **Body and nutrition.** Weigh-ins, measurements, goals and daily nutrition.
- **Integrations.** Apple Health, and a read-only WHOOP connection for the owner only.
- **Import.** CSV exports from Strong, Hevy, FitNotes and Gravl, or a generic CSV, plus markdown training notes.
- **Friends.** Share a precomputed card (main lifts, recent bests, streak) and never your rows.
- **Agents.** Named tokens with scopes such as `training:read` or `routines:write`, every agent write attributed and undoable, and an MCP server over the same API.

## Architecture

- `core/`: pure TypeScript domain logic (units, e1RM, planning, plausibility, the offline sync engine), shared by the app and the server.
- `server/`: one Node 24 process on `node:http` and `node:sqlite`; every write is one validated mutation, published as an OpenAPI contract.
- `app/` is the Expo iPhone app and `mcp/` is a stdio MCP server; both go through the same HTTP API.

The full design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start

Needs Node 24 (see `.nvmrc`). This runs a server on a throwaway database with a made-up account
and two made-up workouts.

```sh
npm install
export DATABASE_PATH="$TMPDIR/mvpgym-demo/app.db"
mkdir -p "$(dirname "$DATABASE_PATH")"

# A demo account (the password is read from stdin and must be at least 15 characters)
printf '%s\n' 'synthetic-demo-password' | node server/src/provision.ts alice "Alice" kg

# Start the server (leave it running; use a second terminal for the rest)
HOST=127.0.0.1 PORT=3100 npm start -w server
```

In a second terminal, import some synthetic history and make an agent token:

```sh
cat > /tmp/mvpgym-sample.csv <<'CSV'
Date,Workout Name,Exercise,Weight,Unit,Reps
2030-01-06 09:00,Push,Barbell Bench Press - Medium Grip,60,kg,8
2030-01-06 09:00,Push,Barbell Bench Press - Medium Grip,60,kg,7
2030-01-08 09:00,Legs,Barbell Squat,80,kg,5
CSV
printf '%s\n' 'synthetic-demo-password' |
  node scripts/import-history.ts http://127.0.0.1:3100 alice generic /tmp/mvpgym-sample.csv --write

SESSION=$(curl -s http://127.0.0.1:3100/v1/auth/login -H 'content-type: application/json' \
  -d '{"login":"alice","password":"synthetic-demo-password","device":"Laptop"}' |
  node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -s http://127.0.0.1:3100/v1/tokens -H "authorization: Bearer $SESSION" \
  -H 'content-type: application/json' -d '{"name":"Claude","scopes":["training:read"]}'
```

The last command prints a `gnt_...` token once. Give it to any MCP client:

```json
{
  "mcpServers": {
    "mvpgym": {
      "command": "node",
      "args": ["/path/to/mvpGym/mcp/src/main.ts"],
      "env": { "MVPGYM_URL": "http://127.0.0.1:3100", "MVPGYM_TOKEN": "gnt_..." }
    }
  }
}
```

Then ask your assistant to list your workouts. To build the iPhone app, see `app/`
(`cd app && npm install && npm run check`).

## Commands

| Task                                        | Command                                                          |
| ------------------------------------------- | ---------------------------------------------------------------- |
| Install                                     | `npm install`                                                    |
| Everything CI runs (typecheck, lint, tests) | `npm run check`                                                  |
| Tests                                       | `npm test`                                                       |
| Typecheck                                   | `npm run typecheck`                                              |
| Lint                                        | `npm run lint`                                                   |
| Format (writes files)                       | `npm run format`                                                 |
| Start the server                            | `npm start -w server` (env: `HOST`, `PORT`, `DATABASE_PATH`)     |
| Fetch the exercise stills (network, ~80 MB) | `npm run stills` (env: `DATABASE_PATH` or `EXERCISE_STILLS_DIR`) |

Running a real server (private access over Tailscale, accounts and invites, the HTTP API,
passkeys and the backup restore drill) is in [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Names

The iOS bundle ID is `io.github.michaelportale.opengym`, and AGENTS.md mentions `openGym`, because mvpGym took over the TestFlight listing of openGym, my earlier and now retired project; this code shares nothing else with it.

## License

[MIT](LICENSE). The exercise catalogue comes from `yuhonas/free-exercise-db` under the Unlicense.
See [NOTICE.md](NOTICE.md) for its source and pinned revision.
