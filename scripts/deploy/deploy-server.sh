#!/bin/zsh
# Deploy the server at a git ref to the private host over SSH, with backup, health check and
# automatic rollback. Usage: scripts/deploy/deploy-server.sh [ref]   (default: origin/main)
#        scripts/deploy/deploy-server.sh --paths   (print the files a release holds, and stop)
#
# Reads DEPLOY_HOST (ssh target, e.g. user@host) from .deploy.env at the repo root (git-ignored).
# Host layout (under ~/Library/Application Support/gym-next): node/<version>/, releases/<sha>/,
# data/app.db, bin/nightly-backup.sh (installed from this repo's scripts/deploy/nightly-backup.sh
# on each deploy), and the launchd agent dev.gym-next.server, which runs the
# release's own scripts/deploy/run-server.sh <release>/server/src/main.ts with Node in
# GYM_NEXT_NODE. run-server.sh loads secrets.env (WHOOP settings, written on the host by
# whoop-secrets.sh) when present. Each release carries its wrapper, so a rollback (the previous
# plist) also runs the previous wrapper. Deploys never read or write secrets.env.
# HEALTH_PATH (default /openapi.json) must answer 200 after the restart; set it to a missing path
# to rehearse a rollback (the rollback itself is always checked on /openapi.json).
set -eu
setopt pipefail

ROOT=${0:A:h:h:h}
cd "$ROOT"

# What a release holds. ship.sh asks for this list to decide whether the server needs a deploy.
RELEASE_PATHS=(core server mcp package.json package-lock.json scripts/backup.ts
  scripts/restore-check.ts scripts/gym-admin.ts scripts/deploy/run-server.sh
  scripts/deploy/nightly-backup.sh)
[[ ${1:-} != --paths ]] || { print -rl -- $RELEASE_PATHS; exit 0; }

[[ -f .deploy.env ]] && source ./.deploy.env
: "${DEPLOY_HOST:?set DEPLOY_HOST in .deploy.env}"
HEALTH_PATH=${HEALTH_PATH:-/openapi.json}
REF=${1:-origin/main}
KEEP_RELEASES=3

say() { print -r -- "deploy: $*" }

git fetch -q origin
SHA=$(git rev-parse --verify "$REF^{commit}")
say "deploying $(git log -1 --format='%h %s' "$SHA")"

# 1. Build the release locally: server code plus production dependencies.
STAGE=$(mktemp -d)
trap 'rm -rf -- "$STAGE"' EXIT
git archive "$SHA" $RELEASE_PATHS | tar -x -C "$STAGE"
(cd "$STAGE" && npm ci --omit=dev --silent --no-audit --no-fund)

# 2. Copy it to the host. A release folder is never changed after it is copied.
G='Library/Application Support/gym-next'
if ssh "$DEPLOY_HOST" "test -d ~/'$G'/releases/$SHA"; then
  say "release $SHA is already on the host"
else
  ssh "$DEPLOY_HOST" "mkdir -p ~/'$G'/releases/$SHA.partial"
  rsync -a --delete "$STAGE/" "$DEPLOY_HOST:${G// /\\ }/releases/$SHA.partial/"
  ssh "$DEPLOY_HOST" "mv ~/'$G'/releases/$SHA.partial ~/'$G'/releases/$SHA"
fi

# 3. On the host: back up, switch, restart, check; roll back when the check fails. GitHub is told
# which commit is live, so that release.yml never builds an app this server cannot take: nothing
# while this runs or if it fails, and the new commit once it is healthy.
# If GitHub cannot be told, it goes on naming the commit before this one. That is safe when this is
# the newest main, which has all that commit had, but not when going back to an older one.
if ! "$ROOT/scripts/deploy/server-state.sh" forget; then
  say "could not record on GitHub that a deploy is starting"
  if [[ $SHA != $(git rev-parse -q --verify origin/main) && ${UNRECORDED:-} != 1 ]]; then
    say "not deployed: this is not the newest main, and GitHub could go on building the app for a newer server than this one"
    say "check gh (gh auth status), or deploy anyway: UNRECORDED=1 scripts/deploy/deploy-server.sh $REF"
    exit 1
  fi
