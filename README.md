# mvpGym

mvpGym is a private, iPhone-first strength-training app. The server stores training
rows in SQLite, authenticates people with password sessions or configured passkeys, and serves
the exercise catalogue, writes and offline sync over HTTP. The iPhone app is in `app/`, and
scoped agent tokens with an MCP server are in `mcp/`.
The iOS bundle ID is still `io.github.michaelportale.opengym` because the app took over that
TestFlight listing, and the keychain and the phone's data are tied to it.
See [the architecture and phase plan](docs/ARCHITECTURE.md).

## Requirements

- Node 24 (see `.nvmrc`)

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

## Private testing

For personal testing, bind the server to loopback on the host Mac and proxy it with
Tailscale Serve. Pick an unused local port and an unused tailnet HTTPS port. For example:

```sh
HOST=127.0.0.1 PORT=3100 DATABASE_PATH="$HOME/.mvpgym/app.db" npm start -w server
# In a second terminal on the same Mac:
tailscale serve --bg --https=8443 http://127.0.0.1:3100
```

Open `/health` on the HTTPS URL printed by Serve from a device on your tailnet.

## Accounts and API access

Provision an account locally on the host Mac using the same database path as the server.
From the repository root in zsh, enter a password of at least 15 characters at the hidden prompt:

```sh
read -rs 'gym_password?New mvpGym password: '
printf '%s\n' "$gym_password" | DATABASE_PATH="$HOME/.mvpgym/app.db" node server/src/provision.ts alice "Alice" kg
unset gym_password
```

To add a person without choosing their password, invite them instead. This creates the account
with no password and prints a one-time setup code (good for 7 days and one use). Send it to
them; in the app they choose "I have a setup code" on the sign-in screen and pick their own
password. Run it again to replace a lost or expired code. The database must already exist (the
server creates it), and an account that has a password is never changed:

```sh
DATABASE_PATH="$HOME/.mvpgym/app.db" node server/src/invite.ts bob "Bob" kg
```

On the deployed host, run `scripts/deploy/invite.sh bob "Bob" kg` from your own machine: it
runs the same command there over SSH (`DEPLOY_HOST` in `.deploy.env`).

After restoring any backup, and before starting the server on it, delete every setup code that
was not used yet (a backup brings back codes that were replaced since). The command never
migrates the file; on a backup from before setup codes existed it prints `{"removed":0}`, and
it refuses a file that is not this app's database:

```sh
DATABASE_PATH="$HOME/.mvpgym/app.db" node server/src/invite.ts --expire-codes
```

Then invite again everyone whose account has no password in the restored database, including
anyone who set theirs after the backup was taken. `docs/ARCHITECTURE.md` (Recovery from
backup) has the full steps and the one case that cannot be recovered.

Use `POST /v1/auth/login` with JSON fields `login`, `password`, and `device`. Send the returned
token in `Authorization: Bearer <token>`. Sessions expire after 30 days. `POST /v1/auth/logout`
revokes the current token. Connect your phone over HTTPS through Tailscale Serve. The Node
process defaults to `127.0.0.1`.

- `GET /openapi.json` lists the operations and exact input shapes for the running configuration.
- `GET /v1/catalogue` returns the shared exercises. Use the original catalogue ID or a UUIDv7
  for an exercise you create.
- `GET /v1/exercise-images/<id>/<0|1>` returns a catalogue exercise's start or end still (JPEG)
  to any signed-in session or `training:read` token. Run `npm run stills` first; the stills go in
  `exercise-stills/` beside the database (or `EXERCISE_STILLS_DIR`) and are never committed.
- `POST /v1/mutations/<name>` accepts `{ "id": "<mutation UUIDv7>", "args": { ... } }`.
  The mutation ID identifies the request. An entity's ID goes in its arguments.
- `POST /v1/sync/push` accepts a `mutations` array of 1–100 objects with `id`, `name`, and
  `args`. The batch commits together. Retry a lost response with the same mutation IDs and
  payloads. Reusing an ID with different arguments returns a conflict.
- `GET /v1/sync/pull?cursor=0&limit=100` returns the owner's current rows and deletion markers.
  Apply them by table and row ID. Save the returned cursor with the changes, and keep pulling
  while `hasMore` is true. A page may end early to keep the response near 1 MiB. During a
  fresh sync, stage unresolved references across pages. Archived exercise and routine markers
  include `archivedRow` so historical workouts can still display their names. For sets or
  routine items with the same position, sort by ID.

**Optional passkeys.** Set both `PASSKEY_RP_ID` (your chosen domain) and `PASSKEY_ORIGIN`
(the exact HTTPS origin, including any nondefault port) before starting the server. A signed-in
user can enroll a discoverable passkey. Enrollment and login each use an options endpoint
followed by a verification endpoint. See the generated contract for their paths. Choose a stable
domain before enrolling production devices because passkeys are tied to the relying-party ID.

## Restore drill

Once a month, and after rotating the backup key, prove that the encrypted iCloud backups can
be restored. On a Mac that syncs the iCloud backups folder, copy the `AGE-SECRET-KEY-` line
from your password manager, then type (do not paste, or the paste replaces the key):

```sh
scripts/deploy/restore-drill.sh
```

It decrypts the newest `gym-next-*.db.age` (or the file you name) and runs
`scripts/restore-check.ts` on it. The key is never printed or written to disk, and the
clipboard and the decrypted copy are cleared however it ends. Good output is exactly:

```text
  "integrity": "ok",
  "schemaVersion": 11,
```

with the server's current schema version. Anything else, or `decrypt failed`, means the
backups cannot be restored with that key: fix it before you need them.

## Ownership

Copyright © 2026 Michael Portale. The application source is private and proprietary.
The exercise catalogue comes from `yuhonas/free-exercise-db` under the Unlicense.
See [NOTICE.md](NOTICE.md) for its source and pinned revision.
