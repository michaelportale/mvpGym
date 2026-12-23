# Operations

Running your own mvpGym server: private testing, accounts, inviting someone to the app, the HTTP
API, passkeys and the backup restore drill. The design and the recovery steps are in [ARCHITECTURE.md](ARCHITECTURE.md).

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

## Invite someone to the app

For one person on their own iPhone. Replace every `<...>`, and never commit the filled-in values.
Do the steps in this order: the setup code lasts 7 days, and Apple may review the build first.

**1. Limit what a shared user can reach.** In the Tailscale admin console, open **Machines** and note
the host's `100.x` address. Then open the policy under **Access controls** and keep a copy of it
before you edit. A source of `*` covers shared users too, so in every rule that has `"src": ["*"]`
change it to `"src": ["autogroup:member"]`. That also drops tagged devices and subnet routes: add
any that you use to the same `src`. Then add:

```json
{ "src": ["autogroup:shared"], "dst": ["<host 100.x address>"], "ip": ["tcp:443"] }
```

to `"grants"`. Use the port in `SERVER_URL` if it names one; without one it is 443. Save, then check
that the app on your own phone still syncs and that `ssh` from your Mac to the host still works. If
either fails, put the copy back.

**2. Share the host.** **Machines** > the host's menu > **Share** > **Share by email**, enter
`<THEIR_EMAIL>`, **Share**. The link works once and expires after 30 days if unused. Share only this
machine.

**3. Add the tester.** [App Store Connect](https://appstoreconnect.apple.com) > the app > **TestFlight**:

- Create a group under **External Testing** (Apple asks for an internal group first).
- **Add Builds**, choose the newest processed build and paste the notes below into **What to Test**.
- Submit it if Apple asks for a review. The first build of a version gets one.
- In the group, **Testers** > **+**, and add `<THEIR_EMAIL>`.

An internal tester skips the review but must be a user of your App Store Connect team.

```text
Welcome to mvpGym! Set up your account with the code you were sent, then log a workout: add an
exercise, enter your weights and reps, and finish it. Close the app and open it again to check that
everything is still there. The rest timer starts at 2 minutes. Tell me about anything confusing,
slow or wrong. Screenshots help.
```

**4. Create the account** once the build is ready to install. The login is a short name, not an
email (letters, digits, `.`, `_` and `-`). Use `kg` instead of `lb` if that is what they lift in:

```sh
scripts/deploy/invite.sh <their-login> "<Their Name>" lb
```

It sends nothing. It prints one line with `code`; send that and the login privately. Run it again
to replace a lost or expired code.

**5. Send these steps:**

```text
1. Install Tailscale from the App Store and sign in with your own account. Open the share link I
   sent you, accept it, and leave Tailscale switched on.
2. Install TestFlight from the App Store, open the invite email on your phone and install mvpGym.
3. Open mvpGym and tap "I have a setup code".
4. Enter the login and the setup code I sent you, choose a password of at least 15 characters, and
   tap "Create password".
```

They need to be an owner or admin of their own Tailscale network to accept, which a new personal
account is. If the app cannot connect, check first that Tailscale is on.

They see none of your data. After one of you gives the other a friend code, each sees the other's
display name, main lifts, recent PRs, workout total, sessions per week and weekly streak. Whoever
runs the server can read every account in the database and its backups.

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
