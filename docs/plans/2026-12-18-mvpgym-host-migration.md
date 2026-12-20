# 2026-12-18: mvpGym host migration (PR B)

PR A (#47) renamed packages to `@mvpgym/*`, env vars to `MVPGYM_*` (the server and MCP still
read the `GYM_NEXT_*` names) and the passkey context. This PR renames what lives on the host.
The repo is now `michaelportale/mvpGym`. Delete this file when the PR merges.

## Scope

1. Host scripts move to the new layout: `deploy-server.sh`, `run-server.sh`,
   `nightly-backup.sh`, `invite.sh`, `whoop-secrets.sh`, `scripts/backup.ts`,
   `stand-in-host.ts` and their tests.
   - `~/Library/Application Support/gym-next` -> `.../mvpgym`
   - launchd `dev.gym-next.server` / `dev.gym-next.backup` -> `dev.mvpgym.server` / `dev.mvpgym.backup`
   - `~/Library/Logs/gym-next` -> `~/Library/Logs/mvpgym`
   - backups `gym-next-<ts>.db(.age)` -> `mvpgym-<ts>.db(.age)`; iCloud `gym-next-backups` -> `mvpgym-backups`
   - `GYM_NEXT_NODE` -> `MVPGYM_NODE`; `whoop-secrets.sh` writes `MVPGYM_VAULT_KEY`
   - `deploy-server.sh` refuses ("run migrate-host.sh first") when only the old folder exists.
2. New `scripts/deploy/migrate-host.sh`, run once from the operator's Mac over SSH:
   - `--dry-run` prints every move, rename and plist rewrite (old -> new) and changes nothing.
   - Before the bootout: run the host's nightly backup; copy the newest iCloud `.age` to a local
     temp dir; decrypt with `age -d -i "$AGE_KEY"` on the Mac (the private key never lives on
     the host; never print it); `sqlite3` it and require `SELECT count(*) FROM users` >= 1;
     delete the temp files. Stop on any failure.
   - Then: bootout both agents; move the folder and logs; rename local snapshots and the
     iCloud folder and files; write new plists (Label, paths, `MVPGYM_NODE`,
     `DATABASE_PATH`/`WorkingDirectory` inside the old folder), old plists kept as `*.retired`;
     rename `GYM_NEXT_VAULT_KEY` and old-folder paths in `secrets.env`; install and start this
     release through the new deploy flow.
   - Any failure after the bootout: undo the moves, restore old plists, bootstrap old agents.
   - Tests on the stand-in host: dry run changes nothing, happy path, backup-check failure stops
     before bootout, deploy failure rolls back, second run refused.
3. Docs: ARCHITECTURE host sections, README, CHANGELOG.
4. Run `npm run check`, `cd app && npm run check`, and `guard.sh range origin/main HEAD`; open the PR; stop. The owner deploys #43
   if not done, runs `--dry-run`, then the real migration.

Not verifiable locally: real launchd, PlistBuddy, iCloud, age with the real key.
