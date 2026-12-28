#!/bin/zsh
# Deploy the server at a git ref to the private host over SSH, with backup, health check and
# automatic rollback. Usage: scripts/deploy/deploy-server.sh [ref]   (default: origin/main)
#        scripts/deploy/deploy-server.sh --paths   (print the files a release holds, and stop)
#        scripts/deploy/deploy-server.sh --live    (print what the host runs now, and stop)
#
# Reads DEPLOY_HOST (ssh target, e.g. user@host) from .deploy.env at the repo root (git-ignored).
# DEPLOY_HOST=local deploys to this machine without SSH: the host updating itself (self-update.sh),
# which also sets FROM, the commit it expects to replace.
# Exits with 75 when another deploy is running or updates were paused, 76 when another deploy came
# first, and 70 after a failed health check.
# Deploying anything but the newest main pauses the host's own updates, which would undo it.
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
  scripts/deploy/nightly-backup.sh scripts/deploy/self-update.sh)
[[ ${1:-} != --paths ]] || { print -rl -- $RELEASE_PATHS; exit 0; }

[[ -f .deploy.env ]] && source ./.deploy.env
: "${DEPLOY_HOST:?set DEPLOY_HOST in .deploy.env}"
# Both run a command line in a shell, as ssh does with its arguments joined by spaces.
on_host() { if [[ $DEPLOY_HOST == local ]]; then /bin/sh -c "$*"; else ssh "$DEPLOY_HOST" "$@"; fi }

# For the host: prints the commit the running server was started from, or nothing. The API does not
# report one, so this asks the process that holds the server's port: its command line names the
# release folder. The launchd plist would not do, as a deploy cut short leaves it naming a release
# that never started.
HOST_LIB=$(cat <<'LIB'
PB=${PLISTBUDDY:-/usr/libexec/PlistBuddy} # PLISTBUDDY is only for the test, as in invite.sh
PLIST="$HOME/Library/LaunchAgents/dev.gym-next.server.plist"
PORT=$($PB -c 'Print :EnvironmentVariables:PORT' "$PLIST") || exit 1
running_commit() {
  local pid
  for pid in $(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t); do
    if [[ $(ps -ww -o command= -p $pid) =~ '/releases/([0-9a-f]{40})/server/src/main\.ts$' ]]; then
      print -r -- "$match[1]"
      return 0
    fi
  done
}
LIB
)

# "live-commit <sha>" and "live-healthy", each when true.
if [[ ${1:-} == --live ]]; then
  { print -r -- "$HOST_LIB"; cat <<'REMOTE'; } | on_host zsh -s
