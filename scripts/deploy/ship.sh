#!/bin/zsh
# Ship the commit checked out: deploy the server if it needs it, check it, then build the iPhone
# app and upload it to TestFlight. In that order, because an older server refuses the new app's
# edits: unless the server is healthy, nothing is built.
# Usage: scripts/deploy/ship.sh [--dry-run]
#
# --dry-run makes the same checks, reads the live server, prints what it would do and stops.
#
# Runs deploy-server.sh and build-testflight.sh, which do the work and keep their own checks and
# settings (.deploy.env). Only the commit on origin/main ships: deploy-server.sh deploys a commit
# and build-testflight.sh builds what is checked out, so this makes sure they are the same one.
set -eu
setopt pipefail

HERE=${0:A:h}
cd "$HERE/../.."
DRY=
case "$#:${1:-}" in
  0:) ;;
  1:--dry-run) DRY=1 ;;
  *) print -u2 -r -- "Usage: scripts/deploy/ship.sh [--dry-run]"; exit 2 ;;
esac
[[ -f .deploy.env ]] && source ./.deploy.env
: "${DEPLOY_HOST:?set DEPLOY_HOST in .deploy.env}"

say() { print -r -- "ship: $*" }
stop() { say "STOPPED: $*"; exit 1 }

# Sets LIVE to the commit the running server was started from, empty when that cannot be read, and
# HEALTHY to 1 when it answers as deploy-server.sh expects. The API does not report a commit, so
# this asks the process that holds the server's port: its command line names the release folder.
# The launchd plist would not do, as a deploy cut short leaves it naming a release never started.
read_server() {
  local out line
  LIVE= HEALTHY=
  out=$(ssh "$DEPLOY_HOST" zsh -s <<'REMOTE'
PB=${PLISTBUDDY:-/usr/libexec/PlistBuddy} # PLISTBUDDY is only for the test, as in invite.sh
PORT=$($PB -c 'Print :EnvironmentVariables:PORT' "$HOME/Library/LaunchAgents/dev.gym-next.server.plist") || exit 1
for pid in $(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t); do
  if [[ $(ps -ww -o command= -p $pid) =~ '/releases/([0-9a-f]{40})/server/src/main\.ts$' ]]; then
    print -r -- "live-commit $match[1]"
    break
  fi
done
for _ in {1..5}; do
  if [[ $(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/openapi.json") == 200 ]]; then
    print live-healthy
    break
  fi
  sleep 1
done
REMOTE
  ) || say "could not read the server on the host"
  for line in ${(f)out}; do
    case $line in
      "live-commit "*) LIVE=${line#live-commit } ;;
      live-healthy) HEALTHY=1 ;;
    esac
  done
}

server_state() {
  if [[ -n $HEALTHY ]]; then
    print -r -- "the server is healthy on ${${LIVE:0:7}:-an unknown commit}"
  else
    print -r -- "THE SERVER IS NOT HEALTHY, or could not be reached"
  fi
}

# 1. Everything that can be refused cheaply, before the server is touched.
SHA=$(git rev-parse HEAD)
SHORT=${SHA:0:7}
main=$(git ls-remote origin refs/heads/main) || stop "could not read origin"
[[ ${main%%[[:space:]]*} == "$SHA" ]] ||
  stop "$SHORT is checked out, but only origin/main ships. Merge or push your work, then: git switch main && git pull"
say "shipping $(git log -1 --format='%h %s')"
"$HERE/build-testflight.sh" --check || stop "the app would not build, so nothing was deployed. See above."

# 2. Does the server need it?
read_server
WAS=${LIVE:0:7}
DEPLOY=1
if [[ -z $LIVE ]]; then
  why="cannot tell which commit is live"
elif "$HERE/server-state.sh" same "$LIVE" "$SHA"; then
  DEPLOY=
  why="nothing it runs changed since $WAS"
elif (( $? == 1 )); then
  why="what it runs changed since $WAS"
else
  why="cannot tell what changed since $WAS"
fi

if [[ -n $DRY ]]; then
  say "$(server_state)"
  if [[ -n $DEPLOY ]]; then
    say "would deploy the server: $why"
    say "would then check that it is healthy and on $SHORT"
  else
    say "would not deploy the server: $why"
    [[ -n $HEALTHY ]] || stop "without a healthy server the app would not be built"
  fi
  claimed=0
  "$HERE/upload-claim.sh" check "$SHA" || claimed=$?
  case $claimed in
    0) say "would build $SHORT and upload it to TestFlight" ;;
    3) say "would not build $SHORT: already uploaded" ;;
    *) say "would not build $SHORT: see the claim above" ;;
  esac
  say "dry run: nothing was changed"
  exit 0
