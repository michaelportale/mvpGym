# 2026-12-28: The server updates itself after a merge

Status: a proposal. Do not build it before the owner says yes. Delete this file once it is done.

## Goal

A merge to `main` that changes the server goes live without anyone running a script, and the app
release waiting for it continues. GitHub never reaches into the host: the host asks GitHub.

## How it would work

A launchd job on the host (`dev.gym-next.updater`, every 5 minutes) runs `bin/self-update.sh`:

1. Stop if updates are paused, or if another deploy holds the lock.
2. Fetch `main` into a clone the job owns, over public HTTPS with no credential.
3. Stop if nothing the server runs changed since the live commit (`server-state.sh same`).
4. Stop unless both required checks, `check` and `guard`, passed on exactly that commit.
5. Stop and notify if the commit changes the database schema or `.nvmrc`. Those stay manual.
6. Run `deploy-server.sh` for that commit. Its backup, health check and rollback stay as they are.
   Only its transport changes: a local mode that copies and runs on this machine instead of over SSH.
7. Healthy: record the commit on GitHub. Not healthy: remember the commit, never try it again, notify.

The release workflow's `gate` job then waits up to 20 minutes for the record instead of failing at
once. It runs on Linux, so no macOS minutes pass.

## What the owner would do

- Create a fine-grained GitHub token for this repository with one permission, Deployments: write, and
  store it on the host. It can say which commit is live. It cannot change code, tags, workflows or
  secrets. Stolen, it could make GitHub build an app too early, and nothing more.
- Run one normal deploy, which installs the job, switched off. Then switch it on.

## What could go wrong

| Risk                                                                                                                                                   | Answer                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Whoever can merge to `main` can run code on the host, with no person in between. This is the real price: today a stolen GitHub account cannot do that. | Required checks, two-factor sign-in on GitHub, the pause switch. Optional: wait 30 minutes after a merge. |
| A release starts, passes the health check and is still wrong.                                                                                          | Not caught, as today. Roll back by deploying the previous commit by hand; that also pauses updates.       |
| A migration runs and the health check then fails: the old release cannot open the new database.                                                        | Schema changes stay manual (step 5).                                                                      |
| The same broken commit is tried every 5 minutes.                                                                                                       | A commit that failed once is not tried again.                                                             |
| It runs while `ship.sh`, a manual deploy or the 03:30 backup does.                                                                                     | One lock, taken by all of them.                                                                           |
| `npm ci` runs package install scripts on the host, which today happens on the Mac.                                                                     | Install with `--ignore-scripts`, after checking that no server dependency needs one.                      |
| The updater itself breaks.                                                                                                                             | It is replaced only by a deploy that passed. A manual deploy always works and repairs it.                 |
| The host is asleep, offline or out of disk.                                                                                                            | The deploy waits and nothing changes. The app release stops after 20 minutes with the message it has now. |
| It stops and nobody notices.                                                                                                                           | Notify on each failure, and when `main` has been ahead for a day.                                         |

## Turning it off

- Pause: `touch ~/Library/Application\ Support/gym-next/updates-paused` on the host. Delete the file
  to go on.
- Off, also after a restart: `launchctl bootout gui/$(id -u)/dev.gym-next.updater` and then
  `launchctl disable gui/$(id -u)/dev.gym-next.updater`.
- Revoking the token on GitHub stops only the reports, so app releases stop as well.

Manual deploys work the same in every case.

## Order of work

1. `deploy-server.sh`: local mode and the lock, with tests on the stand-in host.
2. `self-update.sh`, installed switched off, with tests for every stop above.
3. `gate` waits for the record.
4. On the host: a dry run, then a real update, then a rehearsed rollback (`HEALTH_PATH` set to a
   missing path), before it is left on.
