# Operations

Running your own mvpGym server: private testing, accounts, inviting someone to the app, the HTTP
API, passkeys, public access, shipping a new version and the backup restore drill. The design and the recovery steps are in [ARCHITECTURE.md](ARCHITECTURE.md).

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

To restore a backup, stop the server and move `app.db`, `app.db-wal` and `app.db-shm` aside
together before putting the backup in place as `app.db`. A log left beside it can make the backup
unreadable. Then, before starting the server, run this command. A backup brings back sessions,
agent tokens and setup codes that were ended since, so it signs everybody out, revokes every agent
token and deletes every unused setup code. The command never migrates the file, and
it refuses a file that is not this app's database:

```sh
DATABASE_PATH="$HOME/.mvpgym/app.db" node server/src/invite.ts --expire-codes
```

Block again every account you blocked since the backup (`gym-admin.ts disable <login>`). Then
invite again everyone whose account has no password in the restored database, including
anyone who set theirs after the backup was taken. [ARCHITECTURE.md](ARCHITECTURE.md) (Recovery from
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

## Public access and in-app sign-up

So that someone can use the app without Tailscale, Tailscale Funnel can put the server on the public
internet, and the app's **Create account** can be opened. Both are off until you turn them on.

### Turn Funnel on

Use the port the app already uses, so its address stays the same: the one in `SERVER_URL`, or 443
without one. Only 443, 8443 and 10000 can be public. A port is either private (Serve) or public
(Funnel), whichever was set last.

Funnel makes everything on that port public. So first, on the host, look at what is there. This app
must be the only thing listed under that port; move anything else to another port:

```sh
tailscale serve status
tailscale funnel --bg --https=<port> http://127.0.0.1:<PORT>
tailscale funnel status
```

`tailscale funnel --https=<port> off` stops it. Then set up Serve for that port again to make it
private.

Check it from a phone with Wi-Fi and Tailscale off: `<SERVER_URL>/health` should load.

Anyone can then reach the sign-in, sign-up and setup routes, passkey sign-in if you set it up,
`/health`, `/openapi.json` and the WHOOP callback. Everything else needs a session or token.

- Sign-in attempts are limited to 5 a minute for one login and 20 in all, per visitor (an IPv6
  visitor is their /48). One visitor can have 32 requests open at once.
- Tailscale names the visitor in `X-Forwarded-For`, which the server believes only from a connection
  on the same machine. So put nothing in front of it that passes a visitor's own header through, such
  as a plain TCP forward.
- An account can store 100 MB. Past that its writes get 507 `storage_full`, and the phone keeps them.
  See [When an account's storage is full](#when-an-accounts-storage-is-full).
- About 64 addresses working together can fill every connection. While that lasts nobody reaches the
  server, phones already signed in included; they keep logging and sync afterwards. A smaller flood
  can keep new sign-ins out. Switching the port back to private ends either.

### Open sign-up

`SIGNUP_MAX_ACCOUNTS` is the number of accounts at which sign-up closes, counting yours and any
disabled or not yet set up ones. With one account now, `2` lets one more person in. Unset, empty or
`0` is closed; anything that is not a whole number stops the server from starting. On the deployed
host add this line to `secrets.env`, a file you own with mode 600:

```sh
export SIGNUP_MAX_ACCOUNTS=2
```

Then restart the server there. Do the same after removing the line to close sign-up:

```sh
launchctl kickstart -k "gui/$(id -u)/dev.gym-next.server"
```

While it is open, anyone who can reach the server can take the place. If the person you invited is
told the server is not taking new accounts, see who is on it from the running release's folder on the
host, and block a stranger. A blocked account still counts, so raise the limit by one:

```sh
DATABASE_PATH="<the server's database>" node scripts/gym-admin.ts users
DATABASE_PATH="<the server's database>" node scripts/gym-admin.ts disable <login>
```

### Go back to private

If anything looks wrong, make the port private first, then look:

```sh
tailscale funnel --https=<port> off
tailscale serve --bg --https=<port> http://127.0.0.1:<PORT>
tailscale funnel status
```

Then close sign-up as above. Phones that lose the connection keep logging and sync when they can
reach the server again. Accounts and sessions are not affected.

### Before the first person joins: WHOOP

If the server has WHOOP settings and `WHOOP_ALLOWED_LOGINS` is not set, every new account can
connect its own WHOOP. To limit it, list only logins that already exist, in `secrets.env`, and
restart. Someone could sign up under a listed name that nobody has yet.

```sh
export WHOOP_ALLOWED_LOGINS=<your login>
```

## When an account's storage is full

The phone shows "Server storage is full" in the sync badge and in Diagnostics. Nothing is lost: the
unsent changes stay on the phone, and it still receives changes. Run these on the host, from the
running release's folder. The server keeps running.

1. See what each account stores and may store:

   ```sh
   DATABASE_PATH="<the server's database>" node scripts/gym-admin.ts storage
   ```

2. Raise that account's limit, in MB, up to 500:

   ```sh
   DATABASE_PATH="<the server's database>" node scripts/gym-admin.ts storage-limit <login> 200
   ```

   `not_enough_disk` means the disk has no room for it: see below.
3. Have the person tap **Sync now**. The warning goes away once everything is sent.
4. To undo it, use `storage-limit <login> default`. Lowering a limit deletes nothing. If the account
   is already over it, it can read but not write.

Deleting workouts frees no space: deleted rows and the history of changes are kept.

### How much disk it takes

An account can be on the disk 61 times: in the live database, in 30 nightly snapshots, and in 30
encrypted copies if iCloud keeps them on this Mac. `storage-limit` refuses a raise unless the disk
has room for everything all accounts may still store, times 61, plus 2 GB for a restore, the
write-ahead log, sign-ins, the audit log and everything else.

The limit counts text, not the file with its indexes: in a test, 98 MB of sets took 101 MB on disk.
So before you raise `SIGNUP_MAX_ACCOUNTS`, have about 7 GB free for each new account (100 MB x 61,
and a tenth more), in case they fill it. Real use is far smaller: `storage` shows it.

## Invite someone to the app

For one person on their own iPhone. Replace every `<...>`, and never commit the filled-in values.

**1. Turn Funnel on** as above. Leave sign-up closed for now.

**2. Make a TestFlight link.** [App Store Connect](https://appstoreconnect.apple.com) > the app >
**TestFlight**:

- Create a group under **External Testing** (Apple asks for an internal group first).
- **Add Builds**, choose the newest processed build and paste the notes below into **What to Test**.
- Submit it if Apple asks for a review. The first build of a version gets one.
- In the group, create a **Public Link** and limit it to 1 tester.

```text
Welcome to mvpGym! Create your account, then log a workout: add an exercise, enter your weights and
reps, and finish it. Close the app and open it again to check that everything is still there. The
rest timer starts at 2 minutes. Tell me about anything confusing, slow or wrong. Screenshots help.
```

**3. Open sign-up** as above, once Apple has approved the build and the link works.

**4. Send them the link and these steps:**

```text
1. Open the link on your iPhone. Install TestFlight if it asks, then install mvpGym.
2. Open mvpGym and tap "Create account".
3. Enter your name, a username and a password of at least 15 characters, and pick pounds or
   kilograms. Let your iPhone save the password: there is no way to reset it in the app.
```

**5. Close sign-up** once they are in.

They see none of your data, though the numbers the server gives their own changes reveal roughly how
much everybody writes. After one of you gives the other a friend code, each sees the other's
display name, main lifts, recent PRs, workout total, sessions per week and weekly streak. Whoever
runs the server can read every account in the database and its backups.

## Ship a new version

From an up-to-date `main` on the Mac that holds `.deploy.env` and the Xcode sign-in:

```sh
./scripts/deploy/ship.sh --dry-run   # says what it would do, changes nothing
./scripts/deploy/ship.sh
```

It deploys the server only if something it runs changed, checks it, then builds the app and uploads
it to TestFlight. If the server is not healthy it stops before the build. If only the build fails,
run it again: the server is not deployed twice. How it decides is in
[ARCHITECTURE.md](ARCHITECTURE.md) (Shipping).

Once the release secrets are set, GitHub does the app half: a merge to `main` that changes the app is
built and uploaded there. If the merge also changed what the server runs, the `release` run stops
with "The server is not ready". Then either run `ship.sh` as above, which does everything, or:

1. `git switch main && git pull && ./scripts/deploy/deploy-server.sh`
2. Open the failed `release` run on GitHub and choose **Re-run all jobs**.

With [the server updating itself](#let-the-server-update-itself) neither is needed: the run waits up
to 25 minutes for it.

The two do not upload the same commit twice. If a run was cut off while uploading, look for the build
in App Store Connect before running it again. Setup, cost and how to upload a commit again are in
[ARCHITECTURE.md](ARCHITECTURE.md) (Release automation).

## Let the server update itself

When this is on, the host deploys each merge to `main` that changes the server, with the same backup,
health check and rollback, within about 5 minutes of the checks passing. It is off until you turn it on.

Once, on the host: `brew install gh`. Then, from the Mac:

1. `./scripts/deploy/deploy-server.sh` from an up-to-date `main` puts the updater on the host.
2. On GitHub: Settings (your own) → Developer settings → Fine-grained tokens → Generate new token.
   Repository access: only this repository. Permissions: **Deployments: Read and write**, nothing
   else. When it expires, server updates go on but app releases wait for you: make a new one.
3. `./scripts/deploy/updates.sh token` asks for it, hidden, and stores it on the host.
4. `./scripts/deploy/updates.sh check` says what a run would do and changes nothing on the server.
5. `./scripts/deploy/updates.sh on`

`updates.sh status` says whether it is on and what it did last; the log on the host is
`~/Library/Logs/gym-next/updater.log`. **To turn it off: `./scripts/deploy/updates.sh off`.** Deploys
by hand work the same either way.

- Changes to the database schema or the Node version wait for you: run `ship.sh`.
- To go back to an older release: `./scripts/deploy/deploy-server.sh <commit>`. That also pauses the
  updates. Turn them on again once `main` holds a fix.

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
  "schemaVersion": 12,
```

with the server's current schema version. Anything else, or `decrypt failed`, means the
backups cannot be restored with that key: fix it before you need them.