fi

if [[ -n $DEPLOY ]]; then
  say "deploying the server: $why"
  if ! "$HERE/deploy-server.sh" "$SHA"; then
    read_server
    say "$(server_state)"
    say "app: not built"
    stop "the deploy failed or was rolled back. See above."
  fi
  read_server
  SERVER="deployed $SHORT (was ${WAS:-unknown})"
else
  say "not deploying the server: $why"
  SERVER="not deployed, still on $WAS: $why"
fi

# 3. The app is built only for a server that can take its edits.
say "$(server_state)"
[[ -n $HEALTHY ]] || stop "the app was not built."
[[ -z $DEPLOY || $LIVE == "$SHA" ]] ||
  stop "the server is not on $SHORT after the deploy, so the app was not built."
[[ $(git rev-parse HEAD) == "$SHA" ]] ||
  stop "the commit checked out changed during the deploy, so the app was not built. Check out $SHORT and run this again."

# deploy-server.sh records its own deploys on GitHub. Without one, GitHub may not know what is live.
if [[ -z $DEPLOY && $("$HERE/server-state.sh" live 2>/dev/null || true) != "$LIVE" ]]; then
  "$HERE/server-state.sh" record "$LIVE" ||
    say "could not record on GitHub that $WAS is live, so GitHub will not build the next app change"
fi

# 4. Build and upload, unless GitHub (release.yml) has this commit or is building it.
CLAIM= LOG= FAILED=
clean_up() {
  # Stopped by hand after the archive was made: Apple may have the build already.
  if [[ -n $CLAIM && -z $FAILED ]] && grep -q '^testflight: archived:' "$LOG" 2>/dev/null; then
    say "stopped during the upload, so $SHORT stays claimed. Look for the build in App Store Connect."
    say "if it is not there: git push origin :refs/tags/testflight/$SHA"
    CLAIM=
  fi
  [[ -z $LOG ]] || rm -f -- "$LOG"
  [[ -z $CLAIM ]] || "$HERE/upload-claim.sh" release "$SHA" "$CLAIM" ||
    say "could not free $SHORT for another build: git push origin :refs/tags/testflight/$SHA"
  CLAIM= LOG=
}
trap clean_up EXIT
trap 'clean_up; exit 130' INT # as in build-testflight.sh: zsh skips the EXIT trap here
trap 'clean_up; exit 143' TERM HUP
claimed=0
CLAIM=$("$HERE/upload-claim.sh" claim "$SHA" ship.sh) || claimed=$?
if (( claimed == 3 )); then
  say "server: $SERVER"
  say "app: not built, $SHORT is already uploaded"
  exit 0
elif (( claimed )); then
  say "server: $SERVER"
  stop "the app was not built: see the claim above."
fi
LOG=$(mktemp)
# The script's own last line names the build.
"$HERE/build-testflight.sh" | tee "$LOG" || FAILED=1
BUILD=$(sed -n 's/^testflight: uploaded build \([0-9]*\);.*/\1/p' "$LOG")
say "server: $SERVER"
if [[ -n $FAILED ]]; then
  say "app: no confirmed upload"
  stop "the build or upload failed. See above. If it says "upload not confirmed", look for the build in App Store Connect first. Then fix it and run this again; the server is not deployed twice."
fi
"$HERE/upload-claim.sh" uploaded "$SHA" "$CLAIM" "uploaded build ${BUILD:-unknown} by ship.sh" ||
  say "could not record the upload; $SHORT stays claimed, so it is not uploaded again"
CLAIM=
say "app: uploaded build ${BUILD:-(number not found, see above)} to TestFlight"