fi
ssh "$DEPLOY_HOST" SHA="$SHA" HEALTH_PATH="$HEALTH_PATH" KEEP="$KEEP_RELEASES" zsh -s <<'REMOTE'
set -eu
G="$HOME/Library/Application Support/gym-next"
PLIST="$HOME/Library/LaunchAgents/dev.gym-next.server.plist"
ARG=':ProgramArguments:1'
WRAPPER="$G/releases/$SHA/scripts/deploy/run-server.sh"
PB=/usr/libexec/PlistBuddy
PORT=$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:PORT' "$PLIST")
OLD=$(/usr/libexec/PlistBuddy -c "Print $ARG" "$PLIST")
NEW="$G/releases/$SHA/server/src/main.ts"
say() { print -r -- "host: $*" }

healthy() { # path
  for _ in {1..15}; do
    sleep 1
    [[ $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT$1") == 200 ]] &&
      return 0
  done
  return 1
}

restart() {
  launchctl bootout "gui/$(id -u)/dev.gym-next.server" 2>/dev/null || true
  for _ in {1..10}; do
    launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null && return 0
    sleep 1
  done
  return 1
}

if [[ $OLD == "$NEW" ]]; then
  say "already running $SHA; restarting only"
fi
# The nightly job runs this release's backup script from now on (bin/ is outside releases so the
# launchd job keeps a stable path).
install -m 700 "$G/releases/$SHA/scripts/deploy/nightly-backup.sh" "$G/bin/nightly-backup.sh"
# INCOMING_WRAPPER: the backup also checks that this release's wrapper will open the database
# just backed up (it loads secrets.env, which a server started by Node itself never read).
out=$(INCOMING_WRAPPER="$WRAPPER" zsh "$G/bin/nightly-backup.sh") || { print -r -- "$out"; say "backup failed: not deploying"; exit 1; }
say "${out%%$'\n'*}"

# Point the agent at this release's wrapper and main.ts. The first time, Node moves from the
# program slot to GYM_NEXT_NODE. The previous plist (and so the previous wrapper) is kept for
# rollback.
[[ -x $WRAPPER ]] || { say "release has no executable run-server.sh: not deploying"; exit 1; }
cp "$PLIST" "$PLIST.prev"
PROGRAM=$($PB -c 'Print :ProgramArguments:0' "$PLIST")
if [[ $PROGRAM != */run-server.sh ]]; then
  $PB -c 'Print :EnvironmentVariables' "$PLIST" >/dev/null 2>&1 ||
    $PB -c 'Add :EnvironmentVariables dict' "$PLIST"
  $PB -c 'Delete :EnvironmentVariables:GYM_NEXT_NODE' "$PLIST" 2>/dev/null || true
  $PB -c "Add :EnvironmentVariables:GYM_NEXT_NODE string $PROGRAM" "$PLIST"
  say "launchd agent now starts through the release's run-server.sh"
fi
$PB -c "Set :ProgramArguments:0 $WRAPPER" "$PLIST"
$PB -c "Set $ARG $NEW" "$PLIST"
restart || { say "restart failed"; }
if healthy "$HEALTH_PATH"; then
  say "healthy on $SHA"
else
  say "health check failed: rolling back to ${OLD:h:h:h:t}"
  cp "$PLIST.prev" "$PLIST" # the previous release's main.ts and wrapper
  restart || true # the check below reports it
  if healthy /openapi.json; then
    say "rolled back. If the new release migrated the database, restore the backup above."
  else
    say "ROLLBACK FAILED: the server is down. See ~/Library/Logs/gym-next/stderr.log"
    say "If the new release migrated the database, the previous one needs the backup above restored."
  fi
  exit 1
fi

# Keep the running release and the newest others, KEEP in all.
running=${NEW:h:h:h:t}
cd "$G/releases"
for old in ${(f)"$(ls -1t | grep -v -e '\.partial$' -e "^$running\$" | tail -n +$KEEP)"}; do
  [[ -n $old && -d $old ]] && rm -rf -- "$G/releases/$old" && say "pruned release $old"
done
REMOTE
"$ROOT/scripts/deploy/server-state.sh" record "$SHA" ||
  say "could not record on GitHub which commit is live. Do it before the next app change is merged: scripts/deploy/server-state.sh record $SHA"
say "done"