live=$(running_commit)
[[ -z $live ]] || print -r -- "live-commit $live"
for _ in {1..5}; do
  if [[ $(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/openapi.json") == 200 ]]; then
    print live-healthy
    break
  fi
  sleep 1
done
REMOTE
  exit 0
fi

HEALTH_PATH=${HEALTH_PATH:-/openapi.json}
REF=${1:-origin/main}
KEEP_RELEASES=3

say() { print -r -- "deploy: $*" }

git fetch -q origin
SHA=$(git rev-parse --verify "$REF^{commit}")
say "deploying $(git log -1 --format='%h %s' "$SHA")"

# 1. Build the release locally: server code plus production dependencies, none of which needs an
# install script.
STAGE=$(mktemp -d)
# When set -e ends a function, zsh skips this trap, so on_host calls below end with "|| exit".
trap 'rm -rf -- "$STAGE"' EXIT
# An older commit may not have all of them: going back must work.
git archive "$SHA" ${(f)"$(git ls-tree --name-only "$SHA" -- $RELEASE_PATHS)"} | tar -x -C "$STAGE"
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --silent --no-audit --no-fund)

# 2. Copy it to the host. A release folder is never changed after it is copied.
G='Library/Application Support/gym-next'
PART="$SHA.$$.partial" # its own name: two deploys may copy the same commit at once
if on_host "test -d ~/'$G'/releases/$SHA"; then
  say "release $SHA is already on the host"
else
  on_host "mkdir -p ~/'$G'/releases/$PART" || exit
  if [[ $DEPLOY_HOST == local ]]; then
    rsync -a --delete "$STAGE/" "$HOME/$G/releases/$PART/"
  else
    rsync -a --delete "$STAGE/" "$DEPLOY_HOST:${G// /\\ }/releases/$PART/"
  fi
  on_host "cd ~/'$G'/releases && if test -d $SHA; then rm -rf $PART; else mv $PART $SHA; fi" || exit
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
PAUSE=
[[ -n ${FROM:-} || $SHA == $(git rev-parse -q --verify origin/main) ]] || PAUSE=1
code=0
{ print -r -- "$HOST_LIB"; cat <<'REMOTE'; } |
set -eu
G="$HOME/Library/Application Support/gym-next"
ARG=':ProgramArguments:1'
WRAPPER="$G/releases/$SHA/scripts/deploy/run-server.sh"
say() { print -r -- "host: $*" }
# One deploy at a time. The lock goes with this shell, however it ends.
zmodload zsh/system
: >>"$G/deploy.lock"
zsystem flock -t 0 "$G/deploy.lock" || { say "another deploy is running: not deploying"; exit 75; }
[[ -z $FROM || ! -e $G/updates-paused ]] || { say "updates were paused: not deploying"; exit 75; }
OLD=$($PB -c "Print $ARG" "$PLIST")
NEW="$G/releases/$SHA/server/src/main.ts"
# A deploy cut off before the restart leaves the plist naming a release that never ran. Going back
# must lead to the one that is running.
RUNNING=$(running_commit)
if [[ -n $RUNNING && ${OLD:h:h:h:t} != "$RUNNING" && -x $G/releases/$RUNNING/scripts/deploy/run-server.sh ]]; then
  say "an earlier deploy was cut off; ${RUNNING:0:7} is still running"
  OLD="$G/releases/$RUNNING/server/src/main.ts"
  $PB -c "Set :ProgramArguments:0 $G/releases/$RUNNING/scripts/deploy/run-server.sh" "$PLIST"
  $PB -c "Set $ARG $OLD" "$PLIST"
fi
[[ -z $FROM || ${OLD:h:h:h:t} == "$FROM" ]] ||
  { say "another deploy came first: not deploying"; exit 76; }
if [[ -n $PAUSE ]]; then
  : >"$G/updates-paused"
  say "this is not the newest main, so the host's own updates are paused. To go on: scripts/deploy/updates.sh on"
elif [[ -z $FROM && -e $G/updates-paused ]]; then
  say "the host's own updates are still paused. To go on: scripts/deploy/updates.sh on"
fi

healthy() { # path
  for _ in {1..15}; do
    sleep 1
    # -m: a server that takes the connection and never answers is not healthy either.
    [[ $(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT$1") == 200 ]] &&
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
  exit 70
fi

# Only from a release that works. Replaced by a rename, because the old one may be what is running.
if [[ -f $G/releases/$SHA/scripts/deploy/self-update.sh ]]; then
  install -m 700 "$G/releases/$SHA/scripts/deploy/self-update.sh" "$G/bin/self-update.sh.new"
  mv -f "$G/bin/self-update.sh.new" "$G/bin/self-update.sh"
fi

# Copies cut off more than a day ago.
find "$G/releases" -maxdepth 1 -name '*.partial' -mtime +1 -exec rm -rf {} +
# Keep the running release and the newest others, KEEP in all.
running=${NEW:h:h:h:t}
cd "$G/releases"
for old in ${(f)"$(ls -1t | grep -v -e '\.partial$' -e "^$running\$" | tail -n +$KEEP)"}; do
  [[ -n $old && -d $old ]] && rm -rf -- "$G/releases/$old" && say "pruned release $old"
done
REMOTE
  on_host SHA="$SHA" HEALTH_PATH="$HEALTH_PATH" KEEP="$KEEP_RELEASES" FROM="${FROM:-}" PAUSE="$PAUSE" zsh -s || code=$?
if (( code == 76 )); then
  # The record withdrawn above was the other deploy's. Put it back.
  live=$("$ROOT/scripts/deploy/deploy-server.sh" --live)
  if [[ $live == "live-commit "*live-healthy ]]; then
    "$ROOT/scripts/deploy/server-state.sh" record "${${live%%$'\n'*}#live-commit }" || true
  fi
fi
(( code == 0 )) || exit $code
"$ROOT/scripts/deploy/server-state.sh" record "$SHA" ||
  say "could not record on GitHub which commit is live. Do it before the next app change is merged: scripts/deploy/server-state.sh record $SHA"
say "done"
